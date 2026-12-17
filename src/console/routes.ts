import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import { createCompany } from '../companies.js';
import { BASE_NAME } from '../cards/baseCompany.js';
import { listDefaultSets } from '../cards/defaultSets.js';
import { encryptSecret } from '../crypto/gcm.js';
import type { Pool } from '../db/pools.js';
import { sendInBackground, type Mailer } from '../mail/mailer.js';
import { createInvite, rehearseInvite } from '../routes/invites.js';

/** Console dependencies. `db` is the console_role pool for the control database; there is no data pool here. */
export interface ConsoleDeps {
  db: Pool;
  clock: Clock;
  mailer: Mailer;
  config: Config;
}

const uuid = z.string().uuid();
const limit = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable();
const limitsBody = z
  .object({ tokensPerDay: limit, tokensPerWeek: limit, tokensPerMonth: limit, maxRowsPerQuery: limit })
  .strict();
const model = z.string().min(1).max(100).regex(/^[a-z0-9.-]+$/);
const createBody = z.object({
  name: z.string().trim().min(1).max(200),
  adminEmail: z.string().trim().toLowerCase().email().max(320),
  defaultCardSetId: uuid.optional(),
});

type LimitRow = {
  tokens_per_day: string | null;
  tokens_per_week: string | null;
  tokens_per_month: string | null;
  max_rows_per_query: string | null;
};
const num = (v: string | null) => (v === null ? null : Number(v));
const limitsOut = (r: LimitRow) => ({
  tokensPerDay: num(r.tokens_per_day),
  tokensPerWeek: num(r.tokens_per_week),
  tokensPerMonth: num(r.tokens_per_month),
  maxRowsPerQuery: num(r.max_rows_per_query),
});

// Usage windows are UTC: today, the ISO week (Monday start) and the calendar month. `w.d` is today's UTC date.
const USAGE_SUM = `
  coalesce(sum(u.tokens) filter (where u.day = w.d), 0) as tokens_today,
  coalesce(sum(u.tokens) filter (where u.day >= date_trunc('week', w.d)::date and u.day <= w.d), 0) as tokens_week,
  coalesce(sum(u.tokens) filter (where u.day >= date_trunc('month', w.d)::date and u.day <= w.d), 0) as tokens_month`;

/** Real super admin session only (not "log in as"); everything else looks like a missing route. */
export async function realSuperAdminOnly(req: FastifyRequest, reply: FastifyReply) {
  const s = req.session;
  if (!s || s.role !== 'super_admin' || s.actingSuperAdminId !== null) {
    return reply.code(404).send({ error: 'not_found' });
  }
}

