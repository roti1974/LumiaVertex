import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { CSRF_HEADER, SESSION_COOKIE, createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { draftCrossSystemMapping, draftDictionary } from '../../src/connections/dictionaryAi.js';
import type { FetchLike } from '../../src/connectors/http.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

vi.mock(import('../../src/connections/dictionaryAi.js'), async (original) => ({
  ...await original(),
  draftCrossSystemMapping: vi.fn(async () => 'Deal and Opportunity are semantic equivalents. The record join is unverified.'),
  draftDictionary: vi.fn(async () => ({ dictionary: 'Draft dictionary', instructions: 'Draft query instructions' })),
}));

let env: TestEnv;
let app: FastifyInstance;
const calls: Array<{ url: string; init: RequestInit }> = [];
let handler: (url: string, init: RequestInit) => Response | Promise<Response> = () => new Response('', { status: 500 });
const fakeFetch: FetchLike = async (url, init) => {
  calls.push({ url, init });
  return handler(url, init);
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const SF = { clientId: 'sf-client', clientSecret: 'sf-secret-value', loginUrl: 'https://login.salesforce.com' };
const TOKEN = 'pat-na1-SECRET-TOKEN-9876';

type Who = { id: string; cookies: Record<string, string>; headers: Record<string, string> };
async function as(userId: string, acting?: string): Promise<Who> {
  const { token, session } = await createSession(env.pools.control, env.clock, { userId, actingSuperAdminId: acting });
  return { id: session.id, cookies: { [SESSION_COOKIE]: token }, headers: { [CSRF_HEADER]: session.csrfToken } };
}
const mkUser = async (companyId: string | null, role: string) =>
  (
    await env.pools.control.query('insert into users (company_id, email, role) values ($1,$2,$3) returning id', [
      companyId,
      `${role}-${randomUUID()}@x.test`,
      role,
    ])
  ).rows[0].id as string;
const call = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, cookies: who.cookies, headers: who.headers });

let companyA: string;
let companyB: string;
let adminA: Who;
let memberA: Who;
let adminB: Who;
let sa: Who;

beforeAll(async () => {
  env = await makeTestEnv();
  app = buildApp({ pools: env.pools, clock: env.clock, mailer: env.mailer,
    config: { ...env.cfg, salesforce: SF, hubspotMcp: { clientId: 'hs-client', clientSecret: 'hs-secret' } }, fetch: fakeFetch });
  await app.ready();
  companyA = (await createCompany(env.pools.consoleControl, env.clock, { name: 'Acme' })).companyId;
  companyB = (await createCompany(env.pools.consoleControl, env.clock, { name: 'Globex' })).companyId;
  adminA = await as(await mkUser(companyA, 'company_admin'));
  memberA = await as(await mkUser(companyA, 'member'));
  adminB = await as(await mkUser(companyB, 'company_admin'));
  sa = await as(await mkUser(null, 'super_admin'));
});
afterAll(async () => {
  await app.close();
  await env.close();
});
beforeEach(() => {
  calls.length = 0;
  handler = () => new Response('', { status: 500 });
});

const conn = async (who: Who, kind: string) =>
  (await call(who, 'GET', '/connections')).json().connections.find((c: { kind: string }) => c.kind === kind);

