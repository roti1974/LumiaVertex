import { describe, expect, it } from 'vitest';
import { ConnectorError, makeSend, type FetchLike } from '../../src/connectors/http.js';
import { isWriteLike } from '../../src/connectors/writeLike.js';
import { profileHubspot, testHubspot } from '../../src/connectors/hubspot.js';
import { authorizeUrl, exchangeCode, profileSalesforce, testSalesforce, validInstanceUrl } from '../../src/connectors/salesforce.js';
import { listMcpTools, validMcpAddress } from '../../src/connectors/mcp.js';

type Call = { url: string; init: RequestInit };
function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    },
  };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const free = async () => {};
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof ConnectorError ? e.code : String(e);
  }
};

describe('makeSend', () => {
  it('refuses redirects, maps network failures, and runs the budget first', async () => {
    let budget = 0;
    const f = fakeFetch(() => new Response('', { status: 302, headers: { location: 'http://169.254.169.254/' } }));
    const send = makeSend(f.fetch, async () => {
      budget++;
    });
    expect(await codeOf(send({ url: 'https://x.test/' }))).toBe('unreachable');
    expect(budget).toBe(1);
    expect(f.calls[0]!.init.redirect).toBe('manual');

    const over = makeSend(f.fetch, async () => {
      throw new ConnectorError('over_budget');
    });
    expect(await codeOf(over({ url: 'https://x.test/' }))).toBe('over_budget');
    expect(f.calls).toHaveLength(1);

    const boom = makeSend(async () => {
      throw new TypeError('fetch failed');
    }, free);
    expect(await codeOf(boom({ url: 'https://x.test/' }))).toBe('unreachable');
  });

  it('times out', async () => {
    const slow: FetchLike = (_u, init) =>
      new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    expect(await codeOf(makeSend(slow, free, 20)({ url: 'https://x.test/' }))).toBe('timeout');
  });
});

describe('write-like tools', () => {
  it('flags tools whose name says they change data', () => {
    for (const n of ['create_shipment', 'updateOrder', 'delete-record', 'shipments.cancel', 'SendEmail', 'set_status'])
      expect(isWriteLike(n), n).toBe(true);
    for (const n of ['list_shipments', 'getOrder', 'search-customs', 'track_container', 'settings_read'])
      expect(isWriteLike(n), n).toBe(false);
  });
});

