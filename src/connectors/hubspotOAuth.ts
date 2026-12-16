import { ConnectorError, getJson, type Send } from './http.js';

export const HUBSPOT_MCP_URL = 'https://mcp.hubspot.com/';
export type HubSpotMcpApp = { clientId: string; clientSecret: string };
export type HubSpotMcpCreds = { accessToken: string; refreshToken: string; instanceUrl: typeof HUBSPOT_MCP_URL };

export function hubspotAuthorizeUrl(app: HubSpotMcpApp, { redirectUri, state, challenge }: { redirectUri: string; state: string; challenge: string }) {
  const q = new URLSearchParams({ response_type: 'code', client_id: app.clientId, redirect_uri: redirectUri, state,
    code_challenge: challenge, code_challenge_method: 'S256' });
  return `https://app.hubspot.com/oauth/authorize?${q}`;
}

async function tokens(send: Send, app: HubSpotMcpApp, fields: Record<string, string>, previousRefresh?: string): Promise<HubSpotMcpCreds> {
  const t = await getJson<{ access_token?: unknown; refresh_token?: unknown }>(send, {
    url: 'https://api.hubspot.com/oauth/v3/token', method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...fields, client_id: app.clientId, client_secret: app.clientSecret }).toString(),
  });
  const refreshToken = typeof t.refresh_token === 'string' && t.refresh_token ? t.refresh_token : previousRefresh;
  if (typeof t.access_token !== 'string' || !t.access_token || !refreshToken) throw new ConnectorError('bad_response');
  return { accessToken: t.access_token, refreshToken, instanceUrl: HUBSPOT_MCP_URL };
}

export function exchangeHubspotCode(send: Send, app: HubSpotMcpApp, p: { code: string; verifier: string; redirectUri: string }) {
  return tokens(send, app, { grant_type: 'authorization_code', code: p.code, code_verifier: p.verifier, redirect_uri: p.redirectUri });
}

export function refreshHubspotMcp(send: Send, app: HubSpotMcpApp, creds: HubSpotMcpCreds) {
  return tokens(send, app, { grant_type: 'refresh_token', refresh_token: creds.refreshToken }, creds.refreshToken);
}