it('assesses a HubSpot sample, reviews the mapping, and invalidates it on permission changes', async () => {
  const { companyId, supportUserId } = await createCompany(env.pools.consoleControl, env.clock, { name: 'Assessment fixture' });
  const admin = await as(supportUserId);
  const member = await as(await mkUser(companyId, 'member'));
  const scan = '/connections/card-assessments';
  const catalog = (await call(admin, 'GET', '/connections')).json().industryOptions;
  const [scope] = catalog.filter((entry: { subIndustries: string[] }) => entry.subIndustries.includes('Freight forwarding'));
  expect((await call(admin, 'PUT', '/connections/company-industry', { industry: scope.industry, subIndustry: 'Freight forwarding' })).statusCode).toBe(200);
  expect((await call(admin, 'POST', scan, {})).json().error).toBe('system_connection_required');
  handler = (url, init) => {
    if (url.endsWith('/account-info/v3/details')) return json({ portalId: 88 });
    if (url.endsWith('/properties/deals')) return json({ results: [
      { name: 'quote_received', label: 'Quote received', type: 'datetime', fieldType: 'date' },
      { name: 'quote_sent', label: 'Quote sent', type: 'datetime', fieldType: 'date' },
      { name: 'private_notes', label: 'Notes', type: 'string', fieldType: 'textarea' },
    ] });
    if (url.endsWith('/objects/deals/search')) {
      expect(JSON.parse(String(init.body))).toEqual({ limit: 20, properties: ['quote_received', 'quote_sent'] });
      return json({ total: 2, results: [{ properties: { quote_received: '2026-01-01', quote_sent: '2026-01-02' } },
        { properties: { quote_received: '2026-01-03' } }] });
    }
    if (url.endsWith('/pipelines/deals')) return json({ results: [] });
    return json({}, 403);
  };
  expect((await call(admin, 'PUT', '/connections/hubspot', { token: TOKEN })).statusCode).toBe(200);
  expect((await call(admin, 'POST', '/connections/hubspot/test', {})).json().ok).toBe(true);
  expect((await call(member, 'POST', scan, {})).statusCode).toBe(403);
  expect((await call(admin, 'POST', scan, {})).json()).toMatchObject({ sources: ['hubspot'], counts: { data_found: 1 } });
  const cards = (await call(admin, 'GET', '/cards')).json().cards;
  const card = cards.find((entry: { title: string }) => entry.title === 'Quote turnaround');
  const path = `/cards/${card.id}/research`;
  const state = (await call(admin, 'GET', path)).json();
  expect(state).toMatchObject({ readiness: { reason: 'assessment_review_required' }, assessment: {
    status: 'data_found', evidence: [{ field: 'quote_received', eligible: 2, total: 2 }, { field: 'quote_sent', eligible: 1, total: 2 }],
  } });
  const body = { action: 'approve', text: 'Measure coverage of verified quote dates.', assessedAt: state.assessment.assessedAt };
  expect((await call(member, 'PUT', path + '/assessment', body)).statusCode).toBe(403);
  expect((await call(admin, 'PUT', path + '/assessment', body)).statusCode).toBe(200);
  expect((await call(admin, 'GET', path)).json().readiness.ready).toBe(true);
  expect((await call(adminB, 'GET', path)).statusCode).toBe(404);
  env.clock.advance(1);
  expect((await call(admin, 'PUT', '/connections/hubspot/tools', { allowed: [] })).statusCode).toBe(200);
  expect((await call(admin, 'GET', path)).json().readiness.reason).toBe('assessment_required');
});

it('shows company admins the exact callback used by each configured provider', async () => {
  const { oauthCallbacks } = (await call(adminA, 'GET', '/connections')).json();
  for (const provider of ['hubspot', 'salesforce']) {
    expect(oauthCallbacks[provider]).toBe(`${env.cfg.appBaseUrl}/connections/${provider}/callback`);
    const response = await call(adminA, 'POST', `/connections/${provider}/start`, {});
    expect(new URL(response.json().url).searchParams.get('redirect_uri')).toBe(oauthCallbacks[provider]);
  }
  expect((await call(memberA, 'GET', '/connections')).json()).not.toHaveProperty('oauthCallbacks');
});

