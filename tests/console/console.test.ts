import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { getAiSettingsForCompany } from '../../src/aiSettings.js';
import { createCompany } from '../../src/companies.js';
import { flushMail, makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
const KEY = 'sk-ant-test-1234567890-WXYZ';

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

const db = () => env.pools.control;

async function mkUser(companyId: string | null, role: string) {
  const r = await db().query(
    'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
    [companyId, `${role}-${randomUUID()}@x.test`, role, await hashPassword(PW)],
  );
  return r.rows[0].id as string;
}
async function asUser(userId: string) {
  const { token, session } = await createSession(db(), env.clock, { userId });
  return { cookies: { vl_session: token }, headers: { 'x-csrf-token': session.csrfToken } };
}
async function mkCompany(name: string) {
  const c = await createCompany(db(), env.clock, { name });
  const adminId = await mkUser(c.companyId, 'company_admin');
  return { ...c, adminId };
}

let sa: { cookies: { vl_session: string }; headers: { 'x-csrf-token': string } };
let saId: string;
let A: Awaited<ReturnType<typeof mkCompany>>;
let B: Awaited<ReturnType<typeof mkCompany>>;

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, who = sa) =>
  env.app.inject({ method, url, payload: payload as object, ...who });

beforeAll(async () => {
  saId = await mkUser(null, 'super_admin');
  sa = await asUser(saId);
  A = await mkCompany('Acme');
  B = await mkCompany('Globex');
});

describe('access', () => {
  it('company admin and anonymous get 404 on every console route', async () => {
    const ca = await asUser(A.adminId);
    const routes: Array<['GET' | 'POST' | 'PUT' | 'DELETE', string]> = [
      ['GET', '/console/companies'],
      ['GET', `/console/companies/${A.companyId}/users`],
      ['POST', '/console/companies'],
      ['POST', `/console/companies/${A.companyId}/suspend`],
      ['POST', `/console/companies/${A.companyId}/unsuspend`],
      ['POST', `/console/users/${A.adminId}/reset-totp`],
      ['GET', `/console/companies/${A.companyId}/limits`],
      ['PUT', `/console/companies/${A.companyId}/limits`],
      ['GET', '/console/default-limits'],
      ['PUT', '/console/default-limits'],
      ['GET', '/console/usage/total'],
      ['GET', '/console/ai-settings'],
      ['PUT', '/console/ai-settings/api-key'],
      ['DELETE', '/console/ai-settings/api-key'],
      ['PUT', '/console/ai-settings/default-model'],
      ['PUT', `/console/companies/${A.companyId}/model`],
      ['GET', `/console/companies/${A.companyId}/model`],
      ['GET', '/console/dictionary-templates'],
      ['PUT', '/console/dictionary-templates'],
      ['GET', '/console/industries'],
      ['POST', '/console/industries'],
      ['GET', `/console/companies/${A.companyId}/connection-dictionaries`],
      ['PUT', `/console/companies/${A.companyId}/connection-dictionaries/${randomUUID()}`],
    ];
    for (const [m, u] of routes) {
      expect((await call(m, u, {}, ca)).statusCode, `${m} ${u}`).toBe(404);
      expect((await env.app.inject({ method: m, url: u, payload: {} })).statusCode, `anon ${m} ${u}`).toBe(404);
    }
  });

  it('a log-in-as session of a super admin is not console access', async () => {
    const { token, session } = await createSession(db(), env.clock, {
      userId: A.adminId, actingSuperAdminId: saId, actingCompanyId: A.companyId,
    });
    const r = await env.app.inject({
      method: 'GET', url: '/console/companies', cookies: { vl_session: token },
      headers: { 'x-csrf-token': session.csrfToken },
    });
    expect(r.statusCode).toBe(404);
  });
});

