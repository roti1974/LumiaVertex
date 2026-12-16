/** Outgoing HTTP for connectors: timeout, no redirects, capped body, request budget before every call. */

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
}
export interface HttpResponse {
  status: number;
  headers: Headers;
  text: string;
}
export type Send = (req: HttpRequest) => Promise<HttpResponse>;

export type ConnectorErrorCode =
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'unreachable'
  | 'timeout'
  | 'bad_response'
  | 'over_budget'
  | 'not_configured';

/** Messages are fixed text: never the remote answer, a URL with a token, or a secret. */
const MESSAGES: Record<ConnectorErrorCode, string> = {
  auth: 'The system did not accept the credentials.',
  forbidden: 'The credentials are missing a permission (scope) this needs.',
  not_found: 'The system answered "not found".',
  rate_limited: 'The system is limiting requests right now. Try again later.',
  unreachable: 'Could not reach the system.',
  timeout: 'The system did not answer in time.',
  bad_response: 'The system gave an answer that could not be read.',
  over_budget: 'The request budget for this connection is used up for now.',
  not_configured: 'This connection is not set up yet.',
};

export class ConnectorError extends Error {
  constructor(
    readonly code: ConnectorErrorCode,
    message: string = MESSAGES[code],
  ) {
    super(message);
  }
}

export const TIMEOUT_MS = 15_000;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new ConnectorError('bad_response', 'The system sent more data than allowed.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Builds a sender. `beforeEach` runs before every network call (the request budget); it may throw. */
export function makeSend(fetchFn: FetchLike, beforeEach: () => Promise<void>, timeoutMs = TIMEOUT_MS): Send {
  return async (req) => {
    await beforeEach();
    let res: Response;
    try {
      res = await fetchFn(req.url, {
        method: req.method ?? 'GET',
        headers: req.headers,
        body: req.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = (e as { name?: string }).name;
      throw new ConnectorError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable');
    }
    if (res.status >= 300 && res.status < 400) {
      throw new ConnectorError('unreachable', 'The system answered with a redirect, which is not followed.');
    }
    return { status: res.status, headers: res.headers, text: await readCapped(res, MAX_BODY_BYTES) };
  };
}

/** Turns a non-2xx status into a ConnectorError. */
export function checkStatus(res: HttpResponse): void {
  if (res.status >= 200 && res.status < 300) return;
  if (res.status === 401) throw new ConnectorError('auth');
  if (res.status === 403) throw new ConnectorError('forbidden');
  if (res.status === 404) throw new ConnectorError('not_found');
  if (res.status === 429) throw new ConnectorError('rate_limited');
  throw new ConnectorError('bad_response', `The system answered with status ${res.status}.`);
}

export function parseJson<T = unknown>(res: HttpResponse): T {
  try {
    return JSON.parse(res.text) as T;
  } catch {
    throw new ConnectorError('bad_response');
  }
}

export async function getJson<T = unknown>(send: Send, req: HttpRequest): Promise<T> {
  const res = await send(req);
  checkStatus(res);
  return parseJson<T>(res);
}
