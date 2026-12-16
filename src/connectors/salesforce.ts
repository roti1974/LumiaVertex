import { checkStatus, ConnectorError, getJson, parseJson, type HttpRequest, type Send } from './http.js';
import { fillRates, type ProfileObject, type SystemProfile, type TestResult } from './types.js';

export const SF_API_VERSION = 'v62.0';
const OBJECTS = ['Account', 'Contact', 'Lead', 'Opportunity', 'Case'] as const;
const SAMPLE = 100;
const FREE_TEXT_TYPES = new Set(['textarea']);
// Compound and binary fields cannot be selected as plain columns.
const SKIP_TYPES = new Set(['address', 'location', 'base64', 'complexvalue']);

export interface SalesforceApp {
  clientId: string;
  clientSecret: string;
  loginUrl: string;
  mcpUrl?: string;
}
export interface SalesforceCreds {
  accessToken: string;
  refreshToken: string;
  instanceUrl: string;
  mcpUrl?: string;
}

export function validSalesforceMcpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.origin !== 'https://api.salesforce.com' || url.username || url.password || url.search || url.hash) return null;
    return /^\/platform\/mcp\/v1\/(?:[a-z0-9-]+\/)*platform\/sobject-(?:reads|all)$/i.test(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}

/** Tokens are only ever sent to a Salesforce host over https. */
export function validInstanceUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!/(^|\.)(salesforce\.com|force\.com)$/i.test(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function authorizeUrl(app: SalesforceApp, p: { state: string; challenge: string; redirectUri: string }): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: app.clientId,
    redirect_uri: p.redirectUri,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    scope: app.mcpUrl ? 'mcp_api refresh_token' : 'api refresh_token',
    prompt: 'login consent',
  });
  return `${app.loginUrl}/services/oauth2/authorize?${q}`;
}

type TokenAnswer = { access_token?: string; refresh_token?: string; instance_url?: string };

async function tokenCall(send: Send, app: SalesforceApp, form: Record<string, string>): Promise<TokenAnswer> {
  const res = await send({
    url: `${app.loginUrl}/services/oauth2/token`,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...form, client_id: app.clientId, ...(app.clientSecret ? { client_secret: app.clientSecret } : {}) }).toString(),
  });
  if (res.status === 400) throw new ConnectorError('auth', 'Salesforce did not accept the sign-in. Try connecting again.');
  checkStatus(res);
  return parseJson<TokenAnswer>(res);
}

export async function exchangeCode(
  send: Send,
  app: SalesforceApp,
  p: { code: string; verifier: string; redirectUri: string },
): Promise<SalesforceCreds> {
  const t = await tokenCall(send, app, {
    grant_type: 'authorization_code',
    code: p.code,
    code_verifier: p.verifier,
    redirect_uri: p.redirectUri,
  });
  const mcpUrl = app.mcpUrl && validSalesforceMcpUrl(app.mcpUrl);
  if (app.mcpUrl && !mcpUrl) throw new ConnectorError('not_configured');
  const instanceUrl = validInstanceUrl(t.instance_url) ?? (mcpUrl ? new URL(mcpUrl).origin : null);
  if (!t.access_token || !t.refresh_token || !instanceUrl) throw new ConnectorError('bad_response');
  return { accessToken: t.access_token, refreshToken: t.refresh_token, instanceUrl, ...(mcpUrl ? { mcpUrl } : {}) };
}

export async function refreshSalesforceMcp(send: Send, app: SalesforceApp, creds: SalesforceCreds): Promise<SalesforceCreds> {
  const t = await tokenCall(send, app, { grant_type: 'refresh_token', refresh_token: creds.refreshToken });
  if (typeof t.access_token !== 'string' || !t.access_token) throw new ConnectorError('auth');
  return { ...creds, accessToken: t.access_token, refreshToken: t.refresh_token || creds.refreshToken };
}

/**
 * Calls the org's API; on 401 refreshes the access token once and retries. `onRefresh` saves new tokens.
 */
export async function sfCall<T>(
  send: Send,
  app: SalesforceApp,
  creds: SalesforceCreds,
  path: string,
  onRefresh: (c: SalesforceCreds) => Promise<void>,
): Promise<T> {
  const req = (): HttpRequest => ({
    url: `${creds.instanceUrl}/services/data/${SF_API_VERSION}${path}`,
    headers: { authorization: `Bearer ${creds.accessToken}`, accept: 'application/json' },
  });
  let res = await send(req());
  if (res.status === 401) {
    const t = await tokenCall(send, app, { grant_type: 'refresh_token', refresh_token: creds.refreshToken });
    if (!t.access_token) throw new ConnectorError('auth');
    const instanceUrl = t.instance_url === undefined ? creds.instanceUrl : validInstanceUrl(t.instance_url);
    if (!instanceUrl) throw new ConnectorError('bad_response');
    creds.accessToken = t.access_token;
    creds.instanceUrl = instanceUrl;
    if (t.refresh_token) creds.refreshToken = t.refresh_token;
    await onRefresh(creds);
    res = await send(req());
  }
  checkStatus(res);
  return parseJson<T>(res);
}