describe('connection dictionaries', () => {
  it('lists admin-defined industry pairs and keeps named templates separate', async () => {
    const category = { industry: 'Manufacturing', subIndustry: 'Electronics' };
    expect((await call('POST', '/console/industries', category)).statusCode).toBe(201);
    expect((await call('POST', '/console/industries', { ...category, industry: 'manufacturing' })).statusCode).toBe(409);
    expect((await call('GET', '/console/industries')).json().industries).toContainEqual({
      industry: category.industry, subIndustries: [category.subIndustry],
    });
    const draft = { ...category, kind: 'hubspot', dictionary: 'Lead data', instructions: 'Use lead dates' };
    expect((await call('PUT', '/console/dictionary-templates', draft)).statusCode).toBe(200);
    expect((await call('PUT', '/console/dictionary-templates', { ...draft, name: 'Warranty', dictionary: 'Warranty data' })).statusCode).toBe(200);
    const variants = (await call('GET', '/console/dictionary-templates')).json().templates.filter(
      (row: { industry: string }) => row.industry === category.industry,
    );
    expect(variants).toMatchObject([
      { name: 'Default', dictionary: 'Lead data' }, { name: 'Warranty', dictionary: 'Warranty data' },
    ]);
  });

  it('saves a reviewed company copy without exposing it across companies or changing the base', async () => {
    const baseResponse = await call('GET', '/console/dictionary-templates');
    expect(baseResponse.statusCode).toBe(200);
    const base = baseResponse.json().templates.find((template: { kind: string }) => template.kind === 'hubspot');
    const admin = await asUser(A.adminId);
    expect((await call('PUT', '/connections/hubspot', { token: 'dictionary-test-token' }, admin)).statusCode).toBe(200);
    const aPath = `/console/companies/${A.companyId}/connection-dictionaries`;
    const bPath = `/console/companies/${B.companyId}/connection-dictionaries`;
    const before = await call('GET', aPath);
    expect(before.statusCode).toBe(200);
    const connection = before.json().connections.find((row: { kind: string }) => row.kind === 'hubspot');
    const payload = {
      industry: base.industry, subIndustry: base.subIndustry,
      dictionary: 'Reviewed HubSpot fields', instructions: 'Use the verified booking date',
    };
    expect((await call('PUT', `${bPath}/${connection.id}`, payload)).statusCode).toBe(404);
    expect((await call('PUT', `${aPath}/${connection.id}`, payload)).statusCode).toBe(200);
    expect((await call('GET', aPath)).json().connections).toContainEqual(expect.objectContaining(payload));
    expect((await call('GET', '/console/dictionary-templates')).json()).toEqual(baseResponse.json());
    expect((await call('GET', '/connections', undefined, admin)).body).not.toContain(payload.dictionary);
    expect((await call('PUT', '/connections/hubspot', { token: 'dictionary-new-token' }, admin)).statusCode).toBe(200);
    expect((await call('GET', aPath)).json().connections).toContainEqual(expect.objectContaining({ ...payload, reviewedAt: null }));
    expect((await call('DELETE', '/connections/hubspot', undefined, admin)).statusCode).toBe(200);
    expect((await call('GET', aPath)).json().connections).toEqual([]);
  });
});

