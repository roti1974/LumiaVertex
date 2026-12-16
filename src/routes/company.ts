import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { revokeUserSessions } from '../auth/sessions.js';
import { clearTotp, inTransaction } from '../auth/totpReset.js';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import type { Pool } from '../db/pools.js';
import { sendInBackground, type Mailer } from '../mail/mailer.js';
import { createInvite, rehearseInvite } from './invites.js';

const inviteBody = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  role: z.enum(['company_admin', 'member']),
});
const uuid = z.string().uuid();

export async function companyRoutes(
  app: FastifyInstance,
  opts: { db: Pool; clock: Clock; mailer: Mailer; config: Config },
): Promise<void> {
  const { db, clock, mailer, config } = opts;

  /** Returns the admin's session, or sends 401/403 and returns null. */
  function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    const s = req.session;
    if (!s) {
      reply.code(401).send({ error: 'unauthenticated' });
      return null;
    }
    if (s.role !== 'company_admin' || !s.companyId) {
      reply.code(403).send({ error: 'forbidden' });
      return null;
    }
    return { ...s, companyId: s.companyId };
  }

  app.get('/company/users', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return;
    const r = await db.query(
      `select id, email, role, last_login_at from users
       where company_id = $1 and status = 'active' order by created_at, id`,
      [s.companyId],
    );
    return {
      users: r.rows.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        label: u.role === 'support' ? 'Platform support' : null,
        lastLoginAt: u.last_login_at,
      })),
    };
  });

  app.post('/company/users/invite', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return;
    const parsed = inviteBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const { email, role } = parsed.data;
    const exists = await db.query<{ company_id: string | null; status: string }>(
      'select company_id, status from users where lower(email) = $1',
      [email],
    );
    const found = exists.rows[0];
    const sameCompany = found?.company_id === s.companyId;
    if (sameCompany && found.status === 'active') return reply.code(409).send({ error: 'email_exists' });
    // A removed user of this company may be invited again; accepting reactivates the same account.
    const row = sameCompany ? undefined : found;
    const invite = {
      companyId: s.companyId,
      email,
      role,
      invitedBy: s.actingSuperAdminId ? null : s.userId,
      actingSuperAdminId: s.actingSuperAdminId,
      baseUrl: config.appBaseUrl,
    };
    // An account elsewhere (active or removed) must look like a fresh email: same response, same database work
    // (rolled back), and no mail.
    if (row) {
      await rehearseInvite(db, clock, invite);
      return reply.code(201).send({ ok: true });
    }
    const { link } = await createInvite(db, clock, invite);
    sendInBackground(mailer, {
      to: email,
      subject: 'You are invited to VertexLumia',
      text: `You have been invited to VertexLumia. Set your password here: ${link}\nThe link works once and expires in 72 hours.`,
    });
    return reply.code(201).send({ ok: true });
  });

  app.delete('/company/users/:id', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return;
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const t = await db.query<{ id: string; role: string }>(
      "select id, role from users where id = $1 and company_id = $2 and status = 'active'",
      [id.data, s.companyId],
    );
    const target = t.rows[0];
    if (!target) return reply.code(404).send({ error: 'not_found' });
    if (target.id === s.userId || target.role === 'support') {
      return reply.code(400).send({ error: 'cannot_remove' });
    }
    await db.query("update users set status = 'removed' where id = $1", [target.id]);
    await revokeUserSessions(db, target.id);
    await db.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values ($1, $2, 'user_removed', $3, $4)`,
      [s.companyId, s.userId, JSON.stringify({ userId: target.id, actingSuperAdminId: s.actingSuperAdminId }), clock.now()],
    );
    return { ok: true };
  });

  app.post('/company/users/:id/reset-totp', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return;
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const t = await db.query<{ id: string; role: string }>(
      "select id, role from users where id = $1 and company_id = $2 and status = 'active'",
      [id.data, s.companyId],
    );
    const target = t.rows[0];
    if (!target) return reply.code(404).send({ error: 'not_found' });
    if (target.id === s.userId || target.role === 'support') {
      return reply.code(400).send({ error: 'cannot_reset' });
    }
    await inTransaction(db, async (c) => {
      await clearTotp(c, target.id);
      await revokeUserSessions(c, target.id);
      await c.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
         values ($1, $2, 'totp_reset', $3, $4)`,
        [
          s.companyId,
          s.userId,
          JSON.stringify({ userId: target.id, via: 'company_admin', actingSuperAdminId: s.actingSuperAdminId }),
          clock.now(),
        ],
      );
    });
    return { ok: true };
  });

  app.get('/company/login-history', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return;
    const r = await db.query(
      `select id, user_id, email, outcome, ip, user_agent, detail, created_at from login_events
       where company_id = $1 order by created_at desc, id desc limit 200`,
      [s.companyId],
    );
    return {
      events: r.rows.map((e) => ({
        id: e.id,
        userId: e.user_id,
        email: e.email,
        outcome: e.outcome,
        ip: e.ip,
        userAgent: e.user_agent,
        detail: e.detail,
        createdAt: e.created_at,
      })),
    };
  });
}