describe('HubSpot connection', () => {
  it('saves the token encrypted, shows only the last 4, and members cannot change it', async () => {
    expect((await call(memberA, 'PUT', '/connections/hubspot', { token: TOKEN })).statusCode).toBe(403);
    expect((await call(adminA, 'PUT', '/connections/hubspot', { token: 'short' })).statusCode).toBe(400);
    expect((await call(adminA, 'PUT', '/connections/hubspot', { token: TOKEN })).statusCode).toBe(200);
    const list = await call(memberA, 'GET', '/connections');
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain('SECRET-TOKEN');
    expect(list.json().canEdit).toBe(false);
    const h = await conn(memberA, 'hubspot');
    expect(h).toMatchObject({ status: 'not_tested', secretLast4: '9876' });
    expect(h.tools.every((t: { allowed: boolean }) => t.allowed)).toBe(true);
    const stored = await env.pools.data.query(`select secret_enc from connections`); // no company set: RLS hides all
    expect(stored.rows).toHaveLength(0);
    const audit = await env.pools.control.query(`select detail::text as d from audit_events where action like 'connection_%'`);
    expect(audit.rows.map((r) => r.d).join()).not.toContain('SECRET');
  });

  it('tests the connection through the budget and records the account', async () => {
    handler = (url) => (url.endsWith('/account-info/v3/details') ? json({ portalId: 555 }) : json({}, 404));
    const r = await call(adminA, 'POST', '/connections/hubspot/test');
    expect(r.json()).toEqual({ ok: true, message: 'Connected.', accountLabel: 'HubSpot account 555' });
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    const h = await conn(adminA, 'hubspot');
    expect(h).toMatchObject({ status: 'connected', accountLabel: 'HubSpot account 555' });
    expect(h.budget.usedToday).toBe(1);

    handler = () => json({ message: `bad ${TOKEN}` }, 401);
    const bad = await call(adminA, 'POST', '/connections/hubspot/test');
    expect(bad.json()).toMatchObject({ ok: false });
    expect(bad.body).not.toContain('SECRET');
    expect((await conn(adminA, 'hubspot')).status).toBe('error');
  });

  it('stops at the request budget before calling out', async () => {
    expect((await call(adminA, 'PUT', '/connections/hubspot/budget', { perMinute: 1, perDay: 100 })).statusCode).toBe(200);
    expect((await call(adminA, 'PUT', '/connections/hubspot/budget', { perMinute: 10, perDay: 5 })).statusCode).toBe(400);
    env.clock.advance(60_000);
    handler = () => json({ portalId: 1 });
    expect((await call(adminA, 'POST', '/connections/hubspot/test')).json().ok).toBe(true);
    const second = await call(adminA, 'POST', '/connections/hubspot/test');
    expect(second.json()).toMatchObject({ ok: false, message: expect.stringContaining('budget') });
    expect(calls).toHaveLength(1);
    await call(adminA, 'PUT', '/connections/hubspot/budget', { perMinute: 60, perDay: 5000 });
  });

  it('allows only offered read tools', async () => {
    expect((await call(adminA, 'PUT', '/connections/hubspot/tools', { allowed: ['hubspot_search_deals'] })).statusCode).toBe(200);
    expect((await call(adminA, 'PUT', '/connections/hubspot/tools', { allowed: ['hubspot_create_deal'] })).statusCode).toBe(400);
    const h = await conn(adminA, 'hubspot');
    expect(h.tools.filter((t: { allowed: boolean }) => t.allowed).map((t: { name: string }) => t.name)).toEqual(['hubspot_search_deals']);
  });

  it('builds a profile of aggregates and sets masks with defaults', async () => {
    env.clock.advance(60_000);
    handler = (url) => {
      if (url.endsWith('/properties/contacts'))
        return json({ results: [{ name: 'email', label: 'Email', fieldType: 'text' }, { name: 'lifecyclestage', label: 'Stage', fieldType: 'select' }, { name: 'notes', label: 'Notes', fieldType: 'textarea' }] });
      if (url.endsWith('/objects/contacts/search')) return json({ total: 2, results: [{ properties: { email: 'jane@acme.test', lifecyclestage: 'lead' } }] });
      return json({}, 403);
    };
    const r = await call(adminA, 'POST', '/connections/hubspot/profile');
    expect(r.json().ok).toBe(true);
    expect(r.body).not.toContain('jane@acme.test');
    const g = await call(memberA, 'GET', '/connections/hubspot/profile');
    expect(g.json().profile.objects[0]).toMatchObject({ name: 'contacts', count: 2, sampled: 1 });

    const m = (await call(memberA, 'GET', '/connections/hubspot/masks')).json();
    expect(m.objects[0].fields.map((f: { name: string; mode: string }) => [f.name, f.mode])).toEqual([
      ['email', 'masked'],
      ['lifecyclestage', 'unmasked'],
      ['notes', 'excluded'],
    ]);
    expect((await call(memberA, 'PUT', '/connections/hubspot/masks', { changes: [{ object: 'contacts', field: 'email', mode: 'unmasked' }] })).statusCode).toBe(403);
    expect((await call(adminA, 'PUT', '/connections/hubspot/masks', { changes: [{ object: 'contacts', field: 'nope', mode: 'masked' }] })).statusCode).toBe(400);
    expect((await call(adminA, 'PUT', '/connections/hubspot/masks', { changes: [{ object: 'contacts', field: 'notes', mode: 'unmasked' }] })).statusCode).toBe(200);
    const after = (await call(adminA, 'GET', '/connections/hubspot/masks')).json();
    expect(after.objects[0].fields[2]).toMatchObject({ name: 'notes', mode: 'unmasked', defaultMode: 'excluded' });
    const hist = (await call(adminA, 'GET', '/connections/hubspot/history')).json();
    expect(hist.events[0]).toMatchObject({ action: 'masks_changed' });
  });

  it('another company sees none of it', async () => {
    const b = await conn(adminB, 'hubspot');
    expect(b).toMatchObject({ status: 'not_connected', secretLast4: null });
    expect((await call(adminB, 'GET', '/connections/hubspot/profile')).json().profile).toBeNull();
    expect((await call(adminB, 'GET', '/connections/hubspot/masks')).json().objects).toEqual([]);
    expect((await call(adminB, 'POST', '/connections/hubspot/test')).json()).toMatchObject({ ok: false, code: 'not_configured' });
  });

  it('disconnect removes the connection and its profile', async () => {
    expect((await call(adminA, 'DELETE', '/connections/hubspot')).statusCode).toBe(200);
    expect((await conn(adminA, 'hubspot')).status).toBe('not_connected');
    expect((await call(adminA, 'GET', '/connections/hubspot/profile')).json().profile).toBeNull();
  });
});

