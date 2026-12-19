import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
import { exchangeHubspotCode, HUBSPOT_MCP_URL, hubspotAuthorizeUrl, refreshHubspotMcp, type HubSpotMcpCreds } from '../connectors/hubspotOAuth.js';
import { profileMcp, testMcp, validMcpAddress } from '../connectors/mcp.js';
import {
  authorizeUrl,
  exchangeCode,
  profileSalesforce,
  refreshSalesforceMcp,
  testSalesforce,
  type SalesforceCreds,
  validSalesforceMcpUrl,
} from '../connectors/salesforce.js';
import { KINDS, type ConnectionKind, type ProfileSample, type SystemProfile, type ToolInfo } from '../connectors/types.js';
import { defaultMode, MASK_MODES, type MaskMode } from '../connections/masking.js';
import { getAiSettingsForCompany } from '../aiSettings.js';
import { draftCrossSystemMapping, draftDictionary, planDictionaryRead, suggestIndustry, summarizeDictionarySample, type SystemMappingEvidence } from '../connections/dictionaryAi.js';
import { loadDictionaryTemplates } from '../connections/dictionaryTemplates.js';
import { loadIndustryCatalog } from '../connections/industryCatalog.js';
import { loadIndustryGuides } from '../connections/industryGuides.js';
import { assessCard, currentSources, sourcesStillCurrent, type SourceVersion } from '../cards/assessment.js';
import { copySeedIfNeeded } from '../cards/seed.js';
import { cardInput, FIELD_COLUMNS, FIELD_NAMES } from '../cards/schema.js';

type CompanySession = Session & { companyId: string };

const COLUMNS = `id, kind, address, secret_enc, secret_last4, account_label, tools, allowed_tools, budget_per_minute,
  budget_per_day, last_test_at, last_test_ok, last_test_message, updated_at`;