describe('companies', () => {
  it('lists companies with user counts and usage', async () => {
    await mkUser(A.companyId, 'member');
    await db().query("insert into usage_daily (company_id, day, tokens) values ($1, '2026-01-01', 100), ($1, '2025-12-31', 50), ($1, '2025-11-01', 7)", [A.companyId]);
    const r = await call('GET', '/console/companies');
    expect(r.statusCode).toBe(200);
    const list = r.json().companies as Array<Record<string, unknown>>;
    const a = list.find((c) => c.id === A.companyId)!;
    const b = list.find((c) => c.id === B.companyId)!;
    expect(a).toMatchObject({ name: 'Acme', status: 'active', userCount: 2, tokensToday: 100, tokensMonth: 100 });
    expect(a.tokensWeek).toBe(150); // 2026-01-01 is a Thursday; week starts Monday 2025-12-29
    expect(b).toMatchObject({ name: 'Globex', userCount: 1, tokensToday: 0, lastLoginAt: null });
  });

  it('lists users of a company without secrets', async () => {
    const r = await call('GET', `/console/companies/${A.companyId}/users`);
    expect(r.statusCode).toBe(200);
    const text = r.body;
    expect(text).not.toContain('password_hash');
    expect(text).not.toContain('totp_secret');
    expect(r.json().users.length).toBeGreaterThanOrEqual(3);
    expect((await call('GET', '/console/companies/not-a-uuid/users')).statusCode).toBe(404);
  });

  it('creates a company with support user, default limits and an admin invitation mail', async () => {
    await call('PUT', '/console/default-limits', {
      tokensPerDay: 1000, tokensPerWeek: null, tokensPerMonth: 50000, maxRowsPerQuery: 200,
    });
    const before = env.mailer.sent.length;
    const r = await call('POST', '/console/companies', { name: 'Initech', adminEmail: ' Boss@Initech.test ' });
    expect(r.statusCode).toBe(201);
    const id = r.json().companyId as string;
    const users = await db().query('select role from users where company_id = $1', [id]);
    expect(users.rows.map((u) => u.role)).toEqual(['support']);
    const inv = await db().query('select email, role, invited_by from invitations where company_id = $1', [id]);
    expect(inv.rows[0]).toMatchObject({ email: 'boss@initech.test', role: 'company_admin', invited_by: saId });
    expect(env.mailer.sent.length).toBe(before + 1);
    expect(env.mailer.sent.at(-1)!.to).toBe('boss@initech.test');
    expect(env.mailer.sent.at(-1)!.text).toContain('/invite/');
    const lim = await call('GET', `/console/companies/${id}/limits`);
    expect(lim.json()).toEqual({ tokensPerDay: 1000, tokensPerWeek: null, tokensPerMonth: 50000, maxRowsPerQuery: 200 });
    const audit = await db().query("select actor_user_id from audit_events where action = 'company_created' and company_id = $1", [id]);
    expect(audit.rows[0].actor_user_id).toBe(saId);
  });

  it('rejects a bad body and an email that already has an account', async () => {
    expect((await call('POST', '/console/companies', { name: '', adminEmail: 'x@y.test' })).statusCode).toBe(400);
    expect((await call('POST', '/console/companies', { name: 'Z', adminEmail: 'nope' })).statusCode).toBe(400);
    const u = await db().query('select email from users where id = $1', [A.adminId]);
    expect((await call('POST', '/console/companies', { name: 'Z', adminEmail: u.rows[0].email })).statusCode).toBe(409);
  });

  it('suspends a company: sessions die on the next request and an audit row is written', async () => {
    const C = await mkCompany('Suspendco');
    const ca = await asUser(C.adminId);
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...ca })).statusCode).toBe(200);
    const r = await call('POST', `/console/companies/${C.companyId}/suspend`);
    expect(r.statusCode).toBe(200);
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...ca })).statusCode).toBe(401);
    const s = await db().query('select status from companies where id = $1', [C.companyId]);
    expect(s.rows[0].status).toBe('suspended');
    const audit = await db().query("select actor_user_id from audit_events where action = 'company_suspended' and company_id = $1", [C.companyId]);
    expect(audit.rows[0].actor_user_id).toBe(saId);
    expect((await call('POST', `/console/companies/${randomUUID()}/suspend`)).statusCode).toBe(404);
  });

  it('unsuspends a company: its users can sign in again (new sessions work) and an audit row is written', async () => {
    const C = await mkCompany('Pausedco');
    const before = await asUser(C.adminId);
    expect((await call('POST', `/console/companies/${C.companyId}/suspend`)).statusCode).toBe(200);
    const r = await call('POST', `/console/companies/${C.companyId}/unsuspend`);
    expect(r.statusCode).toBe(200);
    expect((await db().query('select status from companies where id = $1', [C.companyId])).rows[0].status).toBe('active');
    const ca = await asUser(C.adminId);
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...ca })).statusCode).toBe(200);
    // a session from before the suspension does not come back to life
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...before })).statusCode).toBe(401);
    const audit = await db().query("select actor_user_id from audit_events where action = 'company_unsuspended' and company_id = $1", [C.companyId]);
    expect(audit.rows.map((x) => x.actor_user_id)).toEqual([saId]);
    expect((await call('POST', `/console/companies/${randomUUID()}/unsuspend`)).statusCode).toBe(404);
  });
});