describe('operations system', () => {
  const ADDR = 'https://mcp.acme.test/mcp';

  it('makes no call until the super admin approves the exact address', async () => {
    expect((await call(adminA, 'PUT', '/connections/operations', { address: 'http://mcp.acme.test/' })).statusCode).toBe(400);
    expect((await call(adminA, 'PUT', '/connections/operations', { address: ADDR, token: 'ops-token-SECRET' })).statusCode).toBe(200);
    expect((await conn(adminA, 'operations')).status).toBe('pending_approval');
    expect((await call(adminA, 'POST', '/connections/operations/test')).json()).toMatchObject({ ok: false, code: 'not_configured' });
    expect(calls).toHaveLength(0);

    const list = await call(sa, 'GET', '/console/approvals');
    expect(list.body).not.toContain('ops-token');
    const item = list.json().approvals.find((a: { address: string }) => a.address === ADDR);
    expect(item).toMatchObject({ companyName: 'Acme', status: 'pending' });
    expect((await call(adminA, 'GET', '/console/approvals')).statusCode).toBe(404);
    expect((await call(sa, 'POST', `/console/approvals/${item.id}/approve`, {})).statusCode).toBe(200);
    expect((await conn(adminA, 'operations')).status).toBe('not_tested');
  });

  it('tests by listing tools, locking writers off', async () => {
    handler = (_url, init) => {
      const body = JSON.parse(String(init.body));
      if (body.method === 'initialize') return json({ jsonrpc: '2.0', id: body.id, result: { serverInfo: { name: 'Ops' } } });
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      return json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'list_shipments' }, { name: 'delete_shipment' }] } });
    };
    expect((await call(adminA, 'POST', '/connections/operations/test')).json()).toMatchObject({ ok: true, accountLabel: 'Ops' });
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer ops-token-SECRET');
    expect((await call(adminA, 'PUT', '/connections/operations/tools', { allowed: ['delete_shipment'] })).statusCode).toBe(400);
    expect((await call(adminA, 'PUT', '/connections/operations/tools', { allowed: ['list_shipments'] })).statusCode).toBe(200);
    const o = await conn(adminA, 'operations');
    expect(o.tools).toEqual([
      { name: 'list_shipments', description: '', writeLike: false, allowed: true },
      { name: 'delete_shipment', description: '', writeLike: true, allowed: false },
    ]);
  });

  it('a new address needs approval again; a rejected one shows the note', async () => {
    await call(adminA, 'PUT', '/connections/operations', { address: 'https://other.acme.test/mcp' });
    expect(await conn(adminA, 'operations')).toMatchObject({ status: 'pending_approval', tools: [] });
    const item = (await call(sa, 'GET', '/console/approvals')).json().approvals.find((a: { address: string }) => a.address === 'https://other.acme.test/mcp');
    await call(sa, 'POST', `/console/approvals/${item.id}/reject`, { note: 'Use the main server' });
    expect(await conn(adminA, 'operations')).toMatchObject({ status: 'rejected', approvalNote: 'Use the main server' });
    expect((await conn(adminB, 'operations')).status).toBe('not_connected');
  });
});