type Row = {
  id: string;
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
const dictionarySettingsBody = z.object({
  industry: z.string().trim().min(1).max(100), subIndustry: z.string().trim().min(1).max(100),
  sampleSize: z.number().int().min(1).max(100),
}).strict();
const companyIndustryBody = z.object({ industry: z.string().trim().max(100), subIndustry: z.string().trim().max(100) }).strict()
  .refine((value) => (value.industry === '') === (value.subIndustry === ''));
const companyInstructionsBody = z.object({ instructions: z.string().trim().max(8_000) }).strict();
type DictionarySettings = { industry: string; subIndustry: string; sampleSize: number; instructions: string };
type MaskOverrides = Map<string, MaskMode>;

async function loadMaskOverrides(client: PoolClient, kind: ConnectionKind): Promise<MaskOverrides> {
  const { rows } = await client.query<{ object: string; field: string; mode: MaskMode }>(
    'select object, field, mode from field_masks where kind = $1', [kind],
  );
  return new Map(rows.map((r) => [JSON.stringify([r.object, r.field]), r.mode]));
}

function dictionarySample(size: number, masks: MaskOverrides, selection?: Map<string, Set<string>>) {
  const samples: Record<string, Array<Record<string, string | number | boolean>>> = Object.create(null);
  const sampling: ProfileSample = {
    size,
    ...(selection ? { includeObject: (object: string) => selection.has(object) } : {}),
    canRead(object, field) {
      if (selection && !selection.get(object)?.has(field.name)) return false;
      const override = masks.get(JSON.stringify([object, field.name]));
      if (override) return override === 'unmasked';
      return defaultMode(field) === 'unmasked' && /^(number|int|double|currency|percent|date|datetime|bool|boolean|select|radio|enumeration|picklist|multipicklist)$/i.test(field.type);
    },
    capture(object, fields, records) {
      samples[object] = records.slice(0, size).map((record) => Object.fromEntries(fields.slice(0, 30).flatMap<[string, string | number | boolean]>((field) => {
        const value = record[field];
        return typeof value === 'boolean' || typeof value === 'number' ? [[field, value]]
          : typeof value === 'string' ? [[field, value.slice(0, 100)]] : [];
      })));
    },
  };
  return { sampling, samples };
}

function profileForModel(profile: SystemProfile, sampling: ProfileSample): SystemProfile {
  return { ...profile, objects: profile.objects.map((object) => ({
    ...object, fields: object.fields.map(({ values, ...field }) => sampling.canRead(object.name, field) && values ? { ...field, values } : field),
  })) };
}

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
      tools: (row?.tools ?? []).map((t) => ({ ...t, ...(t.writeLike && row && supportsWrite(row, t.name) ? { canEnable: true } : {}),
        allowed: (row?.allowed_tools ?? []).includes(t.name) })),
      budget: {
        perMinute: row?.budget_per_minute ?? 60,
        perDay: row?.budget_per_day ?? 5000,
        usedToday: row ? await usageToday(c, s.companyId, kind, clock.now()) : 0,
      },
      lastTest: row?.last_test_at ? { at: row.last_test_at, ok: row.last_test_ok, message: row.last_test_message } : null,
      updatedAt: row?.updated_at ?? null,
      mcp: Boolean(row && (kind === 'operations' || isHostedMcp(row))),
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
      if (isHostedMcp(row)) return withHostedMcp(s, row, send, (creds) => testMcp(send, creds));
      if (kind === 'hubspot') return testHubspot(send, secrets<{ token: string }>(row, s.companyId).token);
      if (kind === 'salesforce') {
        return testSalesforce(send, config.salesforce!, secrets<SalesforceCreds>(row, s.companyId), (c) => saveSalesforceCreds(s.companyId, c));
      }
      const tok = row.secret_enc ? secrets<{ token: string }>(row, s.companyId).token : null;
      return testMcp(send, { address: row.address!, token: tok });
    });
  }

  async function runProfile(s: CompanySession, kind: ConnectionKind, sample?: ProfileSample): Promise<SystemProfile> {
    return withLive(s, kind, async ({ row, send }) => {
      const allowed = new Set(row.allowed_tools);
      if (isHostedMcp(row)) return withHostedMcp(s, row, send, (creds) => profileMcp(send, creds, sample, allowed));
      if (kind === 'hubspot') {
        const scoped = sample && { ...sample, includeRelationships: allowed.has('hubspot_get_associations'), includeObject: (object: string) =>
          allowed.has(`hubspot_search_${object}`) && (sample.includeObject?.(object) ?? true) };
        return profileHubspot(send, secrets<{ token: string }>(row, s.companyId).token, scoped);
      }
      if (kind === 'salesforce') {
        const scoped = sample && { ...sample, includeObject: (object: string) =>
          allowed.has('salesforce_soql_query') && (sample.includeObject?.(object) ?? true) };
        return profileSalesforce(send, config.salesforce!, secrets<SalesforceCreds>(row, s.companyId), (c) => saveSalesforceCreds(s.companyId, c), scoped);
      }
      const tok = row.secret_enc ? secrets<{ token: string }>(row, s.companyId).token : null;
      return profileMcp(send, { address: row.address!, token: tok }, sample, allowed);
    });
  }

  function isHostedMcp(row: Row): boolean {
    return (row.kind === 'hubspot' && row.address === HUBSPOT_MCP_URL)
      || (row.kind === 'salesforce' && Boolean(row.address && validSalesforceMcpUrl(row.address)));
  }

  function supportsWrite(row: Row, name: string): boolean {
    return (row.kind === 'hubspot' && row.address === HUBSPOT_MCP_URL && name === 'manage_crm_objects')
      || (row.kind === 'salesforce' && row.address?.endsWith('/platform/sobject-all') === true
        && isHostedMcp(row) && /^(create|update)Records?$/i.test(name));
  }

  async function withHostedMcp<T>(s: CompanySession, row: Row, send: Send, call: (auth: { address: string; token: string }) => Promise<T>) {
    const address = row.address!;
    const creds = secrets<HubSpotMcpCreds | SalesforceCreds>(row, s.companyId);
    try {
      return await call({ address, token: creds.accessToken });
    } catch (error) {
      if (!(error instanceof ConnectorError) || error.code !== 'auth') throw error;
    }
    const refreshed = address === HUBSPOT_MCP_URL && config.hubspotMcp
      ? await refreshHubspotMcp(send, config.hubspotMcp, creds as HubSpotMcpCreds)
      : row.kind === 'salesforce' && config.salesforce
        ? await refreshSalesforceMcp(send, config.salesforce, creds as SalesforceCreds)
        : null;
    if (!refreshed) throw new ConnectorError('not_configured');
    await withCompany(data, s.companyId, (client) => client.query('update connections set secret_enc = $1 where id = $2 and secret_enc = $3',
      [encryptForCompany(JSON.stringify(refreshed), key, s.companyId), row.id, row.secret_enc]));
    return call({ address, token: refreshed.accessToken });
  }

  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof ConnectorError) return reply.code(200).send({ ok: false, code: e.code, message: e.message });
    throw e;
  };

  async function requireNewDictionaryReview(client: PoolClient, kind: ConnectionKind) {
    await client.query(
      `update connection_dictionaries set reviewed_at = null, reviewed_by = null, draft = null, draft_instructions = null, drafted_at = null
       where connection_id = (select id from connections where kind = $1)`, [kind],
    );
    await client.query('delete from cross_system_mappings');
  }

  const dictionaryOptions = () => loadIndustryCatalog(control);

  const loadDictionarySettings = async (client: PoolClient, connectionId: string) => (
    await client.query<DictionarySettings>(
      `select industry, sub_industry as "subIndustry", sample_size as "sampleSize", instructions
       from connection_dictionary_settings where connection_id = $1`, [connectionId],
    )
  ).rows[0] ?? null;

  // The database claim coordinates connection checks across requests and processes.
  async function generateSystemMapping(s: CompanySession, refresh: boolean) {
    const runId = randomUUID();
    const ai = await getAiSettingsForCompany(control, s.companyId, config.settingsEncKey);
    if (!ai.apiKey) return;
    const sources = await withCompany(data, s.companyId, async (client) => {
      const { rows } = await client.query<{
        id: string; kind: ConnectionKind; profile: SystemProfile | null; dictionary: string | null; instructions: string | null;
      }>(
        `select c.id, c.kind, p.profile,
                case when d.reviewed_at is not null then d.dictionary else d.draft end as dictionary,
                case when d.reviewed_at is not null then d.instructions else d.draft_instructions end as instructions
         from connections c left join connection_dictionaries d on d.company_id = c.company_id and d.connection_id = c.id
         left join system_profiles p on p.company_id = c.company_id and p.kind = c.kind
         where c.last_test_ok is true order by c.kind`,
      );
      if (rows.length < 2) return [];
      const claim = await client.query(
        `insert into cross_system_mappings (company_id, run_id, started_at) values ($1, $2, $3)
         on conflict (company_id) do update set run_id = excluded.run_id, started_at = excluded.started_at
         where (cross_system_mappings.run_id is null or cross_system_mappings.started_at < $3 - interval '10 minutes')
           and ($4 or (cross_system_mappings.draft is null and cross_system_mappings.approved is null
             and (cross_system_mappings.last_error_at is null or cross_system_mappings.last_error_at < $3 - interval '5 minutes')))`,
        [s.companyId, runId, clock.now(), refresh],
      );
      if (!claim.rowCount) return [];
      return Promise.all(rows.map(async (row) => ({ ...row,
        settings: await loadDictionarySettings(client, row.id), masks: await loadMaskOverrides(client, row.kind),
      })));
    });
    if (!sources.length) return;
    try {
      const systems: SystemMappingEvidence[] = [];
      for (const source of sources) {
        const { sampling, samples } = dictionarySample(source.settings?.sampleSize ?? 20, source.masks);
        let profile: SystemProfile;
        let coverageNote: string | null = null;
        try {
          profile = await runProfile(s, source.kind, sampling);
        } catch (error) {
          if (!(error instanceof ConnectorError)) throw error;
          profile = source.profile ?? { objects: [] };
          coverageNote = source.profile ? 'Live sampling failed. Schema is from the saved profile.' : 'Live sampling failed and no saved profile is available.';
        }
        systems.push({ system: source.kind, industry: source.settings?.industry ?? '', subIndustry: source.settings?.subIndustry ?? '',
          companyInstructions: source.settings?.instructions ?? '', dictionary: source.dictionary, internalInstructions: source.instructions,
          profile: profileForModel(profile, sampling), samples, coverageNote });
      }
      const guides = await loadIndustryGuides(control, systems.filter((system) => system.industry && system.subIndustry));
      const draft = await draftCrossSystemMapping({ apiKey: ai.apiKey, model: ai.model }, systems, guides);
      await withCompany(data, s.companyId, (client) => client.query(
        `update cross_system_mappings set draft = $1, drafted_at = $2, run_id = null, started_at = null, last_error_at = null
         where run_id = $3`, [draft, clock.now(), runId],
      ));
    } catch {
      await withCompany(data, s.companyId, (client) => client.query(
        `update cross_system_mappings set run_id = null, started_at = null, last_error_at = $1 where run_id = $2`, [clock.now(), runId],
      ));
    }
  }

  const mappingJobs = new Set<Promise<void>>();
  app.addHook('onClose', async () => { await Promise.allSettled(mappingJobs); });
  function scheduleSystemMapping(s: CompanySession, refresh = false) {
    const job = generateSystemMapping(s, refresh).catch(() => app.log.warn('Cross-system mapping job could not start'));
    mappingJobs.add(job);
    void job.finally(() => mappingJobs.delete(job));
  }

  app.get('/connections/:kind/dictionary-settings', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    const settings = await withCompany(data, s.companyId, async (client) => {
      const row = await getRow(client, kind);
      return row ? loadDictionarySettings(client, row.id) : null;
    });
    return { settings, options: await dictionaryOptions() };
  });

  app.post('/connections/:kind/dictionary-suggest', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    if (!kindOf(req)) return reply.code(404).send({ error: 'not_found' });
    const ai = await getAiSettingsForCompany(control, s.companyId, config.settingsEncKey);
    if (!ai.apiKey) return reply.code(409).send({ error: 'ai_not_configured' });
    const { rows: [company] } = await control.query<{ name: string }>('select name from companies where id = $1', [s.companyId]);
    if (!company) return reply.code(404).send({ error: 'not_found' });
    try {
      return { suggestion: await suggestIndustry({ apiKey: ai.apiKey, model: ai.model }, company.name, await dictionaryOptions()) };
    } catch {
      return reply.code(502).send({ error: 'suggestion_unavailable' });
    }
  });

  app.put('/connections/:kind/dictionary-settings', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    const parsed = dictionarySettingsBody.safeParse(req.body);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const { industry, subIndustry, sampleSize } = parsed.data;
    const options = await dictionaryOptions();
    if (!options.some((o) => o.industry === industry && o.subIndustries.includes(subIndustry))) {
      return reply.code(400).send({ error: 'invalid_classification' });
    }
    return withCompany(data, s.companyId, async (client) => {
      const row = await getRow(client, kind);
      if (!row) return reply.code(404).send({ error: 'not_found' });
      await client.query(
        `insert into connection_dictionary_settings (company_id, connection_id, industry, sub_industry, sample_size)
         values ($1, $2, $3, $4, $5) on conflict (company_id, connection_id)
         do update set industry = excluded.industry, sub_industry = excluded.sub_industry, sample_size = excluded.sample_size`,
        [s.companyId, row.id, industry, subIndustry, sampleSize],
      );
      return { ok: true };
    });
  });

  app.put('/connections/:kind/dictionary-instructions', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    const parsed = companyInstructionsBody.safeParse(req.body);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const saved = await withCompany(data, s.companyId, (client) => client.query(
      `insert into connection_dictionary_settings (company_id, connection_id, industry, sub_industry, sample_size, instructions)
       select company_id, id, '', '', 20, $2 from connections where kind = $1
       on conflict (company_id, connection_id) do update set instructions = excluded.instructions`, [kind, parsed.data.instructions],
    ));
    if (!saved.rowCount) return reply.code(404).send({ error: 'not_found' });
    return { ok: true };
  });

  app.post('/connections/:kind/dictionary-draft', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    const ai = await getAiSettingsForCompany(control, s.companyId, config.settingsEncKey);
    if (!ai.apiKey) return reply.code(409).send({ error: 'ai_not_configured' });
    const source = await withCompany(data, s.companyId, async (client) => {
      const row = await getRow(client, kind);
      if (!row) return null;
      const settings = await loadDictionarySettings(client, row.id);
      if (!settings?.industry || !settings.subIndustry) return null;
      return { row, settings, masks: await loadMaskOverrides(client, kind) };
    });
    if (!source) return reply.code(409).send({ error: 'dictionary_settings_required' });
    const { industry, subIndustry, sampleSize, instructions } = source.settings;
    const [templates, [industryGuide]] = await Promise.all([
      loadDictionaryTemplates(control), loadIndustryGuides(control, [{ industry, subIndustry }]),
    ]);
    const template = templates.find((t) => t.kind === kind && t.industry === industry && t.subIndustry === subIndustry)
      ?? templates.find((t) => t.kind === kind && t.industry === 'Supply chain and logistics'
        && industry === 'Supply chain' && t.subIndustry === subIndustry) ?? null;
    const { samples, sampling } = dictionarySample(sampleSize, source.masks);
    let profile: SystemProfile;
    try {
      profile = await runProfile(s, kind, sampling);
    } catch (error) {
      return fail(reply, error);
    }
    // Keep private samples transient and only send selected field values to the model.
    const modelProfile = profileForModel(profile, sampling);
    let draft: Awaited<ReturnType<typeof draftDictionary>>;
    try {
      draft = await draftDictionary({ apiKey: ai.apiKey, model: ai.model }, {
        industry, subIndustry, companyInstructions: instructions, template, industryGuide, profile: modelProfile, samples,
      });
    } catch {
      return reply.code(502).send({ error: 'draft_unavailable' });
    }
    const saved = await withCompany(data, s.companyId, async (client) => {
      const row = await client.query('select id from connections where id = $1 and updated_at = $2 for update', [source.row.id, source.row.updated_at]);
      const settings = await loadDictionarySettings(client, source.row.id);
      if (!row.rowCount || JSON.stringify(settings) !== JSON.stringify(source.settings)) return false;
      await client.query(
        `insert into connection_dictionaries (company_id, connection_id, industry, sub_industry, dictionary, instructions, draft, draft_instructions, drafted_at)
         values ($1, $2, $3, $4, '', $5, $6, $7, $8) on conflict (company_id, connection_id)
         do update set draft = excluded.draft, draft_instructions = excluded.draft_instructions, drafted_at = excluded.drafted_at`,
        [s.companyId, source.row.id, industry, subIndustry, template?.instructions ?? '', draft.dictionary, draft.instructions, clock.now()],
      );
      return true;
    });
    if (!saved) return reply.code(409).send({ error: 'connection_changed' });
    scheduleSystemMapping(s, true);
    return { ok: true };
  });

  app.post('/connections/:kind/dictionary-analysis', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const kind = kindOf(req);
    const request = z.object({ question: z.string().trim().min(1).max(2000) }).strict().safeParse(req.body);
    if (!kind) return reply.code(404).send({ error: 'not_found' });
    if (!request.success) return reply.code(400).send({ error: 'invalid_request' });
    const { question } = request.data;
    const ai = await getAiSettingsForCompany(control, s.companyId, config.settingsEncKey);
    if (!ai.apiKey) return reply.code(409).send({ error: 'ai_not_configured' });
    const settings = { apiKey: ai.apiKey, model: ai.model };
    const source = await withCompany(data, s.companyId, async (client) => {
      const row = await getRow(client, kind);
      if (!row || !(isHostedMcp(row) || kind === 'operations')) return null;
      const approved = (await client.query<{ dictionary: string; instructions: string; industry: string; subIndustry: string }>(
        'select dictionary, instructions, industry, sub_industry as "subIndustry" from connection_dictionaries where connection_id = $1 and reviewed_at is not null', [row.id],
      )).rows[0];
      if (!approved) return null;
      const mapping = (await client.query<{ approved: string }>(
        'select approved from cross_system_mappings where reviewed_at is not null',
      )).rows[0]?.approved ?? null;
      return { row, approved, mapping, company: await loadDictionarySettings(client, row.id), masks: await loadMaskOverrides(client, kind) };
    });
    if (!source) return reply.code(409).send({ error: 'reviewed_mcp_dictionary_required' });
    const size = source.company?.sampleSize ?? 20;
    let schema: SystemProfile;
    try {
      schema = await runProfile(s, kind);
    } catch (error) {
      return fail(reply, error);
    }
    const { sampling: policy } = dictionarySample(size, source.masks);
    const objects = schema.objects.map((object) => ({ name: object.name,
      fields: object.fields.filter((field) => policy.canRead(object.name, field)).map((field) => field.name),
    })).filter((object) => object.fields.length);
    if (!objects.length) return reply.code(409).send({ error: 'no_sample_schema' });
    try {
      const companyInstructions = source.company?.instructions ?? '';
      const [industryGuide] = await loadIndustryGuides(control, [source.approved]);
      const plan = await planDictionaryRead(settings, { question, objects,
        dictionary: source.approved.dictionary, internalInstructions: source.approved.instructions, companyInstructions,
        crossSystemMapping: source.mapping, industryGuide });
      const selection = new Map<string, Set<string>>();
      for (const item of plan) {
        const permitted = objects.find((object) => object.name === item.name);
        if (!permitted || item.fields.some((field) => !permitted.fields.includes(field))) {
          return reply.code(502).send({ error: 'invalid_read_plan' });
        }
        selection.set(item.name, new Set(item.fields));
      }
      const { sampling, samples } = dictionarySample(size, source.masks, selection);
      const evidence = (await runProfile(s, kind, sampling)).objects.filter((object) => selection.has(object.name)).map((object) => ({
        ...object, fields: object.fields.filter((field) => sampling.canRead(object.name, field)),
      }));
      if (!Object.values(samples).some((rows) => rows.length)) return reply.code(409).send({ error: 'no_sample_records' });
      const answer = await summarizeDictionarySample(settings, { question, companyInstructions, evidence, samples });
      return { ok: true, answer };
    } catch (error) {
      if (error instanceof ConnectorError) return fail(reply, error);
      return reply.code(502).send({ error: 'analysis_unavailable' });
    }
  });

  const oauthCallback = (provider: 'hubspot' | 'salesforce') =>
    `${config.appBaseUrl}/connections/${provider}/callback`;

  const assessing = new Set<string>();
  app.post('/connections/card-assessments', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    if (assessing.has(s.companyId)) return reply.code(409).send({ error: 'assessment_running' });
    assessing.add(s.companyId);
    try {
      const industry = (await control.query<{ industry: string | null; sub_industry: string | null }>(
        'select industry, sub_industry from companies where id = $1', [s.companyId],
      )).rows[0];
      if (!industry?.industry || !industry.sub_industry) return reply.code(409).send({ error: 'company_industry_required' });
      const candidates = await withCompany(data, s.companyId, async (client) => {
        const rows = await currentSources(client);
        return Promise.all(rows.map(async (source) => ({ ...source, row: await getRow(client, source.kind), masks: await loadMaskOverrides(client, source.kind) })));
      });
      const sources: Array<SourceVersion & { profile: SystemProfile }> = [];
      for (const { row, masks, ...source } of candidates) {
        const approval = source.kind === 'operations' ? await approvalFor(s.companyId, row?.address ?? null) : null;
        if (statusOf(row, approval) !== 'connected') continue;
        try {
          const { sampling } = dictionarySample(20, masks);
          const profile = await runProfile(s, source.kind, { ...sampling, includeRelationships: false, capture() {} });
          sources.push({ ...source, profile: { objects: profile.objects.map((object) => ({ ...object,
            fields: object.fields.filter((field) => sampling.canRead(object.name, field)),
          })) } });
        } catch (error) {
          if (!(error instanceof ConnectorError)) throw error;
          req.log.warn({ kind: source.kind, code: error.code }, 'Card assessment could not sample connection');
        }
      }
      if (!sources.length) return reply.code(409).send({ error: candidates.length ? 'assessment_source_unavailable' : 'system_connection_required' });
      await copySeedIfNeeded(data, control, s.companyId, clock);
      const defaults = (await control.query<{ fields: unknown }>(`select (d.fields - 'domain') || jsonb_build_object('position', d.position) as fields
        from default_cards d join default_card_sets scope on scope.id = d.set_id
        where lower(scope.industry) = lower($1) and lower(scope.sub_industry) = lower($2)
        order by d.position, d.id`, [industry.industry, industry.sub_industry])).rows;
      const at = clock.now();
      const versions = sources.map(({ kind, id, updatedAt }) => ({ kind, id, updatedAt }));
      const counts = await withCompany(data, s.companyId, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 41))', [s.companyId]);
        if (!await sourcesStillCurrent(client, versions)) return null;
        for (const entry of defaults) {
          const card = cardInput.safeParse(entry.fields);
          if (!card.success) continue;
          if ((await client.query('select 1 from cards where lower(title) = lower($1) and lower(lane) = lower($2)',
            [card.data.title, card.data.lane])).rowCount) continue;
          await client.query(`insert into cards (company_id, created_at, updated_at, ${FIELD_NAMES.map((name) => FIELD_COLUMNS[name]).join(', ')})
            values ($1,$2,$2,${FIELD_NAMES.map((_, index) => `$${index + 3}`).join(', ')})`,
          [s.companyId, at, ...FIELD_NAMES.map((name) => card.data[name])]);
        }
        const cards = (await client.query<{ id: string; version: number; title: string; investigation_guide: string }>(
          'select id, version, title, investigation_guide from cards order by id for update',
        )).rows;
        const counts = { data_found: 0, no_matching_data: 0, needs_mapping: 0, not_relevant: 0 };
        for (const card of cards) {
          const outcome = assessCard(card, sources, at);
          const saved = await client.query<{ status: keyof typeof counts }>(`insert into card_source_assessments
            (company_id, card_id, card_version, status, reason, evidence, sources, industry, sub_industry, skill_draft, assessed_at)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (company_id, card_id) do update
            set card_version = excluded.card_version, status = excluded.status, reason = excluded.reason, evidence = excluded.evidence,
                sources = excluded.sources, industry = excluded.industry, sub_industry = excluded.sub_industry,
                skill_draft = excluded.skill_draft, assessed_at = excluded.assessed_at, approved_skill = null, reviewed_by = null
            where card_source_assessments.status <> 'not_relevant' or card_source_assessments.card_version <> excluded.card_version
              or card_source_assessments.industry <> excluded.industry or card_source_assessments.sub_industry <> excluded.sub_industry
            returning status`, [s.companyId, card.id, card.version, outcome.status, outcome.reason, JSON.stringify(outcome.evidence),
            JSON.stringify(versions), industry.industry, industry.sub_industry, outcome.skill_draft, at]);
          counts[saved.rows[0]?.status ?? 'not_relevant']++;
        }
        return counts;
      });
      if (!counts) return reply.code(409).send({ error: 'connection_changed' });
      return { counts, sources: sources.map(({ kind }) => kind), assessedAt: at };
    } finally {
      assessing.delete(s.companyId);
    }
  });

  app.get('/connections', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const connections = await withCompany(data, s.companyId, async (c) => {
      const out = [];
      for (const k of KINDS) out.push(await publicView(c, s, k, await getRow(c, k)));
      return out;
    });
    const canEdit = s.role === 'company_admin';
    const company = await control.query<{ industry: string | null; subIndustry: string | null }>(
      'select industry, sub_industry as "subIndustry" from companies where id = $1', [s.companyId],
    );
    const companyIndustry = company.rows[0] ?? { industry: null, subIndustry: null };
    return {
      connections,
      companyIndustry,
      industryOptions: await dictionaryOptions(),
      industryGuideAvailable: companyIndustry.industry && companyIndustry.subIndustry
        ? Boolean((await loadIndustryGuides(control, [{ industry: companyIndustry.industry, subIndustry: companyIndustry.subIndustry }])).length)
        : false,
      salesforceAvailable: config.salesforce !== null,
      hubspotOAuthAvailable: Boolean(config.hubspotMcp),
      canEdit,
      ...(canEdit ? { oauthCallbacks: { hubspot: oauthCallback('hubspot'), salesforce: oauthCallback('salesforce') } } : {}),
    };
  });

  app.put('/connections/company-industry', async (req, reply) => {
    const s = requireAdmin(req, reply);
    if (!s) return reply;
    const parsed = companyIndustryBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const { industry, subIndustry } = parsed.data;
    if (industry) {
      const options = await dictionaryOptions();
      if (!options.some((item) => item.industry === industry && item.subIndustries.includes(subIndustry))) {
        return reply.code(400).send({ error: 'invalid_classification' });
      }
    }
    if (!industry) {
      const previous = await control.query<{ industry: string | null; subIndustry: string | null }>(
        'select industry, sub_industry as "subIndustry" from companies where id = $1', [s.companyId],
      );
      await control.query('update companies set industry = null, sub_industry = null where id = $1', [s.companyId]);
      if (previous.rows[0]?.industry) await control.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
         values ($1, $2, 'company_industry_changed', $3, $4)`,
        [s.companyId, s.userId, JSON.stringify({ from: previous.rows[0], to: null }), clock.now()],
      );
      return { companyIndustry: { industry: null, subIndustry: null }, industryGuideAvailable: false };
    }
    const previous = await control.query<{ industry: string | null; subIndustry: string | null }>(
      'select industry, sub_industry as "subIndustry" from companies where id = $1', [s.companyId],
    );
    await control.query('update companies set industry = $2, sub_industry = $3 where id = $1', [s.companyId, industry, subIndustry]);
    if (previous.rows[0]?.industry !== industry || previous.rows[0]?.subIndustry !== subIndustry) await control.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values ($1, $2, 'company_industry_changed', $3, $4)`,
      [s.companyId, s.userId, JSON.stringify({ from: previous.rows[0], to: { industry, subIndustry } }), clock.now()],
    );
    const guides = await loadIndustryGuides(control, [{ industry, subIndustry }]);
    return { companyIndustry: { industry, subIndustry }, industryGuideAvailable: Boolean(guides.length) };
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
         on conflict (company_id, kind) do update set address = null, secret_enc = excluded.secret_enc, secret_last4 = excluded.secret_last4,
           tools = excluded.tools, allowed_tools = excluded.allowed_tools, account_label = null, last_test_at = null, last_test_ok = null, last_test_message = null,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [s.companyId, enc, last4(p.data.token), JSON.stringify(HUBSPOT_TOOLS), HUBSPOT_TOOLS.map((t) => t.name), now, s.userId],
      );
      await requireNewDictionaryReview(c, 'hubspot');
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
        await requireNewDictionaryReview(c, 'operations');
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
      await c.query('delete from cross_system_mappings');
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
        const row = await getRow(c, kind);
        if (!row) return;
        const enabled = result.tools.filter((t) => !t.writeLike || supportsWrite(row, t.name)).map((t) => t.name);
        const defaults = result.tools.filter((t) => !t.writeLike).map((t) => t.name);
        // Select reads for a newly connected hosted server and preserve explicit choices on later checks.
        await c.query(
          `update connections set tools = $1,
             allowed_tools = case when $4 and tools = '[]'::jsonb then $5::text[]
               else array(select unnest(allowed_tools) intersect select unnest($2::text[])) end where kind = $3`,
          [JSON.stringify(result.tools), enabled, kind, isHostedMcp(row), defaults],
        );
      }
      await record(c, s, kind, 'tested', { ok: result.ok });
    });
    if (result.ok) scheduleSystemMapping(s);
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
      if (allowed.some((n) => !offered.has(n) || (offered.get(n)!.writeLike && !supportsWrite(row, n)))) {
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
      await c.query('update connections set updated_at = greatest($1, updated_at + interval \'1 millisecond\') where kind = $2', [now, kind]);
      return { ok: true };
    });
  });

  // ---- OAuth sign-in ----
  for (const provider of ['salesforce', 'hubspot'] as const) {
    const startPath = `/connections/${provider}`;
    const redirectUri = oauthCallback(provider);
    const available = () => provider === 'salesforce' ? config.salesforce : config.hubspotMcp;

    app.post(`${startPath}/start`, async (req, reply) => {
      const s = requireAdmin(req, reply);
      if (!s) return reply;
      if (!available()) return reply.code(409).send({ error: 'not_configured' });
      const state = `${s.companyId}.${b64url(randomBytes(32))}`;
      const verifier = b64url(randomBytes(48));
      const challenge = b64url(createHash('sha256').update(verifier).digest());
      const now = clock.now();
      await withCompany(data, s.companyId, (c) =>
        c.query(
          `insert into oauth_pending (state_hash, company_id, user_id, session_id, verifier_enc, created_at, expires_at, provider)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [sha256(state), s.companyId, s.userId, s.id, encryptForCompany(verifier, key, s.companyId), now, new Date(now.getTime() + STATE_TTL_MS), provider],
        ),
      );
      const params = { state, challenge, redirectUri };
      return { url: provider === 'salesforce' ? authorizeUrl(config.salesforce!, params) : hubspotAuthorizeUrl(config.hubspotMcp!, params) };
    });

    // The provider sends the browser back here. SameSite-strict cookies are not sent on that return, so this step
    // only swaps the code for tokens and parks them; the signed-in user confirms from the app (POST .../finish).
    app.get(`${startPath}/callback`, async (req, reply) => {
      const q = req.query as { code?: unknown; state?: unknown; error?: unknown };
      const failed = () => reply.redirect(`/#/connections?${provider}=failed`, 303);
      if (typeof q.state !== 'string' || typeof q.code !== 'string' || q.state.length > 300 || q.code.length > 2000) return failed();
      const companyId = q.state.split('.')[0] ?? '';
      if (!UUID_RE.test(companyId) || !available()) return failed();
      const stateHash = sha256(q.state);
      const now = clock.now();
      const pending = await withCompany(data, companyId, async (c) =>
        (
          await c.query<{ verifier_enc: string }>(
            `update oauth_pending set used_at = $2 where state_hash = $1 and used_at is null and token_enc is null and expires_at > $2 and provider = $3
             returning verifier_enc`,
            [stateHash, now, provider],
          )
        ).rows[0],
      );
      if (!pending) return failed();
      let creds: SalesforceCreds | HubSpotMcpCreds;
      try {
        const row = await withCompany(data, companyId, (c) => getRow(c, provider));
        const sender = senderFor(companyId, provider, row);
        const params = {
          code: q.code,
          verifier: decryptForCompany(pending.verifier_enc, key, companyId),
          redirectUri,
        };
        creds = provider === 'salesforce'
          ? await exchangeCode(sender, config.salesforce!, params) : await exchangeHubspotCode(sender, config.hubspotMcp!, params);
      } catch (e) {
        if (e instanceof ConnectorError) return failed();
        throw e;
      }
      await withCompany(data, companyId, (c) =>
        c.query(`update oauth_pending set token_enc = $2, address = $3, used_at = null where state_hash = $1`, [
          stateHash,
          encryptForCompany(JSON.stringify(creds), key, companyId),
          'mcpUrl' in creds && creds.mcpUrl ? creds.mcpUrl : creds.instanceUrl,
        ]),
      );
      return reply.redirect(`/#/connections?${provider}=finish&state=${encodeURIComponent(q.state)}`, 303);
    });

    app.post(`${startPath}/finish`, async (req, reply) => {
      const s = requireAdmin(req, reply);
      if (!s) return reply;
      const p = finishBody.safeParse(req.body);
      if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
      const now = clock.now();
      const done = await withCompany(data, s.companyId, async (c) => {
        const r = await c.query<{ token_enc: string; address: string }>(
          `update oauth_pending set used_at = $5 where state_hash = $1 and user_id = $2 and session_id = $3 and company_id = $4
             and used_at is null and token_enc is not null and expires_at > $5 and provider = $6
           returning token_enc, address`,
          [sha256(p.data.state), s.userId, s.id, s.companyId, now, provider],
        );
        const t = r.rows[0];
        if (!t) return false;
        const tools = provider === 'salesforce' && !validSalesforceMcpUrl(t.address) ? SALESFORCE_TOOLS : [];
        await c.query(`delete from oauth_pending where expires_at < $1`, [now]);
        await c.query(
          `insert into connections (company_id, kind, address, secret_enc, secret_last4, tools, allowed_tools, created_at, updated_at, updated_by)
           values ($1, $8, $2, $3, null, $4, $5, $6, $6, $7)
           on conflict (company_id, kind) do update set address = excluded.address, secret_enc = excluded.secret_enc, secret_last4 = null,
             tools = excluded.tools, allowed_tools = excluded.allowed_tools, account_label = null, last_test_at = null, last_test_ok = null, last_test_message = null,
             updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          [s.companyId, t.address, t.token_enc, JSON.stringify(tools), tools.map((x) => x.name), now, s.userId, provider],
        );
        await requireNewDictionaryReview(c, provider);
        await record(c, s, provider, 'signed_in', { instance: t.address });
        return true;
      });
      if (!done) return reply.code(400).send({ error: 'invalid_state' });
      return { ok: true };
    });
  }
}