describe('limits', () => {
  it('round-trips per-company limits and audits', async () => {
    const body = { tokensPerDay: 10, tokensPerWeek: 70, tokensPerMonth: null, maxRowsPerQuery: 500 };
    expect((await call('PUT', `/console/companies/${B.companyId}/limits`, body)).statusCode).toBe(200);
    expect((await call('GET', `/console/companies/${B.companyId}/limits`)).json()).toEqual(body);
    const a = await db().query("select 1 from audit_events where action = 'limits_updated' and company_id = $1 and actor_user_id = $2", [B.companyId, saId]);
    expect(a.rowCount).toBe(1);
    expect((await call('GET', `/console/companies/${randomUUID()}/limits`)).statusCode).toBe(404);
  });

  it('rejects negative, zero, fractional, string and missing values', async () => {
    const ok = { tokensPerDay: 1, tokensPerWeek: 1, tokensPerMonth: 1, maxRowsPerQuery: 1 };
    for (const bad of [-5, 0, 1.5, '10', Number.MAX_SAFE_INTEGER + 2]) {
      expect((await call('PUT', `/console/companies/${B.companyId}/limits`, { ...ok, tokensPerDay: bad })).statusCode).toBe(400);
      expect((await call('PUT', '/console/default-limits', { ...ok, maxRowsPerQuery: bad })).statusCode).toBe(400);
    }
    expect((await call('PUT', `/console/companies/${B.companyId}/limits`, { tokensPerDay: 1 })).statusCode).toBe(400);
  });

  it('default limits round-trip', async () => {
    const body = { tokensPerDay: null, tokensPerWeek: null, tokensPerMonth: null, maxRowsPerQuery: null };
    expect((await call('PUT', '/console/default-limits', body)).statusCode).toBe(200);
    expect((await call('GET', '/console/default-limits')).json()).toEqual(body);
  });

  it('usage total sums all companies', async () => {
    const r = await call('GET', '/console/usage/total');
    expect(r.json()).toEqual({ tokensToday: 100, tokensWeek: 150, tokensMonth: 100 });
  });
});