describe('HubSpot', () => {
  it('tests the token and labels the account; a bad token is an auth error', async () => {
    const f = fakeFetch((url) => (url.endsWith('/account-info/v3/details') ? json({ portalId: 1234 }) : json({}, 404)));
    expect(await testHubspot(makeSend(f.fetch, free), 'pat-1')).toEqual({ accountLabel: 'HubSpot account 1234' });
    expect(f.calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer pat-1' });
    const bad = fakeFetch(() => json({ message: 'pat-1 is invalid' }, 401));
    const err = await testHubspot(makeSend(bad.fetch, free), 'pat-1').catch((e) => e);
    expect(err).toBeInstanceOf(ConnectorError);
    expect(err.message).not.toContain('pat-1');
  });

  it('profiles objects with fill rates and stages, skipping objects without scope', async () => {
    const f = fakeFetch((url, init) => {
      if (url.endsWith('/properties/contacts'))
        return json({ results: [
          { name: 'email', label: 'Email', fieldType: 'text' },
          { name: 'notes', label: 'Notes', fieldType: 'textarea' },
          { name: 'secret', hidden: true },
        ] });
      if (url.endsWith('/objects/contacts/search')) {
        expect(JSON.parse(String(init.body)).properties).toEqual(['email', 'notes']);
        return json({ total: 42, results: [{ properties: { email: 'a@x.test', notes: '' } }, { properties: { email: null } }] });
      }
      if (url.endsWith('/properties/deals')) return json({ results: [{ name: 'dealstage', label: 'Stage', fieldType: 'select', options: [{ label: 'Won' }, { label: 'Lost' }] }] });
      if (url.endsWith('/objects/deals/search')) return json({ total: 3, results: [] });
      if (url.endsWith('/pipelines/deals')) return json({ results: [{ label: 'Sales', stages: [{ label: 'Quote' }, { label: 'Won' }] }] });
      return json({}, 403);
    });
    const p = await profileHubspot(makeSend(f.fetch, free), 't');
    expect(p.objects.map((o) => o.name)).toEqual(['contacts', 'deals']);
    const contacts = p.objects[0]!;
    expect(contacts).toMatchObject({ count: 42, sampled: 2 });
    expect(contacts.fields).toEqual([
      { name: 'email', label: 'Email', type: 'text', fill: 0.5, freeText: false },
      { name: 'notes', label: 'Notes', type: 'textarea', fill: 0, freeText: true },
    ]);
    expect(JSON.stringify(p)).not.toContain('a@x.test');
    expect(p.objects[1]).toMatchObject({ fields: [{ name: 'dealstage', values: ['Won', 'Lost'], fill: null }], pipelines: [{ name: 'Sales', stages: ['Quote', 'Won'] }] });
  });
});

describe('Salesforce', () => {
  const app = { clientId: 'cid', clientSecret: 'csecret', loginUrl: 'https://login.salesforce.com' };

  it('only accepts Salesforce https instance URLs', () => {
    expect(validInstanceUrl('https://acme.my.salesforce.com')).toBe('https://acme.my.salesforce.com');
    expect(validInstanceUrl('https://acme--dev.sandbox.my.salesforce.com/x')).toBe('https://acme--dev.sandbox.my.salesforce.com');
    for (const bad of ['http://acme.my.salesforce.com', 'https://evil.test', 'https://salesforce.com.evil.test', 'https://u:p@acme.my.salesforce.com', 42])
      expect(validInstanceUrl(bad), String(bad)).toBeNull();
  });

  it('builds a PKCE authorize URL and exchanges the code', async () => {
    const u = new URL(authorizeUrl(app, { state: 's1', challenge: 'c1', redirectUri: 'http://localhost:4000/connections/salesforce/callback' }));
    expect(u.origin + u.pathname).toBe('https://login.salesforce.com/services/oauth2/authorize');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ state: 's1', code_challenge: 'c1', code_challenge_method: 'S256', client_id: 'cid' });
    const f = fakeFetch(() => json({ access_token: 'at', refresh_token: 'rt', instance_url: 'https://acme.my.salesforce.com' }));
    const creds = await exchangeCode(makeSend(f.fetch, free), app, { code: 'c', verifier: 'v', redirectUri: 'r' });
    expect(creds).toEqual({ accessToken: 'at', refreshToken: 'rt', instanceUrl: 'https://acme.my.salesforce.com' });
    expect(String(f.calls[0]!.init.body)).toContain('code_verifier=v');
    const evil = fakeFetch(() => json({ access_token: 'at', refresh_token: 'rt', instance_url: 'https://evil.test' }));
    expect(await codeOf(exchangeCode(makeSend(evil.fetch, free), app, { code: 'c', verifier: 'v', redirectUri: 'r' }))).toBe('bad_response');
  });

  it('refreshes an expired access token once and saves it', async () => {
    let n = 0;
    const f = fakeFetch((url, init) => {
      if (url.endsWith('/oauth2/token')) return json({ access_token: 'at2' });
      n++;
      const h = init.headers as Record<string, string>;
      if (h.authorization === 'Bearer at1') return json([{ errorCode: 'INVALID_SESSION_ID' }], 401);
      return json({ records: [{ Name: 'Acme' }] });
    });
    const saved: string[] = [];
    const creds = { accessToken: 'at1', refreshToken: 'rt', instanceUrl: 'https://acme.my.salesforce.com' };
    const r = await testSalesforce(makeSend(f.fetch, free), app, creds, async (c) => {
      saved.push(c.accessToken);
    });
    expect(r).toEqual({ accountLabel: 'Salesforce org Acme' });
    expect(saved).toEqual(['at2']);
    expect(n).toBe(2);
  });

  it('profiles standard objects without keeping records', async () => {
    const f = fakeFetch((url) => {
      const u = decodeURIComponent(url);
      if (u.includes('/sobjects/Account/describe'))
        return json({ label: 'Account', fields: [
          { name: 'Id', type: 'id' },
          { name: 'Name', type: 'string' },
          { name: 'BillingAddress', type: 'address' },
          { name: 'Industry', type: 'picklist', picklistValues: [{ label: 'Logistics', active: true }, { label: 'Old', active: false }] },
        ] });
      if (u.includes('SELECT COUNT() FROM Account')) return json({ totalSize: 7, records: [] });
      if (u.includes('FROM Account ORDER BY')) {
        expect(u).toContain('SELECT Id, Name, Industry FROM Account');
        return json({ records: [{ Id: '1', Name: 'Acme Ltd', Industry: null }] });
      }
      return json([{ errorCode: 'NOT_FOUND' }], 404);
    });
    const p = await profileSalesforce(makeSend(f.fetch, free), app, { accessToken: 'a', refreshToken: 'r', instanceUrl: 'https://acme.my.salesforce.com' }, free);
    expect(p.objects).toHaveLength(1);
    expect(p.objects[0]).toMatchObject({ name: 'Account', count: 7, sampled: 1 });
    expect(p.objects[0]!.fields.find((x) => x.name === 'Industry')).toMatchObject({ values: ['Logistics'], fill: 0 });
    expect(p.objects[0]!.fields.find((x) => x.name === 'BillingAddress')).toMatchObject({ fill: null });
    expect(JSON.stringify(p)).not.toContain('Acme Ltd');
  });
});

describe('MCP', () => {
  it('validates addresses', () => {
    expect(validMcpAddress('https://mcp.acme.test/mcp', false)).toBe('https://mcp.acme.test/mcp');
    expect(validMcpAddress('http://mcp.acme.test/mcp', true)).toBeNull();
    expect(validMcpAddress('http://localhost:9000/mcp', true)).toBe('http://localhost:9000/mcp');
    expect(validMcpAddress('http://localhost:9000/mcp', false)).toBeNull();
    expect(validMcpAddress('https://u:p@mcp.acme.test/', false)).toBeNull();
    expect(validMcpAddress('ftp://x', false)).toBeNull();
  });

  it('initializes, keeps the session id, lists tools across pages (JSON and SSE) and flags writers', async () => {
    const f = fakeFetch((_url, init) => {
      const body = JSON.parse(String(init.body));
      const h = init.headers as Record<string, string>;
      expect(h.authorization).toBe('Bearer tok');
      if (body.method === 'initialize') return json({ jsonrpc: '2.0', id: body.id, result: { serverInfo: { name: 'Ops' } } }, 200, { 'mcp-session-id': 'sess-1' });
      expect(h['mcp-session-id']).toBe('sess-1');
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (!body.params.cursor)
        return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'list_shipments', description: 'List' }], nextCursor: 'p2' } })}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      return json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'create_shipment' }] } });
    });
    const r = await listMcpTools(makeSend(f.fetch, free), { address: 'https://mcp.acme.test/', token: 'tok' });
    expect(r).toEqual({
      serverName: 'Ops',
      tools: [
        { name: 'list_shipments', description: 'List', writeLike: false },
        { name: 'create_shipment', description: '', writeLike: true },
      ],
    });
  });
});
