import { api } from '../api.js';
import { el, field, formatDate, messageBox } from '../dom.js';

const ROLE_LABEL = { company_admin: 'Admin', member: 'Member', support: 'Platform support' };

export async function render(root, ctx) {
  const msg = messageBox();
  const list = el('div', {});
  root.append(el('h1', {}, 'Users'), msg.node, inviteForm(), list);

  async function load() {
    const { users } = await api('GET', '/company/users');
    list.replaceChildren(
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Email', 'Role', 'Last sign-in', ''].map((h) => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, users.map(row))),
    );
  }

  function row(u) {
    const isSupport = u.role === 'support';
    const isSelf = ctx.me && u.email === ctx.me.email;
    const actions = el('td', { class: 'row-actions' });
    if (!isSupport && !isSelf) {
      actions.append(
        el('button', {
          type: 'button',
          onclick: async () => {
            if (!window.confirm(`Reset the authenticator app for ${u.email}? They will set it up again at their next sign-in.`)) return;
            try {
              await api('POST', `/company/users/${u.id}/reset-totp`, {});
              msg.show(`Authenticator reset for ${u.email}.`, 'notice');
            } catch {
              msg.show('Could not reset the authenticator.');
            }
          },
        }, 'Reset authenticator'),
        el('button', {
          type: 'button',
          class: 'danger',
          onclick: async () => {
            if (!window.confirm(`Remove ${u.email} from the company? They will be signed out.`)) return;
            try {
              await api('DELETE', `/company/users/${u.id}`);
              msg.show(`${u.email} was removed.`, 'notice');
              await load();
            } catch {
              msg.show('Could not remove the user.');
            }
          },
        }, 'Remove'),
      );
    }
    return el('tr', { class: isSupport ? 'support-row' : '' },
      el('td', {}, u.email, isSelf ? el('span', { class: 'muted' }, ' (you)') : null),
      el('td', {}, isSupport ? el('span', { class: 'chip acting' }, u.label || 'Platform support') : ROLE_LABEL[u.role] ?? u.role),
      el('td', {}, formatDate(u.lastLoginAt) || '—'),
      actions);
  }

  function inviteForm() {
    const email = el('input', { name: 'email', type: 'email', required: true });
    const role = el('select', { name: 'role', value: 'member' }, el('option', { value: 'member' }, 'Member'), el('option', { value: 'company_admin' }, 'Admin'));
    return el('form', {
      class: 'panel inline-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        try {
          await api('POST', '/company/users/invite', { email: email.value.trim(), role: role.value });
          msg.show(`Invitation sent to ${email.value.trim()}.`, 'notice');
          email.value = '';
        } catch (e) {
          msg.show(e.status === 409 ? 'That person already has an account in your company.' : 'Could not send the invitation.');
        }
      },
    }, el('h2', {}, 'Invite someone'), field('Email', email), field('Role', role), el('button', { type: 'submit', class: 'primary' }, 'Send invitation'));
  }

  await load();
}