describe('ai settings', () => {
  it('stores the key encrypted and returns only the last 4', async () => {
    const put = await call('PUT', '/console/ai-settings/api-key', { apiKey: KEY });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ apiKeyLast4: 'WXYZ' });
    const get = await call('GET', '/console/ai-settings');
    expect(get.json()).toEqual({ apiKeyLast4: 'WXYZ', defaultModel: 'claude-sonnet-4-5' });
    for (const body of [put.body, get.body]) expect(body).not.toContain(KEY);
    const raw = await db().query('select api_key_enc from ai_settings');
    expect(raw.rows[0].api_key_enc).not.toBe(KEY);
    expect(raw.rows[0].api_key_enc).not.toContain(KEY);
    const s = await getAiSettingsForCompany(db(), A.companyId, env.cfg.settingsEncKey);
    expect(s.apiKey).toBe(KEY);
  });

  it('no console response contains the full key', async () => {
    const urls = ['/console/companies', '/console/default-limits', '/console/usage/total', '/console/ai-settings',
      `/console/companies/${A.companyId}/users`, `/console/companies/${A.companyId}/limits`];
    for (const u of urls) expect((await call('GET', u)).body).not.toContain(KEY);
  });

  it('console role cannot read the encrypted key column', async () => {
    await expect(env.pools.consoleControl.query('select api_key_enc from ai_settings')).rejects.toMatchObject({ code: '42501' });
  });

  it('validates the key, deletes it, and audits without the key', async () => {
    expect((await call('PUT', '/console/ai-settings/api-key', { apiKey: '' })).statusCode).toBe(400);
    expect((await call('PUT', '/console/ai-settings/api-key', {})).statusCode).toBe(400);
    expect((await call('DELETE', '/console/ai-settings/api-key')).statusCode).toBe(200);
    expect((await call('GET', '/console/ai-settings')).json().apiKeyLast4).toBeNull();
    expect((await getAiSettingsForCompany(db(), A.companyId, env.cfg.settingsEncKey)).apiKey).toBeNull();
    const rows = await db().query("select actor_user_id, detail::text as d from audit_events where action like 'ai_%'");
    expect(rows.rowCount).toBeGreaterThanOrEqual(2);
    for (const r of rows.rows) {
      expect(r.actor_user_id).toBe(saId);
      expect(r.d).not.toContain(KEY);
    }
  });

  it('default model and per-company override', async () => {
    expect((await call('PUT', '/console/ai-settings/default-model', { model: 'claude-opus-4.1' })).statusCode).toBe(200);
    expect((await call('GET', '/console/ai-settings')).json().defaultModel).toBe('claude-opus-4.1');
    const k = env.cfg.settingsEncKey;
    expect((await getAiSettingsForCompany(db(), A.companyId, k)).model).toBe('claude-opus-4.1');
    expect((await call('PUT', `/console/companies/${A.companyId}/model`, { model: 'claude-haiku-4-5' })).statusCode).toBe(200);
    expect((await getAiSettingsForCompany(db(), A.companyId, k)).model).toBe('claude-haiku-4-5');
    expect((await call('GET', `/console/companies/${A.companyId}/model`)).json()).toEqual({ model: 'claude-haiku-4-5' });
    expect((await call('GET', `/console/companies/${B.companyId}/model`)).json()).toEqual({ model: null });
    expect((await getAiSettingsForCompany(db(), B.companyId, k)).model).toBe('claude-opus-4.1');
    expect((await call('PUT', `/console/companies/${A.companyId}/model`, { model: null })).statusCode).toBe(200);
    expect((await getAiSettingsForCompany(db(), A.companyId, k)).model).toBe('claude-opus-4.1');
    expect((await call('PUT', `/console/companies/${randomUUID()}/model`, { model: null })).statusCode).toBe(404);
  });

  it('rejects invalid model strings', async () => {
    for (const model of ['', 'Claude Opus', 'a/b', 'UPPER', 'x;y', 5]) {
      expect((await call('PUT', '/console/ai-settings/default-model', { model })).statusCode, String(model)).toBe(400);
      expect((await call('PUT', `/console/companies/${A.companyId}/model`, { model })).statusCode, String(model)).toBe(400);
    }
  });

  it('each change adds an audit row', async () => {
    const actions = (await db().query("select distinct action from audit_events where actor_user_id = $1", [saId])).rows.map((r) => r.action);
    for (const a of ['ai_api_key_set', 'ai_api_key_deleted', 'ai_default_model_set', 'company_model_set', 'default_limits_updated'])
      expect(actions).toContain(a);
  });
});

describe('console_role privileges', () => {
  it('cannot read password_hash or totp_secret, but can read other user columns', async () => {
    const c = env.pools.consoleControl;
    await expect(c.query('select password_hash from users')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('select totp_secret from users')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('select * from users')).rejects.toMatchObject({ code: '42501' });
    expect((await c.query('select id, email, role from users')).rowCount).toBeGreaterThan(0);
  });
  it('cannot delete anything', async () => {
    for (const t of ['companies', 'users', 'usage_limits', 'audit_events', 'ai_settings', 'company_ai_settings'])
      await expect(env.pools.consoleControl.query(`delete from ${t}`), t).rejects.toMatchObject({ code: '42501' });
  });
});