describe('HubSpot MCP sign-in', () => {
  it('binds OAuth state to HubSpot and selects read tools on the first check', async () => {
    const start = await call(adminB, 'POST', '/connections/hubspot/start');
    expect(start.statusCode).toBe(200);
    const url = new URL(start.json().url);
    expect(url.origin).toBe('https://app.hubspot.com');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const state = encodeURIComponent(url.searchParams.get('state')!);
    const wrong = await app.inject(`/connections/salesforce/callback?code=code&state=${state}`);
    expect(wrong.headers.location).toContain('salesforce=failed');
    handler = (endpoint, init) => {
      if (endpoint === 'https://api.hubspot.com/oauth/v3/token') {
        expect(new URLSearchParams(String(init.body)).get('code_verifier')).toBeTruthy();
        return json({ access_token: 'hs-access', refresh_token: 'hs-refresh' });
      }
      expect(endpoint).toBe('https://mcp.hubspot.com/');
      const body = JSON.parse(String(init.body));
      if (body.method === 'initialize') return json({ jsonrpc: '2.0', id: body.id, result: { serverInfo: { name: 'HubSpot MCP' } } });
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      return json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'discover_hubspot_schema' }, { name: 'manage_crm_objects' }] } });
    };
    const callback = await app.inject(`/connections/hubspot/callback?code=code&state=${state}`);
    expect(callback.headers.location).toContain('hubspot=finish');
    expect((await call(adminB, 'POST', '/connections/hubspot/finish', { state: decodeURIComponent(state) })).statusCode).toBe(200);
    expect((await call(adminB, 'POST', '/connections/hubspot/test')).json()).toMatchObject({ ok: true });
    expect((await conn(adminB, 'hubspot')).tools).toEqual([
      expect.objectContaining({ name: 'discover_hubspot_schema', allowed: true }),
      expect.objectContaining({ name: 'manage_crm_objects', canEnable: true, allowed: false }),
    ]);
  });
});

