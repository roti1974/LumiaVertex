import { clear, el } from './dom.js';

export const COMING_NEXT = ['Play', 'Chat', 'Auto-discovery', 'Connections'];

export const isConsoleUser = (me) => !!me && me.role === 'super_admin' && !me.acting;
export const isCompanyAdmin = (me) => !!me && me.role === 'company_admin';

/** Fills the page header for the signed-in user (or just the product name when signed out). */
export function renderHeader(header, me, { onSignOut, current } = {}) {
  clear(header);
  const link = (href, text) => el('a', { href, class: current && href.startsWith(current) ? 'nav-link active' : 'nav-link' }, text);

  const top = el('div', { class: 'header-bar' }, el('a', { href: '#/', class: 'brand' }, 'VertexLumia'));
  header.appendChild(top);
  if (!me) return header;

  const nav = el('nav', { class: 'main-nav', 'aria-label': 'Main' });
  if (isConsoleUser(me)) {
    nav.append(
      link('#/console/companies', 'Companies'),
      link('#/console/default-cards', 'Default cards'),
      link('#/console/limits', 'Default limits'),
      link('#/console/ai', 'AI settings'),
    );
  } else if (me.companyId) {
    nav.append(link('#/board', 'Board'));
    if (isCompanyAdmin(me)) nav.append(link('#/users', 'Users'), link('#/history', 'Login history'));
    for (const name of COMING_NEXT) {
      nav.append(
        el('span', { class: 'nav-link disabled', 'aria-disabled': 'true', title: 'Coming next · Powered by Claude' }, name),
      );
    }
  }
  top.appendChild(nav);

  const right = el('div', { class: 'header-user' });
  if (!me.totpEnabled && !me.acting) right.append(el('a', { href: '#/totp-setup', class: 'nav-link' }, 'Set up authenticator'));
  right.append(
    el('span', { class: 'who' }, me.companyName ? `${me.email} · ${me.companyName}` : me.email),
    el('button', { type: 'button', class: 'link-button', onclick: () => onSignOut && onSignOut() }, 'Sign out'),
  );
  top.appendChild(right);

  if (me.acting) {
    header.appendChild(
      el(
        'div',
        { class: 'acting-banner', role: 'alert' },
        el('strong', {}, `Acting on behalf of ${me.companyName ?? 'a company'}`),
        el('span', {}, ` · signed in as platform support by ${me.acting.superAdminEmail}. Everything you do is logged.`),
        el('button', { type: 'button', class: 'banner-button', onclick: () => onSignOut && onSignOut() }, 'Sign out'),
      ),
    );
  }
  return header;
}
