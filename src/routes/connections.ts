import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import { isDevLike, type Config } from '../config.js';
import { decryptForCompany, encryptForCompany } from '../crypto/companyKey.js';
import type { Session } from '../auth/sessions.js';
import type { Pool } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import { takeBudget, usageToday } from '../connectors/budget.js';
import { HUBSPOT_TOOLS, SALESFORCE_TOOLS } from '../connectors/catalog.js';
import { ConnectorError, makeSend, type FetchLike, type Send } from '../connectors/http.js';
import { profileHubspot, testHubspot } from '../connectors/hubspot.js';
import { profileMcp, testMcp, validMcpAddress } from '../connectors/mcp.js';
import {
  authorizeUrl,
  exchangeCode,
  profileSalesforce,
  testSalesforce,
  type SalesforceCreds,
} from '../connectors/salesforce.js';
import { KINDS, type ConnectionKind, type SystemProfile, type ToolInfo } from '../connectors/types.js';
import { defaultMode, MASK_MODES, type MaskMode } from '../connections/masking.js';

type CompanySession = Session & { companyId: string };

const COLUMNS = `kind, address, secret_enc, secret_last4, account_label, tools, allowed_tools, budget_per_minute,
  budget_per_day, last_test_at, last_test_ok, last_test_message, updated_at`;
type Row = {
  kind: ConnectionKind;
  address: string | null;
  secret_enc: string | null;
  secret_last4: string | null;
  account_label: string | null;
  tools: ToolInfo[];
  allowed_tools: string[];
  budget_per_minute: number;
  budget_per_day: number;
  last_test_at: Date | null;
  last_test_ok: boolean | null;
  last_test_message: string | null;
  updated_at: Date;
};
type Approval = { status: 'pending' | 'approved' | 'rejected'; note: string | null } | null;

const STATE_TTL_MS = 10 * 60_000;
const token = z.string().trim().min(8).max(1000).regex(/^\S+$/);
const hubspotBody = z.object({ token }).strict();
const operationsBody = z.object({ address: z.string().max(500), token: token.nullable().optional() }).strict();
const toolsBody = z.object({ allowed: z.array(z.string().max(200)).max(500) }).strict();
const budgetBody = z
  .object({ perMinute: z.number().int().min(1).max(10_000), perDay: z.number().int().min(1).max(10_000_000) })
  .strict();
const masksBody = z
  .object({
    changes: z
      .array(z.object({ object: z.string().max(200), field: z.string().max(200), mode: z.enum(MASK_MODES as [MaskMode, ...MaskMode[]]) }).strict())
      .min(1)
      .max(1000),
  })
  .strict();
const finishBody = z.object({ state: z.string().max(300) }).strict();

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const b64url = (b: Buffer) => b.toString('base64url');
const last4 = (s: string) => s.slice(-4);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConnectionDeps {
  data: Pool;
  control: Pool;
  clock: Clock;
  config: Config;
  fetch: FetchLike;
}

/**
 * Company connections to HubSpot, Salesforce and an operations system (MCP server). Company admins change them;
 * every company user can read their status. Secrets are encrypted with the company's own key and never returned.
 */