describe('Salesforce sign-in', () => {
  async function start(who: Who): Promise<string> {
    const r = await call(who, 'POST', '/connections/salesforce/start');
    expect(r.statusCode).toBe(200);
    return new URL(r.json().url).searchParams.get('state')!;
  }

  it('connects only after the same signed-in admin confirms, and the state is single-use', async () => {
    const state = await start(adminA);
    handler = (url) => {
      if (url.endsWith('/services/oauth2/token')) return json({ access_token: 'sf-at', refresh_token: 'sf-rt', instance_url: 'https://acme.my.salesforce.com' });
      return json({ records: [{ Name: 'Acme' }] });
    };
    const cb = await app.inject({ method: 'GET', url: `/connections/salesforce/callback?code=abc&state=${encodeURIComponent(state)}` });
    expect(cb.statusCode).toBe(303);
    expect(cb.headers.location).toBe(`/#/connections?salesforce=finish&state=${encodeURIComponent(state)}`);
    expect(String(calls[0]!.init.body)).toContain('code_verifier=');

    const replay = await app.inject({ method: 'GET', url: `/connections/salesforce/callback?code=abc&state=${encodeURIComponent(state)}` });
    expect(replay.headers.location).toBe('/#/connections?salesforce=failed');

    // Another admin of the same company, or another company, cannot finish it.
    const other = await as(await mkUser(companyA, 'company_admin'));
    expect((await call(other, 'POST', '/connections/salesforce/finish', { state })).statusCode).toBe(400);
    expect((await call(adminB, 'POST', '/connections/salesforce/finish', { state })).statusCode).toBe(400);
    expect((await call(adminA, 'POST', '/connections/salesforce/finish', { state })).statusCode).toBe(200);
    expect((await call(adminA, 'POST', '/connections/salesforce/finish', { state })).statusCode).toBe(400);

    const sfc = await conn(adminA, 'salesforce');
    expect(sfc).toMatchObject({ status: 'not_tested', address: 'https://acme.my.salesforce.com' });
    const t = await call(adminA, 'POST', '/connections/salesforce/test');
    expect(t.json()).toMatchObject({ ok: true, accountLabel: 'Salesforce org Acme' });
    expect(t.body + (await call(adminA, 'GET', '/connections')).body).not.toMatch(/sf-at|sf-rt|sf-secret/);
  });

  it('rejects an expired, unknown or failed sign-in', async () => {
    const state = await start(adminA);
    env.clock.advance(11 * 60_000);
    const late = await app.inject({ method: 'GET', url: `/connections/salesforce/callback?code=abc&state=${encodeURIComponent(state)}` });
    expect(late.headers.location).toBe('/#/connections?salesforce=failed');
    const junk = await app.inject({ method: 'GET', url: `/connections/salesforce/callback?code=abc&state=${companyA}.nope` });
    expect(junk.headers.location).toBe('/#/connections?salesforce=failed');
    const denied = await app.inject({ method: 'GET', url: `/connections/salesforce/callback?error=access_denied&state=x` });
    expect(denied.headers.location).toBe('/#/connections?salesforce=failed');
    expect(calls).toHaveLength(0);
  });

  it('says when Salesforce is not set up on the server', async () => {
    const plain = buildApp({ pools: env.pools, clock: env.clock, mailer: env.mailer, config: { ...env.cfg, salesforce: null }, fetch: fakeFetch });
    await plain.ready();
    const r = await plain.inject({ method: 'POST', url: '/connections/salesforce/start', cookies: adminA.cookies, headers: adminA.headers });
    expect(r.statusCode).toBe(409);
    await plain.close();
  });
});

describe('structure', () => {
  it('the console approval module never touches company data', () => {
    expect(readFileSync('src/console/approvals.ts', 'utf8')).not.toMatch(/withCompany|pools\.data|decrypt/);
  });
});

