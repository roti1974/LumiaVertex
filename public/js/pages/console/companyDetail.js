import { api } from '../../api.js';
import { el, field, formatDate, messageBox } from '../../dom.js';
import { limitsForm, usageOf } from './common.js';

const ROLE_LABEL = { company_admin: 'Admin', member: 'Member', support: 'Platform support' };

export async function render(root, ctx) {
  const id = ctx.params.id;
  const msg = messageBox();
  const [{ companies, defaultCardSets = [] }, { users }, limits, { model }] = await Promise.all([
    api('GET', '/console/companies'),
    api('GET', `/console/companies/${id}/users`),
    api('GET', `/console/companies/${id}/limits`),
    api('GET', `/console/companies/${id}/model`),
  ]);
  const company = companies.find((c) => c.id === id);
  if (!company) {
    root.append(el('p', { class: 'message error' }, 'That company was not found.'), el('a', { href: '#/console/companies' }, 'All companies'));
    return;
  }
  const suspended = company.status === 'suspended';
  const startingSet = defaultCardSets.find((set) => set.id === company.defaultCardSetId);

  root.append(
    el('p', {}, el('a', { href: '#/console/companies' }, '← All companies')),
    el('h1', {}, company.name, ' ', el('span', { class: `chip company-${company.status}` }, suspended ? 'Suspended' : 'Active')),
    startingSet ? el('p', { class: 'muted' }, 'Starting card set · ',
      startingSet.industry ? `${startingSet.industry} / ${startingSet.subIndustry}` : 'General') : null,
    msg.node,
    el('section', { class: 'panel' },
      el('h2', {}, 'Usage'),
      el('p', {},
        `Today: ${usageOf(company.tokensToday, limits.tokensPerDay)} · `,
        `This week: ${usageOf(company.tokensWeek, limits.tokensPerWeek)} · `,
        `This month: ${usageOf(company.tokensMonth, limits.tokensPerMonth)} tokens`)),
    actions(),
    el('p', {}, el('a', { href: `#/console/companies/${id}/connection-dictionaries` }, 'Review connection dictionaries')),
    el('section', { class: 'panel' }, el('h2', {}, 'Limits'), limitsForm(limits, (l) => api('PUT', `/console/companies/${id}/limits`, l), msg)),
    modelForm(),
    el('section', { class: 'panel' }, el('h2', {}, 'Users'),
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Email', 'Role', 'Status', 'Authenticator', 'Last sign-in'].map((h) => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, users.map((u) =>
          el('tr', { class: u.role === 'support' ? 'support-row' : '' },
            el('td', {}, u.email),
            el('td', {}, ROLE_LABEL[u.role] ?? u.role),
            el('td', {}, u.status),
            el('td', {}, u.totpEnabled ? 'On' : 'Off'),
            el('td', {}, formatDate(u.lastLoginAt) || '—')))))),
  );

  function actions() {
    const totp = ctx.me?.totpVerified ? null : el('input', { name: 'totp', inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: '6', required: true, 'aria-label': 'Your authenticator code' });
    const loginAs = el('form', {
      class: 'inline-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        try {
          await api('POST', `/console/companies/${id}/login-as`, totp ? { totp: totp.value.trim() } : {});
          await ctx.refreshMe();
          ctx.navigate('#/board');
        } catch (e) {
          if (totp) totp.value = '';
          if (e.status === 409) msg.show('This company is suspended.');
          else if (e.status === 401) msg.show('That authenticator code did not work.');
          else msg.show('Could not start the session.');
        }
      },
    }, totp ? field('Your authenticator code', totp) : el('p', { class: 'hint' }, 'Authenticator verified for this super-admin session. You can switch companies without entering it again.'),
    el('button', { type: 'submit', class: 'primary', disabled: suspended }, 'Log in as this company'));

    const toggle = el('button', {
      type: 'button',
      class: suspended ? '' : 'danger',
      onclick: async () => {
        const verb = suspended ? 'Unsuspend' : 'Suspend';
        const note = suspended ? 'Its users will be able to sign in again.' : 'All of its users will be signed out and blocked.';
        if (!window.confirm(`${verb} ${company.name}? ${note}`)) return;
        try {
          await api('POST', `/console/companies/${id}/${suspended ? 'unsuspend' : 'suspend'}`, {});
          ctx.navigate(`#/console/companies/${id}`);
        } catch {
          msg.show(`Could not ${verb.toLowerCase()} the company.`);
        }
      },
    }, suspended ? 'Unsuspend company' : 'Suspend company');

    return el('section', { class: 'panel' }, el('h2', {}, 'Actions'),
      el('p', { class: 'hint' }, 'Logging in as the company starts a 60-minute session as its Platform support user. It is logged and shown in the company’s login history.'),
      loginAs, toggle);
  }

  function modelForm() {
    const input = el('input', { name: 'model', value: model ?? '', placeholder: 'Platform default', pattern: '[a-z0-9.-]+', maxlength: '100' });
    return el('section', { class: 'panel' }, el('h2', {}, 'AI model'),
      el('form', {
        class: 'inline-form',
        onsubmit: async (ev) => {
          ev.preventDefault();
          msg.hide();
          try {
            await api('PUT', `/console/companies/${id}/model`, { model: input.value.trim() || null });
            msg.show('Model saved.', 'notice');
          } catch {
            msg.show('Could not save the model. Use lowercase letters, digits, dots and dashes.');
          }
        },
      }, field('Model for this company', input, 'Leave blank to use the platform default.'), el('button', { type: 'submit' }, 'Save model')));
  }
}
