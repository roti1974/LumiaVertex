// JSON API client. The CSRF token lives only in this module's memory and goes with every change.

let csrfToken = null;
let onUnauthenticated = () => {};

export class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || `HTTP ${status}`);
    this.status = status;
    this.error = body && body.error;
    this.body = body;
  }
}

/** The router installs this: called on a 401 from any route that needs a session. */
export function setUnauthenticatedHandler(fn) {
  onUnauthenticated = fn;
}

export function resetCsrf() {
  csrfToken = null;
}

// 401 on these is a normal answer (wrong code, not signed in yet), not an expired session.
const SESSIONLESS = [/^\/auth\//, /^\/invites\//, /^\/me$/];

export async function api(method, path, body) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (data && typeof data.csrfToken === 'string') csrfToken = data.csrfToken;
  if (res.status === 401 && !SESSIONLESS.some((re) => re.test(path))) {
    csrfToken = null;
    onUnauthenticated();
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** State held between the sign-in steps (never stored in the browser). */
export const signIn = { pendingId: null, step: null };