describe('cross-system dictionary mapping', () => {
  it('samples two connected systems, keeps drafts private, and stores approved Markdown', async () => {
    const { companyId } = await createCompany(env.pools.consoleControl, env.clock, { name: 'Forwarding test company' });
    const admin = await as(await mkUser(companyId, 'company_admin'));
    const path = `/console/companies/${companyId}`;
    expect((await call(sa, 'PUT', '/console/ai-settings/api-key', { apiKey: 'model-test-key' })).statusCode).toBe(200);
    try {
      expect((await call(admin, 'PUT', '/connections/hubspot', { token: TOKEN })).statusCode).toBe(200);
      const sf = await call(admin, 'POST', '/connections/salesforce/start');
      const state = new URL(sf.json().url).searchParams.get('state')!;
      handler = (url) => {
        if (url.endsWith('/services/oauth2/token')) return json({ access_token: 'sf-at', refresh_token: 'sf-rt', instance_url: 'https://acme.my.salesforce.com' });
        if (url.includes('/account-info/')) return json({ portalId: 123 });
        if (url.includes('/crm/v4/associations/')) return json({ results: [{ typeId: 5, label: 'Related record' }] });
        if (url.includes('/properties/')) return json({ results: [{ name: 'amount', type: 'number' }, { name: 'email', type: 'string' }] });
        if (url.endsWith('/search')) return json({ total: 1, results: [{ properties: { amount: '42', email: 'private@example.test' } }] });
        if (url.endsWith('/describe')) return json({ fields: [{ name: 'Amount', type: 'currency' }, { name: 'AccountId', type: 'reference', referenceTo: ['Account'] }] });
        if (url.includes('/query?')) return json({ totalSize: 1, records: [{ Amount: 42, Name: 'Example Org', AccountId: 'secret-id' }] });
        return json({ results: [] });
      };
      expect((await app.inject(`/connections/salesforce/callback?state=${encodeURIComponent(state)}&code=abc`)).statusCode).toBe(303);
      expect((await call(admin, 'POST', '/connections/salesforce/finish', { state })).statusCode).toBe(200);
      expect((await call(admin, 'POST', '/connections/hubspot/test')).json().ok).toBe(true);
      expect((await call(admin, 'POST', '/connections/salesforce/test')).json().ok).toBe(true);
      await expect.poll(async () => (await call(sa, 'GET', `${path}/connection-dictionaries`)).json().mapping?.draft).toContain('semantic equivalents');
      const evidence = vi.mocked(draftCrossSystemMapping).mock.calls[0]![1];
      expect(evidence.map((system) => system.system)).toEqual(['hubspot', 'salesforce']);
      expect(evidence[0]!.samples.deals).toEqual([{ amount: '42' }]);
      expect(evidence[0]!.profile.relationships).toContainEqual(
        expect.objectContaining({ fromObject: 'contacts', toObject: 'deals', typeId: 5 }),
      );
      expect(evidence[1]!.samples.Opportunity).toEqual([{ Amount: 42 }]);
      expect(evidence[1]!.profile.objects.find((object) => object.name === 'Opportunity')?.fields).toContainEqual(
        expect.objectContaining({ name: 'AccountId', references: ['Account'] }),
      );
      expect((await call(admin, 'GET', `${path}/connection-dictionaries`)).statusCode).toBe(404);
      expect((await call(admin, 'PUT', `${path}/cross-system-mapping`, { markdown: 'Unapproved' })).statusCode).toBe(404);
      expect((await call(sa, 'PUT', `${path}/cross-system-mapping`, { markdown: 'Approved mapping' })).statusCode).toBe(200);
      expect((await call(sa, 'GET', `${path}/connection-dictionaries`)).json().mapping.approved).toBe('Approved mapping');
      expect((await call(sa, 'GET', `/console/companies/${companyB}/connection-dictionaries`)).json().mapping).toBeNull();
      expect((await call(admin, 'PUT', '/connections/hubspot/dictionary-settings', {
        industry: 'Supply chain and logistics', subIndustry: 'Freight forwarding', sampleSize: 5,
      })).statusCode).toBe(200);
      expect((await call(admin, 'POST', '/connections/hubspot/dictionary-draft')).json().ok).toBe(true);
      expect(draftDictionary).toHaveBeenCalled();
      const dictionaries = (await call(sa, 'GET', `${path}/connection-dictionaries`)).json().connections;
      expect(dictionaries).toContainEqual(expect.objectContaining({ kind: 'hubspot', draft: 'Draft dictionary', draftInstructions: 'Draft query instructions' }));
      expect((await call(admin, 'DELETE', '/connections/hubspot')).statusCode).toBe(200);
      expect((await call(sa, 'GET', `${path}/connection-dictionaries`)).json().mapping).toBeNull();
    } finally {
      await call(sa, 'DELETE', '/console/ai-settings/api-key');
    }
  });
});
