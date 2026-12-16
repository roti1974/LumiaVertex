import { api } from '../api.js';
import { el, formatDate } from '../dom.js';

const OUTCOME = {
  password_ok: 'Password accepted',
  password_fail: 'Wrong password',
  code_ok: 'Signed in',
  code_fail: 'Wrong code',
  locked: 'Locked',
  password_reset: 'Password reset',
  logout: 'Signed out',
  login_as_start: 'Platform support signed in',
  login_as_end: 'Platform support signed out',
};
export const outcomeLabel = (o) => OUTCOME[o] ?? o.replace(/_/g, ' ');
const isSupport = (e) => /^support\+/.test(e.email || '') || String(e.outcome).startsWith('login_as');

export async function render(root) {
  const { events } = await api('GET', '/company/login-history');
  root.append(
    el('h1', {}, 'Login history'),
    el('p', { class: 'muted' }, 'The latest 200 sign-in events for your company, newest first.'),
    el('table', { class: 'data-table' },
      el('thead', {}, el('tr', {}, ['Time', 'Email', 'Outcome', 'IP address'].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, events.map((e) =>
        el('tr', { class: isSupport(e) ? 'support-row' : '' },
          el('td', {}, formatDate(e.createdAt)),
          el('td', {}, e.email ?? '', isSupport(e) ? el('span', { class: 'chip acting' }, 'Platform support') : null),
          el('td', {}, outcomeLabel(String(e.outcome))),
          el('td', {}, e.ip ?? ''))))),
  );
}