export async function consoleRoutes(app: FastifyInstance, opts: ConsoleDeps): Promise<void> {
  const { db, clock, mailer, config } = opts;

  app.addHook('preHandler', realSuperAdminOnly);

  const actor = (req: FastifyRequest) => req.session!.userId;
  const audit = (companyId: string | null, req: FastifyRequest, action: string, detail: unknown) =>
    db.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values ($1, $2, $3, $4, $5)`,
      [companyId, actor(req), action, JSON.stringify(detail), clock.now()],
    );

  async function companyIdParam(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (id.success) {
      const r = await db.query('select 1 from companies where id = $1', [id.data]);
      if (r.rowCount) return id.data;
    }
    reply.code(404).send({ error: 'not_found' });
    return null;
  }

  const usageRow = (r: { tokens_today: string; tokens_week: string; tokens_month: string }) => ({
    tokensToday: Number(r.tokens_today),
    tokensWeek: Number(r.tokens_week),
    tokensMonth: Number(r.tokens_month),
  });

  app.get('/console/companies', async () => {
    const r = await db.query(
      `select c.id, c.name, c.status, c.created_at, c.default_card_set_id,
         (select count(*) from users x where x.company_id = c.id and x.status = 'active' and x.role <> 'support') as user_count,
         (select max(x.last_login_at) from users x where x.company_id = c.id and x.role <> 'support') as last_login_at,
         ${USAGE_SUM}
       from companies c
       cross join (select ($1::timestamptz at time zone 'UTC')::date as d) w
       left join usage_daily u on u.company_id = c.id
       group by c.id, w.d order by c.created_at, c.id`,
      [clock.now()],
    );
    return {
      defaultCardSets: await listDefaultSets(db),
      companies: r.rows.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        createdAt: c.created_at,
        defaultCardSetId: c.default_card_set_id,
        userCount: Number(c.user_count),
        lastLoginAt: c.last_login_at,
        ...usageRow(c),
      })),
    };
  });

  app.get('/console/usage/total', async () => {
    const r = await db.query(
      `select ${USAGE_SUM}
       from (select ($1::timestamptz at time zone 'UTC')::date as d) w left join usage_daily u on true
       group by w.d`,
      [clock.now()],
    );
    return usageRow(r.rows[0]);
  });

  app.get('/console/companies/:id/users', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    const r = await db.query(
      `select id, email, role, status, totp_enabled, last_login_at, created_at from users
       where company_id = $1 order by created_at, id`,
      [id],
    );
    return {
      users: r.rows.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        status: u.status,
        totpEnabled: u.totp_enabled,
        lastLoginAt: u.last_login_at,
      })),
    };
  });

  app.post('/console/companies', async (req, reply) => {
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const { name, adminEmail, defaultCardSetId } = parsed.data;
    if (name.toLowerCase() === BASE_NAME.toLowerCase()) return reply.code(400).send({ error: 'base_company_reserved' });
    if (defaultCardSetId && !(await db.query('select 1 from default_card_sets where id = $1', [defaultCardSetId])).rowCount) {
      return reply.code(400).send({ error: 'unknown_default_card_set' });
    }
    const exists = await db.query<{ status: string }>('select status from users where lower(email) = $1', [adminEmail]);
    const found = exists.rows[0];
    // Only an active account produces 409; a removed account elsewhere takes the silent path below.
    if (found?.status === 'active') return reply.code(409).send({ error: 'email_exists' });
    const { companyId } = await createCompany(db, clock, { name, defaultCardSetId });
    const invite = {
      companyId,
      email: adminEmail,
      role: 'company_admin' as const,
      invitedBy: actor(req),
      baseUrl: config.appBaseUrl,
      viaConsoleFunction: true,
    };
    if (found) {
      await rehearseInvite(db, clock, invite);
      await audit(companyId, req, 'company_created', { name, adminEmail });
      return reply.code(201).send({ companyId });
    }
    const { link } = await createInvite(db, clock, invite);
    await audit(companyId, req, 'company_created', { name, adminEmail });
    sendInBackground(mailer, {
      to: adminEmail,
      subject: 'You are invited to VertexLumia',
      text: `You have been invited to administer ${name} on VertexLumia. Set your password here: ${link}\nThe link works once and expires in 72 hours.`,
    });
    return reply.code(201).send({ companyId });
  });

  app.post('/console/companies/:id/suspend', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query("update companies set status = 'suspended' where id = $1", [id]);
      // Revoke, not just block, so unsuspending later does not revive these sessions.
      await client.query('select console_revoke_company_sessions($1)', [id]);
      await client.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values ($1, $2, $3, $4, $5)`,
        [id, actor(req), 'company_suspended', '{}', clock.now()],
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    return { ok: true };
  });

  app.post('/console/companies/:id/unsuspend', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    await db.query("update companies set status = 'active' where id = $1", [id]);
    await audit(id, req, 'company_unsuspended', {});
    return { ok: true };
  });

  app.get('/console/companies/:id/limits', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    const r = await db.query<LimitRow>(
      'select tokens_per_day, tokens_per_week, tokens_per_month, max_rows_per_query from usage_limits where company_id = $1',
      [id],
    );
    return limitsOut(r.rows[0] ?? { tokens_per_day: null, tokens_per_week: null, tokens_per_month: null, max_rows_per_query: null });
  });

  app.put('/console/companies/:id/limits', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    const p = limitsBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const l = p.data;
    await db.query(
      `insert into usage_limits (company_id, tokens_per_day, tokens_per_week, tokens_per_month, max_rows_per_query, updated_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (company_id) do update set tokens_per_day = excluded.tokens_per_day,
         tokens_per_week = excluded.tokens_per_week, tokens_per_month = excluded.tokens_per_month,
         max_rows_per_query = excluded.max_rows_per_query, updated_at = excluded.updated_at`,
      [id, l.tokensPerDay, l.tokensPerWeek, l.tokensPerMonth, l.maxRowsPerQuery, clock.now()],
    );
    await audit(id, req, 'limits_updated', l);
    return { ok: true };
  });

  app.get('/console/default-limits', async () => {
    const r = await db.query<LimitRow>(
      'select tokens_per_day, tokens_per_week, tokens_per_month, max_rows_per_query from default_limits',
    );
    return limitsOut(r.rows[0]!);
  });

  app.put('/console/default-limits', async (req, reply) => {
    const p = limitsBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const l = p.data;
    await db.query(
      `update default_limits set tokens_per_day = $1, tokens_per_week = $2, tokens_per_month = $3,
         max_rows_per_query = $4, updated_at = $5`,
      [l.tokensPerDay, l.tokensPerWeek, l.tokensPerMonth, l.maxRowsPerQuery, clock.now()],
    );
    await audit(null, req, 'default_limits_updated', l);
    return { ok: true };
  });

  // ---- AI settings. The key is encrypted on the way in and never read back; only the last 4 are kept in clear. ----

  app.get('/console/ai-settings', async () => {
    const r = await db.query('select api_key_last4, default_model from ai_settings');
    return { apiKeyLast4: r.rows[0].api_key_last4 as string | null, defaultModel: r.rows[0].default_model as string };
  });

  app.put('/console/ai-settings/api-key', async (req, reply) => {
    const p = z.object({ apiKey: z.string().trim().min(8).max(500) }).safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const last4 = p.data.apiKey.slice(-4);
    await db.query('update ai_settings set api_key_enc = $1, api_key_last4 = $2, updated_at = $3', [
      encryptSecret(p.data.apiKey, config.settingsEncKey),
      last4,
      clock.now(),
    ]);
    await audit(null, req, 'ai_api_key_set', { apiKeyLast4: last4 });
    return { apiKeyLast4: last4 };
  });

  app.delete('/console/ai-settings/api-key', async (req) => {
    await db.query('update ai_settings set api_key_enc = null, api_key_last4 = null, updated_at = $1', [clock.now()]);
    await audit(null, req, 'ai_api_key_deleted', {});
    return { ok: true };
  });

  app.put('/console/ai-settings/default-model', async (req, reply) => {
    const p = z.object({ model }).safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    await db.query('update ai_settings set default_model = $1, updated_at = $2', [p.data.model, clock.now()]);
    await audit(null, req, 'ai_default_model_set', { model: p.data.model });
    return { ok: true };
  });

  app.get('/console/companies/:id/model', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    const r = await db.query<{ model: string | null }>('select model from company_ai_settings where company_id = $1', [id]);
    return { model: r.rows[0]?.model ?? null };
  });

  app.put('/console/companies/:id/model', async (req, reply) => {
    const id = await companyIdParam(req, reply);
    if (!id) return;
    const p = z.object({ model: model.nullable() }).safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    await db.query(
      `insert into company_ai_settings (company_id, model, updated_at) values ($1, $2, $3)
       on conflict (company_id) do update set model = excluded.model, updated_at = excluded.updated_at`,
      [id, p.data.model, clock.now()],
    );
    await audit(id, req, 'company_model_set', { model: p.data.model });
    return { ok: true };
  });
}
