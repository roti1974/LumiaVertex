import { api } from '../../api.js';
import { el, field, formatDate, messageBox } from '../../dom.js';

export async function render(root, ctx) {
  const msg = messageBox();
  const list = el('div', {});
  const defaultSet = el('select', { name: 'defaultCardSetId' });
  const defaultSetField = field('Default card set', defaultSet);
  defaultSetField.hidden = true;
  root.append(el('h1', {}, 'Companies'), msg.node, newCompanyForm(), list);

  async function load() {
    const [{ companies, defaultCardSets = [] }, total] = await Promise.all([api('GET', '/console/companies'), api('GET', '/console/usage/total')]);
    const chosen = defaultSet.value;
    defaultSet.replaceChildren(...defaultCardSets.map((set) => el('option', { value: set.industry ? set.id : '' },
      set.industry ? `${set.industry} · ${set.subIndustry}` : 'General')));
    if (defaultCardSets.some((set) => set.id === chosen)) defaultSet.value = chosen;
    defaultSetField.hidden = defaultCardSets.length <= 1;
    list.replaceChildren(
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Company', 'Status', 'Users', 'Last sign-in', 'Tokens today', 'This week', 'This month'].map((h) => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, companies.map((c) =>
          el('tr', {},
            el('td', {}, el('a', { href: `#/console/companies/${c.id}` }, c.name)),
            el('td', {}, el('span', { class: `chip company-${c.status}` }, c.status === 'suspended' ? 'Suspended' : 'Active')),
            el('td', {}, String(c.userCount)),
            el('td', {}, formatDate(c.lastLoginAt) || '—'),
            el('td', {}, Number(c.tokensToday).toLocaleString()),
            el('td', {}, Number(c.tokensWeek).toLocaleString()),
            el('td', {}, Number(c.tokensMonth).toLocaleString())))),
        el('tfoot', {}, el('tr', { class: 'totals' },
          el('th', { scope: 'row', colspan: '4' }, 'All companies'),
          el('td', {}, Number(total.tokensToday).toLocaleString()),
          el('td', {}, Number(total.tokensWeek).toLocaleString()),
          el('td', {}, Number(total.tokensMonth).toLocaleString())))),
    );
  }

  function newCompanyForm() {
    const name = el('input', { name: 'name', maxlength: '200', required: true });
    const adminEmail = el('input', { name: 'adminEmail', type: 'email', required: true });
    return el('form', {
      class: 'panel inline-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        try {
          const r = await api('POST', '/console/companies', {
            name: name.value.trim(),
            adminEmail: adminEmail.value.trim(),
            ...(defaultSet.value ? { defaultCardSetId: defaultSet.value } : {}),
          });
          msg.show(`Company created. An invitation was sent to ${adminEmail.value.trim()}.`, 'notice');
          name.value = '';
          adminEmail.value = '';
          await load();
          return r;
        } catch (e) {
          if (e.error === 'base_company_reserved') msg.show('Use Base Company in the super-admin navigation to import its reference library.');
          else msg.show(e.status === 409 ? 'That email already has an account.' : 'Could not create the company.');
        }
      },
    }, el('h2', {}, 'New company'), field('Company name', name), field('First admin email', adminEmail), defaultSetField,
    el('button', { type: 'submit', class: 'primary' }, 'Create company'));
  }

  await load();
}