export async function connectionRoutes(app: FastifyInstance, opts: ConnectionDeps): Promise<void> {
  const { data, control, clock, config } = opts;
  const key = config.connectorEncKey;
  const redirectUri = `${config.appBaseUrl}/connections/salesforce/callback`;

  function requireCompany(req: FastifyRequest, reply: FastifyReply): CompanySession | null {
    const s = req.session;
    if (!s?.companyId) {
      reply.code(401).send({ error: 'unauthenticated' });
      return null;
    }
    return s as CompanySession;
  }
  function requireAdmin(req: FastifyRequest, reply: FastifyReply): CompanySession | null {
    const s = requireCompany(req, reply);
    if (s && s.role !== 'company_admin') {
      reply.code(403).send({ error: 'forbidden' });
      return null;
    }
    return s;
  }
  const kindOf = (req: FastifyRequest): ConnectionKind | null => {
    const k = (req.params as { kind?: string }).kind;
    return KINDS.includes(k as ConnectionKind) ? (k as ConnectionKind) : null;
  };

  async function record(c: PoolClient, s: CompanySession, kind: ConnectionKind, action: string, detail: object = {}) {
    const now = clock.now();
    await c.query(
      `insert into connection_events (company_id, kind, user_id, acting_super_admin_id, action, detail, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [s.companyId, kind, s.userId, s.actingSuperAdminId, action, JSON.stringify(detail), now],
    );
    await control.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values ($1, $2, $3, $4, $5)`,
      [s.companyId, s.userId, `connection_${action}`, JSON.stringify({ kind, actingSuperAdminId: s.actingSuperAdminId }), now],
    );
  }

  const getRow = async (c: PoolClient, kind: ConnectionKind): Promise<Row | null> =>
    ((await c.query<Row>(`select ${COLUMNS} from connections where kind = $1`, [kind])).rows[0] ?? null);

  async function approvalFor(companyId: string, address: string | null): Promise<Approval> {
    if (!address) return null;
    const r = await control.query<{ status: 'pending' | 'approved' | 'rejected'; note: string | null }>(
      'select status, note from connection_approvals where company_id = $1 and address = $2',
      [companyId, address],
    );
    return r.rows[0] ?? null;
  }

  function statusOf(row: Row | null, approval: Approval): string {
    if (!row || (!row.secret_enc && row.kind !== 'operations') || (row.kind === 'operations' && !row.address)) return 'not_connected';
    if (row.kind === 'operations' && approval?.status !== 'approved') return approval?.status === 'rejected' ? 'rejected' : 'pending_approval';
    if (row.last_test_ok === false) return 'error';
    if (row.last_test_ok === true) return 'connected';
    return 'not_tested';
  }

  async function publicView(c: PoolClient, s: CompanySession, kind: ConnectionKind, row: Row | null) {
    const approval = kind === 'operations' ? await approvalFor(s.companyId, row?.address ?? null) : null;
    return {
      kind,
      status: statusOf(row, approval),
      address: row?.address ?? null,
      accountLabel: row?.account_label ?? null,
      secretLast4: row?.secret_last4 ?? null,
      approvalNote: approval?.status === 'rejected' ? approval.note : null,
      tools: (row?.tools ?? []).map((t) => ({ ...t, allowed: !t.writeLike && (row?.allowed_tools ?? []).includes(t.name) })),
      budget: {
        perMinute: row?.budget_per_minute ?? 60,
        perDay: row?.budget_per_day ?? 5000,
        usedToday: row ? await usageToday(c, s.companyId, kind, clock.now()) : 0,
      },
      lastTest: row?.last_test_at ? { at: row.last_test_at, ok: row.last_test_ok, message: row.last_test_message } : null,
      updatedAt: row?.updated_at ?? null,
    };
  }

  /** A sender whose every call first takes one request from the connection's budget (own short transaction). */
  function senderFor(companyId: string, kind: ConnectionKind, row: Pick<Row, 'budget_per_minute' | 'budget_per_day'> | null): Send {
    return makeSend(opts.fetch, () =>
      withCompany(data, companyId, (c) =>
        takeBudget(c, {
          companyId,
          kind,
          perMinute: row?.budget_per_minute ?? 60,
          perDay: row?.budget_per_day ?? 5000,
          now: clock.now(),
        }),
      ),
    );
  }

  const secrets = <T>(row: Row, companyId: string): T => JSON.parse(decryptForCompany(row.secret_enc!, key, companyId)) as T;

  async function saveSalesforceCreds(companyId: string, creds: SalesforceCreds): Promise<void> {
    await withCompany(data, companyId, (c) =>
      c.query(`update connections set secret_enc = $1, address = $2 where kind = 'salesforce'`, [
        encryptForCompany(JSON.stringify(creds), key, companyId),
        creds.instanceUrl,
      ]),
    );
  }

  /** Runs `fn` with a connection that is ready for network calls, or throws a ConnectorError. */
  async function withLive<T>(
    s: CompanySession,
    kind: ConnectionKind,
    fn: (x: { row: Row; send: Send }) => Promise<T>,
  ): Promise<T> {
    const row = await withCompany(data, s.companyId, (c) => getRow(c, kind));
    if (!row || (kind !== 'operations' && !row.secret_enc) || (kind === 'operations' && !row.address)) {
      throw new ConnectorError('not_configured');
    }
    if (kind === 'operations' && (await approvalFor(s.companyId, row.address))?.status !== 'approved') {
      throw new ConnectorError('not_configured', 'This address is waiting for approval by the platform administrator.');
    }
    if (kind === 'salesforce' && !config.salesforce) throw new ConnectorError('not_configured', 'Salesforce is not set up on this server yet.');
    return fn({ row, send: senderFor(s.companyId, kind, row) });
  }

  async function runTest(s: CompanySession, kind: ConnectionKind): Promise<{ accountLabel: string; tools?: ToolInfo[] }> {
    return withLive(s, kind, async ({ row, send }) => {
      if (kind === 'hubspot') return testHubspot(send, secrets<{ token: string }>(row, s.companyId).token);
      if (kind === 'salesforce') {
        return testSalesforce(send, config.salesforce!, secrets<SalesforceCreds>(row, s.companyId), (c) => saveSalesforceCreds(s.companyId, c));
      }
      const tok = row.secret_enc ? secrets<{ token: string }>(row, s.companyId).token : null;
      return testMcp(send, { address: row.address!, token: tok });
    });
  }

  async function runProfile(s: CompanySession, kind: ConnectionKind): Promise<SystemProfile> {
    return withLive(s, kind, async ({ row, send }) => {
      if (kind === 'hubspot') return profileHubspot(send, secrets<{ token: string }>(row, s.companyId).token);
      if (kind === 'salesforce') {
        return profileSalesforce(send, config.salesforce!, secrets<SalesforceCreds>(row, s.companyId), (c) => saveSalesforceCreds(s.companyId, c));
      }
      const tok = row.secret_enc ? secrets<{ token: string }>(row, s.companyId).token : null;
      return profileMcp(send, { address: row.address!, token: tok });
    });
  }

  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof ConnectorError) return reply.code(200).send({ ok: false, code: e.code, message: e.message });
    throw e;
  };

  app.get('/connections', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const connections = await withCompany(data, s.companyId, async (c) => {
      const out = [];
      for (const k of KINDS) out.push(await publicView(c, s, k, await getRow(c, k)));
      return out;
    });
    return { connections, salesforceAvailable: config.salesforce !== null, canEdit: s.role === 'company_admin' };
  });

  app.put('/connections/hubspot', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const p = hubspotBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const enc = encryptForCompany(JSON.stringify({ token: p.data.token }), key, s.companyId);
    const now = clock.now();
    await withCompany(data, s.companyId, async (c) => {
      await c.query(
        `insert into connections (company_id, kind, secret_enc, secret_last4, tools, allowed_tools, created_at, updated_at, updated_by)
         values ($1, 'hubspot', $2, $3, $4, $5, $6, $6, $7)
         on conflict (company_id, kind) do update set secret_enc = excluded.secret_enc, secret_last4 = excluded.secret_last4,
           tools = excluded.tools, account_label = null, last_test_at = null, last_test_ok = null, last_test_message = null,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [s.companyId, enc, last4(p.data.token), JSON.stringify(HUBSPOT_TOOLS), HUBSPOT_TOOLS.map((t) => t.name), now, s.userId],
      );
      await record(c, s, 'hubspot', 'credentials_saved');
    });
    return { ok: true };
  });

  app.put('/connections/operations', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const p = operationsBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const address = validMcpAddress(p.data.address, isDevLike(config));
    if (!address) return reply.code(400).send({ error: 'invalid_address' });
    const now = clock.now();
    await withCompany(data, s.companyId, async (c) => {
      const before = await getRow(c, 'operations');
      const changed = before?.address !== address;
      let secretEnc = before?.secret_enc ?? null;
      let secretLast4 = before?.secret_last4 ?? null;
      if (p.data.token !== undefined) {
        secretEnc = p.data.token === null ? null : encryptForCompany(JSON.stringify({ token: p.data.token }), key, s.companyId);
        secretLast4 = p.data.token === null ? null : last4(p.data.token);
      }
      await c.query(
        `insert into connections (company_id, kind, address, secret_enc, secret_last4, created_at, updated_at, updated_by)
         values ($1, 'operations', $2, $3, $4, $5, $5, $6)
         on conflict (company_id, kind) do update set address = excluded.address, secret_enc = excluded.secret_enc,
           secret_last4 = excluded.secret_last4, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [s.companyId, address, secretEnc, secretLast4, now, s.userId],
      );
      if (changed || p.data.token !== undefined) {
        await c.query(
          `update connections set last_test_at = null, last_test_ok = null, last_test_message = null, account_label = null
           ${changed ? `, tools = '[]'::jsonb, allowed_tools = '{}'` : ''} where kind = 'operations'`,
        );
      }
      await record(c, s, 'operations', changed ? 'address_saved' : 'credentials_saved', { address });
    });
    await control.query(
      `insert into connection_approvals (company_id, address, requested_by, requested_at) values ($1, $2, $3, $4)
       on conflict (company_id, address) do update set status = 'pending', requested_by = excluded.requested_by,
         requested_at = excluded.requested_at where connection_approvals.status = 'rejected'`,
      [s.companyId, address, s.userId, now],
    );
    return { ok: true };
  });

  app.delete('/connections/:kind', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    await withCompany(data, s.companyId, async (c) => {
      await c.query('delete from connections where kind = $1', [kind]);
      await c.query('delete from system_profiles where kind = $1', [kind]);
      await record(c, s, kind, 'disconnected');
    });
    return { ok: true };
  });

  app.post('/connections/:kind/test', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    let result: { ok: boolean; message: string; accountLabel?: string; tools?: ToolInfo[] };
    try {
      const r = await runTest(s, kind);
      result = { ok: true, message: 'Connected.', accountLabel: r.accountLabel.slice(0, 200), tools: r.tools };
    } catch (e) {
      if (!(e instanceof ConnectorError)) throw e;
      if (e.code === 'not_configured') return fail(reply, e);
      result = { ok: false, message: e.message };
    }
    await withCompany(data, s.companyId, async (c) => {
      await c.query(
        `update connections set last_test_at = $1, last_test_ok = $2, last_test_message = $3,
           account_label = coalesce($4, account_label) where kind = $5`,
        [clock.now(), result.ok, result.message, result.accountLabel ?? null, kind],
      );
      if (result.tools) {
        // Keep earlier choices for tools still offered; new tools start off.
        await c.query(
          `update connections set tools = $1,
             allowed_tools = array(select unnest(allowed_tools) intersect select unnest($2::text[])) where kind = $3`,
          [JSON.stringify(result.tools), result.tools.filter((t) => !t.writeLike).map((t) => t.name), kind],
        );
      }
      await record(c, s, kind, 'tested', { ok: result.ok });
    });
    return { ok: result.ok, message: result.message, accountLabel: result.accountLabel ?? null };
  });

  app.put('/connections/:kind/tools', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    const p = toolsBody.safeParse(req.body);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    return withCompany(data, s.companyId, async (c) => {
      const row = await getRow(c, kind);
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const offered = new Map(row.tools.map((t) => [t.name, t]));
      const allowed = [...new Set(p.data.allowed)];
      if (allowed.some((n) => !offered.has(n) || offered.get(n)!.writeLike)) {
        return reply.code(400).send({ error: 'tool_not_allowed' });
      }
      await c.query('update connections set allowed_tools = $1, updated_at = $2, updated_by = $3 where kind = $4', [
        allowed,
        clock.now(),
        s.userId,
        kind,
      ]);
      await record(c, s, kind, 'tools_changed', { allowed });
      return { ok: true };
    });
  });

  app.put('/connections/:kind/budget', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    const p = budgetBody.safeParse(req.body);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    if (!p.success || p.data.perMinute > p.data.perDay) return reply.code(400).send({ error: 'invalid_request' });
    return withCompany(data, s.companyId, async (c) => {
      const r = await c.query('update connections set budget_per_minute = $1, budget_per_day = $2, updated_at = $3, updated_by = $4 where kind = $5', [
        p.data.perMinute,
        p.data.perDay,
        clock.now(),
        s.userId,
        kind,
      ]);
      if (!r.rowCount) return reply.code(404).send({ error: 'not_found' });
      await record(c, s, kind, 'budget_changed', p.data);
      return { ok: true };
    });
  });

  app.get('/connections/:kind/history', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    const events = await withCompany(data, s.companyId, async (c) =>
      (
        await c.query(
          `select user_id, acting_super_admin_id, action, detail, created_at from connection_events
           where kind = $1 order by seq desc limit 200`,
          [kind],
        )
      ).rows,
    );
    return {
      events: events.map((e) => ({
        userId: e.user_id,
        actingSuperAdmin: e.acting_super_admin_id !== null,
        action: e.action,
        detail: e.detail,
        at: e.created_at,
      })),
    };
  });

  // ---- System profile ----

  app.post('/connections/:kind/profile', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    let profile: SystemProfile;
    try {
      profile = await runProfile(s, kind);
    } catch (e) {
      return fail(reply, e);
    }
    const now = clock.now();
    await withCompany(data, s.companyId, async (c) => {
      await c.query(
        `insert into system_profiles (company_id, kind, profile, built_at, built_by) values ($1, $2, $3, $4, $5)
         on conflict (company_id, kind) do update set profile = excluded.profile, built_at = excluded.built_at, built_by = excluded.built_by`,
        [s.companyId, kind, JSON.stringify(profile), now, s.userId],
      );
      await record(c, s, kind, 'profile_built', { objects: profile.objects.length });
    });
    return { ok: true, profile, builtAt: now };
  });

  const loadProfile = (c: PoolClient, kind: ConnectionKind) =>
    c
      .query<{ profile: SystemProfile; built_at: Date }>('select profile, built_at from system_profiles where kind = $1', [kind])
      .then((r) => r.rows[0] ?? null);

  app.get('/connections/:kind/profile', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    const p = await withCompany(data, s.companyId, (c) => loadProfile(c, kind));
    return p ? { profile: p.profile, builtAt: p.built_at } : { profile: null, builtAt: null };
  });

  // ---- Masking ----

  app.get('/connections/:kind/masks', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    return withCompany(data, s.companyId, async (c) => {
      const p = await loadProfile(c, kind);
      if (!p) return { objects: [] };
      const overrides = new Map(
        (await c.query<{ object: string; field: string; mode: MaskMode }>('select object, field, mode from field_masks where kind = $1', [kind])).rows.map(
          (r) => [`${r.object}\u0000${r.field}`, r.mode],
        ),
      );
      return {
        objects: p.profile.objects.map((o) => ({
          name: o.name,
          label: o.label,
          fields: o.fields.map((f) => {
            const d = defaultMode(f);
            const mode = overrides.get(`${o.name}\u0000${f.name}`) ?? d;
            return { name: f.name, label: f.label, type: f.type, freeText: f.freeText, defaultMode: d, mode };
          }),
        })),
      };
    });
  });

  app.put('/connections/:kind/masks', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    const p = masksBody.safeParse(req.body);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    return withCompany(data, s.companyId, async (c) => {
      const prof = await loadProfile(c, kind);
      if (!prof) return reply.code(409).send({ error: 'no_profile' });
      const fields = new Map<string, (typeof prof.profile.objects)[number]['fields'][number]>();
      for (const o of prof.profile.objects) for (const f of o.fields) fields.set(`${o.name}\u0000${f.name}`, f);
      const now = clock.now();
      const applied: Array<{ object: string; field: string; mode: MaskMode }> = [];
      for (const ch of p.data.changes) {
        const f = fields.get(`${ch.object}\u0000${ch.field}`);
        if (!f) return reply.code(400).send({ error: 'unknown_field' });
        if (ch.mode === defaultMode(f)) {
          await c.query('delete from field_masks where kind = $1 and object = $2 and field = $3', [kind, ch.object, ch.field]);
        } else {
          await c.query(
            `insert into field_masks (company_id, kind, object, field, mode, updated_at, updated_by) values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (company_id, kind, object, field) do update set mode = excluded.mode, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
            [s.companyId, kind, ch.object, ch.field, ch.mode, now, s.userId],
          );
        }
        applied.push(ch);
      }
      await record(c, s, kind, 'masks_changed', { changes: applied });
      return { ok: true };
    });
  });

  // ---- Salesforce sign-in ----

  app.post('/connections/salesforce/start', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    if (!config.salesforce) return reply.code(409).send({ error: 'not_configured' });
    const state = `${s.companyId}.${b64url(randomBytes(32))}`;
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const now = clock.now();
    await withCompany(data, s.companyId, (c) =>
      c.query(
        `insert into oauth_pending (state_hash, company_id, user_id, session_id, verifier_enc, created_at, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [sha256(state), s.companyId, s.userId, s.id, encryptForCompany(verifier, key, s.companyId), now, new Date(now.getTime() + STATE_TTL_MS)],
      ),
    );
    return { url: authorizeUrl(config.salesforce, { state, challenge, redirectUri }) };
  });

  // Salesforce sends the browser back here. SameSite-strict cookies are not sent on that return, so this step
  // only swaps the code for tokens and parks them; the signed-in user confirms from the app (POST .../finish).
  app.get('/connections/salesforce/callback', async (req, reply) => {
    const q = req.query as { code?: unknown; state?: unknown; error?: unknown };
    const failed = () => reply.redirect('/#/connections?salesforce=failed', 303);
    if (typeof q.state !== 'string' || typeof q.code !== 'string' || q.state.length > 300 || q.code.length > 2000) return failed();
    const companyId = q.state.split('.')[0] ?? '';
    if (!UUID_RE.test(companyId) || !config.salesforce) return failed();
    const sf = config.salesforce;
    const stateHash = sha256(q.state);
    const now = clock.now();
    const pending = await withCompany(data, companyId, async (c) =>
      (
        await c.query<{ verifier_enc: string }>(
          `update oauth_pending set used_at = $2 where state_hash = $1 and used_at is null and token_enc is null and expires_at > $2
           returning verifier_enc`,
          [stateHash, now],
        )
      ).rows[0],
    );
    if (!pending) return failed();
    let creds: SalesforceCreds;
    try {
      const row = await withCompany(data, companyId, (c) => getRow(c, 'salesforce'));
      creds = await exchangeCode(senderFor(companyId, 'salesforce', row), sf, {
        code: q.code,
        verifier: decryptForCompany(pending.verifier_enc, key, companyId),
        redirectUri,
      });
    } catch (e) {
      if (e instanceof ConnectorError) return failed();
      throw e;
    }
    await withCompany(data, companyId, (c) =>
      c.query(`update oauth_pending set token_enc = $2, address = $3, used_at = null where state_hash = $1`, [
        stateHash,
        encryptForCompany(JSON.stringify(creds), key, companyId),
        creds.instanceUrl,
      ]),
    );
    return reply.redirect(`/#/connections?salesforce=finish&state=${encodeURIComponent(q.state)}`, 303);
  });

  app.post('/connections/salesforce/finish', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const p = finishBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const now = clock.now();
    const done = await withCompany(data, s.companyId, async (c) => {
      const r = await c.query<{ token_enc: string; address: string }>(
        `update oauth_pending set used_at = $5 where state_hash = $1 and user_id = $2 and session_id = $3 and company_id = $4
           and used_at is null and token_enc is not null and expires_at > $5
         returning token_enc, address`,
        [sha256(p.data.state), s.userId, s.id, s.companyId, now],
      );
      const t = r.rows[0];
      if (!t) return false;
      await c.query(`delete from oauth_pending where expires_at < $1`, [now]);
      await c.query(
        `insert into connections (company_id, kind, address, secret_enc, secret_last4, tools, allowed_tools, created_at, updated_at, updated_by)
         values ($1, 'salesforce', $2, $3, null, $4, $5, $6, $6, $7)
         on conflict (company_id, kind) do update set address = excluded.address, secret_enc = excluded.secret_enc,
           tools = excluded.tools, account_label = null, last_test_at = null, last_test_ok = null, last_test_message = null,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [s.companyId, t.address, t.token_enc, JSON.stringify(SALESFORCE_TOOLS), SALESFORCE_TOOLS.map((x) => x.name), now, s.userId],
      );
      await record(c, s, 'salesforce', 'signed_in', { instance: t.address });
      return true;
    });
    if (!done) return reply.code(400).send({ error: 'invalid_state' });
    return { ok: true };
  });
}
