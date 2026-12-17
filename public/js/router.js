import { api, resetCsrf, setUnauthenticatedHandler } from './api.js';
import { clear, el } from './dom.js';
import { isCompanyAdmin, isConsoleUser, renderHeader, showConnectionHealth } from './layout.js';

/** Route table: pattern → page module and who may open it. */
export const ROUTES = [
  { path: '/login', module: './pages/login.js', access: 'public' },
  { path: '/code', module: './pages/code.js', access: 'public' },
  { path: '/totp', module: './pages/totp.js', access: 'public' },
  { path: '/totp-setup', module: './pages/totpSetup.js', access: 'public' },
  { path: '/reset', module: './pages/reset.js', access: 'public' },
  { path: '/invite/:token', module: './pages/invite.js', access: 'public' },
  { path: '/board', module: './pages/board.js', access: 'company' },
  { path: '/table', module: './pages/table.js', access: 'company' },
  { path: '/summary', module: './pages/summary.js', access: 'company' },
  { path: '/flow', module: './pages/flow.js', access: 'company' },
  { path: '/users', module: './pages/companyUsers.js', access: 'company_admin' },
  { path: '/history', module: './pages/loginHistory.js', access: 'company_admin' },
  { path: '/connections', module: './pages/connections.js', access: 'company' },
  { path: '/console/companies', module: './pages/console/companies.js', access: 'console' },
  { path: '/console/companies/:id', module: './pages/console/companyDetail.js', access: 'console' },
  { path: '/console/base-company', module: './pages/console/baseCompany.js', access: 'console' },
  { path: '/console/ai', module: './pages/console/aiSettings.js', access: 'console' },
  { path: '/console/skills', module: './pages/console/skills.js', access: 'console' },
  { path: '/console/limits', module: './pages/console/defaultLimits.js', access: 'console' },
  { path: '/console/default-cards', module: './pages/console/defaultCards.js', access: 'console' },
  { path: '/console/industries', module: './pages/console/industries.js', access: 'console' },
  { path: '/console/approvals', module: './pages/console/approvals.js', access: 'console' },
  { path: '/console/dictionary-templates', module: './pages/console/dictionaries.js', access: 'console' },
  { path: '/console/companies/:id/connection-dictionaries', module: './pages/console/dictionaries.js', access: 'console' },
];

/** Splits a hash like "#/invite/abc?x=1" into a route, its params and its query. */
export function resolve(hash) {
  const raw = (hash || '').replace(/^#/, '') || '/';
  const [pathPart, queryPart = ''] = raw.split('?');
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  const segs = pathPart.split('/').filter(Boolean);
  for (const r of ROUTES) {
    const pat = r.path.split('/').filter(Boolean);
    if (pat.length !== segs.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      if (pat[i].startsWith(':')) params[pat[i].slice(1)] = decodeURIComponent(segs[i]);
      else if (pat[i] !== segs[i]) ok = false;
    }
    if (ok) return { route: r, params, query, path: pathPart };
  }
  return null;
}

export function homeFor(me) {
  if (!me) return '#/login';
  if (isConsoleUser(me)) return '#/console/companies';
  return '#/board';
}

export function allowed(route, me) {
  switch (route.access) {
    case 'public':
      return true;
    case 'company':
      return !!me && !!me.companyId;
    case 'company_admin':
      return !!me && !!me.companyId && isCompanyAdmin(me);
    case 'console':
      return isConsoleUser(me);
    default:
      return false;
  }
}

// Pages that only make sense before signing in; a signed-in user is sent home instead.
const SIGNED_OUT_ONLY = new Set(['/login', '/code', '/totp', '/reset', '/invite/:token']);

let me = null;
let renderSeq = 0;

export function currentMe() {
  return me;
}

export async function refreshMe() {
  try {
    me = await api('GET', '/me');
  } catch {
    me = null;
  }
  return me;
}

export function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

async function signOut() {
  let response = null;
  try {
    response = await api('POST', '/auth/logout', {});
  } catch {
    // already signed out
  }
  if (response?.returnedToSuperAdmin) {
    resetCsrf();
    await refreshMe();
    return navigate(homeFor(me));
  }
  me = null;
  resetCsrf();
  navigate('#/login');
}

export async function render() {
  const seq = ++renderSeq;
  const root = document.getElementById('app');
  const header = document.getElementById('app-header');
  const hit = resolve(location.hash);
  if (!hit) return navigate(homeFor(me));
  if (!allowed(hit.route, me)) return navigate(me ? homeFor(me) : '#/login');
  if (me && SIGNED_OUT_ONLY.has(hit.route.path)) return navigate(homeFor(me));

  // A card drawer belongs to the page it was opened from.
  for (const o of document.querySelectorAll('.drawer-overlay')) o.remove();
  renderHeader(header, me, { onSignOut: signOut, current: `#${hit.path}` });
  if (me && me.companyId && !isConsoleUser(me)) {
    // Connection status stays visible in the header on every page.
    api('GET', '/connections')
      .then((r) => seq === renderSeq && showConnectionHealth(header, r.connections))
      .catch(() => undefined);
  }
  const page = await import(hit.route.module);
  if (seq !== renderSeq) return; // a newer navigation started meanwhile
  clear(root);
  try {
    await page.render(root, { params: hit.params, query: hit.query, navigate, me, refreshMe, home: () => homeFor(me) });
  } catch (e) {
    if (seq !== renderSeq) return;
    clear(root).appendChild(el('p', { class: 'message error' }, 'Something went wrong loading this page. Try reloading.'));
    console.error(e);
  }
}

export async function start() {
  // Invitation emails link to /invite/<token>: move the token into the hash route and off the path.
  const m = /^\/invite\/([^/]+)$/.exec(location.pathname);
  if (m) history.replaceState(null, '', `/#/invite/${m[1]}`);

  setUnauthenticatedHandler(() => {
    if (!me) return;
    me = null;
    navigate('#/login?expired=1');
  });
  window.addEventListener('hashchange', render);
  await refreshMe();
  await render();
}

if (typeof window !== 'undefined' && document.getElementById('app') && !window.__VL_NO_AUTOSTART__) start();