describe('structure', () => {
  const root = path.resolve(__dirname, '../..');
  const read = (f: string) => readFileSync(path.join(root, f), 'utf8');

  function importsOf(file: string, seen = new Set<string>()): Set<string> {
    if (seen.has(file)) return seen;
    seen.add(file);
    const src = read(file);
    for (const m of src.matchAll(/from\s+'(\.[^']+)'/g)) {
      const rel = m[1]!.replace(/\.js$/, '.ts');
      importsOf(path.relative(root, path.resolve(root, path.dirname(file), rel)), seen);
    }
    return seen;
  }

  it('console module (transitively) never imports withCompany or the AI settings reader', () => {
    const all = importsOf('src/console/routes.ts');
    expect(all.has('src/db/withCompany.ts')).toBe(false);
    expect(all.has('src/aiSettings.ts')).toBe(false);
    expect(read('src/console/routes.ts')).not.toMatch(/withCompany|getAiSettingsForCompany|decryptSecret/);
  });

  it('app.ts registers the console with the console pool and no data pool', () => {
    const src = read('src/app.ts');
    const m = src.match(/app\.register\(consoleRoutes,\s*\{[\s\S]*?\}\);/);
    expect(m).not.toBeNull();
    expect(m![0]).toContain('pools.consoleControl');
    expect(m![0]).not.toMatch(/pools\.data|pools\.control\b|\bpools\b(?!\.consoleControl)/);
  });
});

describe('console_role cannot create privileged users', () => {
  it('cannot insert a users row directly, so not a super_admin', async () => {
    const c = env.pools.consoleControl;
    await expect(
      c.query("insert into users (company_id, email, role) values (null, $1, 'super_admin')", [`sa-${randomUUID()}@x.test`]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      c.query("insert into users (company_id, email, role) values ($1, $2, 'company_admin')", [A.companyId, `ca-${randomUUID()}@x.test`]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('can still create a company with its support user (and only a support user)', async () => {
    const { companyId, supportUserId } = await createCompany(env.pools.consoleControl, env.clock, { name: 'Viaconsole' });
    const r = await db().query('select company_id, role, password_hash, email from users where id = $1', [supportUserId]);
    expect(r.rows[0]).toMatchObject({ company_id: companyId, role: 'support', password_hash: null });
    expect(r.rows[0].email).toBe(`support+${companyId}@vertexlumia.invalid`);
  });
});

describe('console_role cannot forge invitations', () => {
  const hash = () => randomUUID().replace(/-/g, '');
  const fn = (role: string | null, companyId: string | null) =>
    env.pools.consoleControl.query(
      'select create_company_invitation($1, $2, $3, $4, $5, $6) as id',
      [companyId, `inv-${randomUUID()}@x.test`, role, hash(), saId, new Date(env.clock.now().getTime() + 3_600_000)],
    );

  it('cannot insert into invitations directly', async () => {
    await expect(
      env.pools.consoleControl.query(
        "insert into invitations (company_id, email, role, token_hash, expires_at) values (null, $1, 'super_admin', $2, now() + interval '1 hour')",
        [`sa-${randomUUID()}@x.test`, hash()],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('create_company_invitation refuses super_admin, a null company, and other roles', async () => {
    await expect(fn('super_admin', A.companyId)).rejects.toThrow();
    await expect(fn('support', A.companyId)).rejects.toThrow();
    await expect(fn('company_admin', null)).rejects.toThrow();
    await expect(fn(null, A.companyId)).rejects.toThrow();
  });

  it('create_company_invitation accepts company_admin and member for a company', async () => {
    for (const role of ['company_admin', 'member']) {
      const r = await fn(role, A.companyId);
      expect(r.rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('app_control cannot execute create_company_invitation', async () => {
    await expect(
      db().query("select create_company_invitation($1, 'z@x.test', 'member', 'h', null, now() + interval '1 hour')", [A.companyId]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('console create-company sends the admin invite and it can be accepted', async () => {
    const r = await call('POST', '/console/companies', { name: 'Hooli', adminEmail: 'gavin@hooli.test' });
    expect(r.statusCode).toBe(201);
    await flushMail(env.mailer);
    const link = env.mailer.sent.at(-1)!.text.match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    const acc = await env.app.inject({
      method: 'POST',
      url: '/invites/accept',
      payload: { token: link, password: 'correct horse battery staple 9' },
    });
    expect(acc.statusCode).toBe(200);
    const u = await db().query("select role, company_id from users where email = 'gavin@hooli.test'");
    expect(u.rows[0]).toMatchObject({ role: 'company_admin', company_id: r.json().companyId });
  });
});
