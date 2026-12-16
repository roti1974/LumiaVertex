import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { rateLimitHook, type IpLimiter } from '../auth/limits.js';
import { checkPasswordPolicy, hashPassword } from '../auth/password.js';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import type { Pool } from '../db/pools.js';

export const INVITE_TTL_MS = 72 * 3_600_000;

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export type InviteRole = 'super_admin' | 'company_admin' | 'member';

/** Stores only the token hash; the returned link is the only place the token exists. */
export async function createInvite(
  db: Pick<Pool, 'query'>,
  clock: Clock,
  p: {
    companyId: string | null;
    email: string;
    role: InviteRole;
    invitedBy: string | null;
    actingSuperAdminId?: string | null;
    baseUrl: string;
    /**
     * Set when `db` is the console pool. console_role cannot insert into invitations; it creates
     * company invitations through the create_company_invitation database function instead.
     */
    viaConsoleFunction?: boolean;
  },
): Promise<{ link: string; inviteId: string }> {
  const token = randomBytes(32).toString('base64url');
  const now = clock.now();
  const email = p.email.trim().toLowerCase();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const r = p.viaConsoleFunction
    ? await db.query<{ id: string }>('select create_company_invitation($1, $2, $3, $4, $5, $6) as id', [
        p.companyId,
        email,
        p.role,
        hashToken(token),
        p.invitedBy,
        expiresAt,
      ])
    : await db.query<{ id: string }>(
        `insert into invitations (company_id, email, role, token_hash, invited_by, expires_at, created_at)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [p.companyId, email, p.role, hashToken(token), p.invitedBy, expiresAt, now],
      );
  await db.query(
    `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
     values ($1, $2, 'invite_created', $3, $4)`,
    [p.companyId, p.invitedBy, JSON.stringify({ email, role: p.role, inviteId: r.rows[0]!.id, actingSuperAdminId: p.actingSuperAdminId ?? null }), now],
  );
  return { link: `${p.baseUrl}/invite/${token}`, inviteId: r.rows[0]!.id };
}

/**
 * Does the same database work as createInvite and then rolls it back. Used on the silent
 * anti-discovery path so it costs about the same as a real invitation and leaves nothing behind.
 */
export async function rehearseInvite(db: Pool, clock: Clock, p: Parameters<typeof createInvite>[2]): Promise<void> {
  const client = await db.connect();
  try {
    await client.query('begin');
    await createInvite(client, clock, p);
  } finally {
    await client.query('rollback').catch(() => undefined);
    client.release();
  }
}

const acceptBody = z.object({ token: z.string().min(1).max(200), password: z.string().max(1024) });

export async function inviteRoutes(
  app: FastifyInstance,
  opts: { db: Pool; clock: Clock; config: Config; limiter: IpLimiter },
): Promise<void> {
  const { db, clock, limiter } = opts;
  app.addHook('onRequest', rateLimitHook(limiter, ['/invites/accept']));

  app.post('/invites/accept', async (req, reply) => {
    const parsed = acceptBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const tokenHash = hashToken(parsed.data.token);
    // Cheap token check first, so a bogus or spent token never costs an argon2 hash.
    const live = await db.query('select 1 from invitations where token_hash = $1 and used_at is null and expires_at > $2', [
      tokenHash,
      clock.now(),
    ]);
    if (!live.rowCount) return reply.code(410).send({ error: 'invite_invalid' });
    const policy = checkPasswordPolicy(parsed.data.password);
    if (!policy.ok) return reply.code(400).send({ error: 'weak_password', reason: policy.reason });
    const passwordHash = await hashPassword(parsed.data.password);
    const now = clock.now();

    const client = await db.connect();
    try {
      await client.query('begin');
      const inv = await client.query<{ id: string; company_id: string | null; email: string; role: string; invited_by: string | null }>(
        `update invitations set used_at = $2
         where token_hash = $1 and used_at is null and expires_at > $2
         returning id, company_id, email, role, invited_by`,
        [tokenHash, now],
      );
      const i = inv.rows[0];
      if (!i) {
        await client.query('rollback');
        return reply.code(410).send({ error: 'invite_invalid' });
      }
      // Existing account: a removed user of the inviting company is reactivated (same id, new
      // password, the invited role, authenticator and lockout cleared). Any other existing account:
      // rollback so the invite stays usable.
      const exists = await client.query<{ id: string; company_id: string | null; status: string }>(
        'select id, company_id, status from users where lower(email) = $1 for update',
        [i.email.toLowerCase()],
      );
      const prior = exists.rows[0];
      let userId: string;
      let reactivated = false;
      if (prior) {
        if (prior.status !== 'removed' || prior.company_id !== i.company_id) {
          await client.query('rollback');
          return reply.code(409).send({ error: 'email_exists' });
        }
        await client.query(
          `update users set status = 'active', role = $2, password_hash = $3, totp_secret = null,
             totp_enabled = false, totp_last_step = null, totp_failures = 0, totp_locked_until = null,
             failed_attempts = 0, failed_window_start = null, locked_until = null
           where id = $1`,
          [prior.id, i.role, passwordHash],
        );
        userId = prior.id;
        reactivated = true;
      } else {
        try {
          const u = await client.query<{ id: string }>(
            `insert into users (company_id, email, role, password_hash, created_at)
             values ($1, $2, $3, $4, $5) returning id`,
            [i.company_id, i.email.trim().toLowerCase(), i.role, passwordHash, now],
          );
          userId = u.rows[0]!.id;
        } catch (err) {
          if ((err as { code?: string }).code === '23505') {
            await client.query('rollback');
            return reply.code(409).send({ error: 'email_exists' });
          }
          throw err;
        }
      }
      await client.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
         values ($1, $2, 'invite_accepted', $3, $4)`,
        [i.company_id, userId, JSON.stringify({ inviteId: i.id, role: i.role, reactivated }), now],
      );
      await client.query('commit');
      return { ok: true };
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  });
}