const soql = (q: string) => `/query?q=${encodeURIComponent(q)}`;

export async function testSalesforce(
  send: Send,
  app: SalesforceApp,
  creds: SalesforceCreds,
  onRefresh: (c: SalesforceCreds) => Promise<void>,
): Promise<TestResult> {
  const r = await sfCall<{ records?: Array<{ Name?: string }> }>(send, app, creds, soql('SELECT Name FROM Organization LIMIT 1'), onRefresh);
  const name = r.records?.[0]?.Name;
  return { accountLabel: name ? `Salesforce org ${name}` : 'Salesforce org' };
}

type Describe = {
  label?: string;
  queryable?: boolean;
  fields?: Array<{ name: string; label?: string; type?: string; referenceTo?: string[]; picklistValues?: Array<{ label?: string; value?: string; active?: boolean }> }>;
};

export async function profileSalesforce(
  send: Send,
  app: SalesforceApp,
  creds: SalesforceCreds,
  onRefresh: (c: SalesforceCreds) => Promise<void>,
  sampling?: import('./types.js').ProfileSample,
): Promise<SystemProfile> {
  const objects: ProfileObject[] = [];
  const names: string[] = [...OBJECTS];
  if (sampling) {
    try {
      const index = await sfCall<{ sobjects?: Array<{ name?: string; queryable?: boolean }> }>(send, app, creds, '/sobjects', onRefresh);
      names.push(...(index.sobjects ?? []).filter((item) => item.queryable === true && /^[A-Za-z][A-Za-z0-9_]*__c$/.test(item.name ?? ''))
        .slice(0, 12).map((item) => item.name!));
    } catch (error) {
      if (!(error instanceof ConnectorError && ['forbidden', 'not_found'].includes(error.code))) throw error;
    }
  }
  for (const obj of names) {
    if (sampling?.includeObject && !sampling.includeObject(obj)) continue;
    let d: Describe;
    try {
      d = await sfCall<Describe>(send, app, creds, `/sobjects/${obj}/describe`, onRefresh);
    } catch (e) {
      if (e instanceof ConnectorError && (e.code === 'not_found' || e.code === 'forbidden')) continue;
      throw e;
    }
    if (d.queryable === false) continue;
    const fields = (d.fields ?? []).filter((f) => f && typeof f.name === 'string');
    const selectable = fields.filter((f) => /^[a-zA-Z][a-zA-Z0-9_]*$/.test(f.name) && !SKIP_TYPES.has(f.type ?? '') && (
      !sampling || sampling.canRead(obj, { name: f.name, type: f.type ?? 'unknown', freeText: FREE_TEXT_TYPES.has(f.type ?? '') })
    )).map((f) => f.name);
    const count = await sfCall<{ totalSize?: number }>(send, app, creds, soql(`SELECT COUNT() FROM ${obj}`), onRefresh);
    const sample = selectable.length ? await sfCall<{ records?: Array<Record<string, unknown>> }>(
      send,
      app,
      creds,
      soql(`SELECT ${selectable.join(', ')} FROM ${obj} ORDER BY LastModifiedDate DESC LIMIT ${sampling?.size ?? SAMPLE}`),
      onRefresh,
    ) : {};
    const records = sample.records ?? [];
    if (selectable.length) sampling?.capture(obj, selectable, records);
    const fill = fillRates(records, selectable);
    objects.push({
      name: obj,
      label: d.label ?? obj,
      count: typeof count.totalSize === 'number' ? count.totalSize : null,
      sampled: records.length,
      fields: fields.map((f) => {
        const values = (f.picklistValues ?? []).filter((v) => v.active !== false).map((v) => String(v.label ?? v.value ?? '')).filter(Boolean);
        return {
          name: f.name,
          label: f.label ?? f.name,
          type: f.type ?? 'unknown',
          fill: fill.get(f.name) ?? null,
          ...(values.length ? { values: values.slice(0, 50) } : {}),
          ...(f.referenceTo?.length ? { references: f.referenceTo } : {}),
          freeText: FREE_TEXT_TYPES.has(f.type ?? ''),
        };
      }),
    });
  }
  return { objects };
}
