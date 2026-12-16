import { api } from '../api.js';
import { el, field, formatDate, messageBox } from '../dom.js';
import { PRIORITIES, STAGE_ORDER, STATUSES } from './cardMeta.js';

export const CONFLICT_MESSAGE = 'Someone else changed this card. Reload to see their version.';

const TEXT_FIELDS = [
  ['what', 'What it is'],
  ['examples', 'Examples'],
  ['evidence', 'Evidence'],
  ['sourceProof', 'Source or proof'],
  ['kpis', 'KPIs'],
  ['impactInputs', 'Impact inputs'],
  ['impactResult', 'Impact result'],
  ['notes', 'Notes'],
];
export const FORM_FIELDS = ['title', 'lane', 'stage', 'status', 'priority', ...TEXT_FIELDS.map(([k]) => k)];
const FIELD_LABELS = Object.fromEntries([
  ['title', 'Title'],
  ['lane', 'Lane'],
  ['stage', 'Stage'],
  ['status', 'Status'],
  ['priority', 'Priority'],
  ['position', 'Position'],
  ...TEXT_FIELDS,
]);

const select = (name, options, value) =>
  el('select', { name, value }, options.map(([k, label]) => el('option', { value: k }, label)));

/**
 * The card field form, shared by the card drawer and the default cards editor.
 * onSave(values, msg) is called with every field when the form is valid.
 */
export function cardForm(initial, { onSave, saveLabel = 'Save', extra = [] } = {}) {
  const msg = messageBox();
  const inputs = {
    title: el('input', { name: 'title', maxlength: '200', required: true }),
    lane: el('input', { name: 'lane', maxlength: '80', required: true }),
    stage: el('input', { name: 'stage', maxlength: '80', list: 'stage-options' }),
    status: select('status', STATUSES),
    priority: select('priority', PRIORITIES),
  };
  for (const [k] of TEXT_FIELDS) inputs[k] = el('textarea', { name: k, maxlength: '10000', rows: k === 'what' ? '3' : '2' });

  const setValues = (f) => {
    for (const k of FORM_FIELDS) inputs[k].value = f[k] ?? (k === 'status' ? 'idea' : k === 'priority' ? 'medium' : '');
  };
  const values = () => Object.fromEntries(FORM_FIELDS.map((k) => [k, inputs[k].value]));
  setValues(initial);

  const save = el('button', { type: 'submit', class: 'primary' }, saveLabel);
  const node = el(
    'form',
    {
      class: 'card-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        const v = values();
        if (!v.title.trim()) return msg.show('A card needs a title.');
        if (!v.lane.trim()) return msg.show('A card needs a lane.');
        save.disabled = true;
        try {
          await onSave(v, msg);
        } finally {
          save.disabled = false;
        }
      },
    },
    msg.node,
    field('Title', inputs.title),
    el('div', { class: 'row' }, field('Lane', inputs.lane), field('Stage', inputs.stage)),
    el('div', { class: 'row' }, field('Status', inputs.status), field('Priority', inputs.priority)),
    TEXT_FIELDS.map(([k, label]) => field(label, inputs[k])),
    el('datalist', { id: 'stage-options' }, STAGE_ORDER.map((s) => el('option', { value: s }))),
    el('div', { class: 'actions' }, save, ...extra),
  );
  return { node, values, setValues, msg, inputs };
}

function historyList(events) {
  if (!events.length) return el('p', { class: 'muted' }, 'No changes recorded yet.');
  return el(
    'ol',
    { class: 'history' },
    [...events].reverse().map((e) => {
      const keys = Object.keys(e.changes || {});
      const created = keys.every((k) => e.changes[k].from === null);
      return el(
        'li',
        {},
        el('div', { class: 'history-head' },
          el('strong', {}, e.userEmail ?? (e.changes.imported ? 'Import' : 'System')),
          e.actingSuperAdmin ? el('span', { class: 'chip acting' }, 'by super admin on behalf') : null,
          el('span', { class: 'muted' }, ` ${formatDate(e.at)}`),
        ),
        created
          ? el('div', {}, 'Created the card')
          : e.changes.deleted
            ? el('div', {}, 'Deleted the card')
            : el('ul', {}, keys.map((k) =>
                el('li', {}, `${FIELD_LABELS[k] ?? k}: `, el('span', { class: 'from' }, String(e.changes[k].from ?? '')), ' → ',
                  el('span', { class: 'to' }, String(e.changes[k].to ?? ''))))),
      );
    }),
  );
}

/** Opens the side drawer for one card. onChange() is called after a save or delete. */
export function openCardDrawer(card, { me, onChange } = {}) {
  document.querySelector('.drawer-overlay')?.remove();
  let current = card;
  const close = () => overlay.remove();
  const body = el('div', { class: 'drawer-body' });
  const tabs = el('div', { class: 'tabs' });
  const detailsTab = el('button', { type: 'button', class: 'tab active', onclick: () => showDetails() }, 'Details');
  const historyTab = el('button', { type: 'button', class: 'tab', onclick: () => showHistory() }, 'History');
  tabs.append(detailsTab, historyTab);

  const canDelete = me && me.role === 'company_admin';
  const del = canDelete
    ? el('button', {
        type: 'button',
        class: 'danger',
        onclick: async () => {
          if (!window.confirm(`Delete "${current.title}"? This cannot be undone.`)) return;
          try {
            await api('DELETE', `/cards/${current.id}`);
            close();
            onChange && (await onChange());
          } catch {
            form.msg.show('Could not delete the card. Try again.');
          }
        },
      }, 'Delete')
    : null;

  const form = cardForm(current, {
    extra: [del].filter(Boolean),
    onSave: async (v, msg) => {
      const changed = {};
      for (const k of Object.keys(v)) if (v[k] !== current[k]) changed[k] = v[k];
      if (!Object.keys(changed).length) return msg.show('No changes to save.', 'notice');
      try {
        const r = await api('PATCH', `/cards/${current.id}`, { version: current.version, ...changed });
        current = r.card;
        msg.show('Saved.', 'notice');
        onChange && (await onChange());
      } catch (e) {
        if (e.status === 409) {
          const theirs = e.body && e.body.card;
          msg.show(CONFLICT_MESSAGE);
          msg.node.appendChild(
            el('button', {
              type: 'button',
              class: 'banner-button',
              onclick: () => {
                if (theirs) {
                  current = theirs;
                  form.setValues(theirs);
                }
                msg.hide();
              },
            }, 'Reload'),
          );
        } else if (e.status === 404) msg.show('This card no longer exists.');
        else if (e.status === 400) msg.show('Some fields are not valid. Check the lengths and try again.');
        else msg.show('Could not save. Try again.');
      }
    },
  });

  function showDetails() {
    detailsTab.className = 'tab active';
    historyTab.className = 'tab';
    body.replaceChildren(form.node);
  }
  async function showHistory() {
    detailsTab.className = 'tab';
    historyTab.className = 'tab active';
    body.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    try {
      const { events } = await api('GET', `/cards/${current.id}/history`);
      body.replaceChildren(historyList(events));
    } catch {
      body.replaceChildren(el('p', { class: 'message error' }, 'Could not load the history.'));
    }
  }

  const drawer = el(
    'aside',
    { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Card' },
    el('div', { class: 'drawer-head' }, el('h2', {}, card.title), el('button', { type: 'button', class: 'link-button', onclick: close }, 'Close')),
    tabs,
    body,
  );
  const overlay = el('div', { class: 'drawer-overlay', onclick: (ev) => ev.target === overlay && close() }, drawer);
  overlay.addEventListener('keydown', (ev) => ev.key === 'Escape' && close());
  showDetails();
  document.body.appendChild(overlay);
  return { overlay, form, close, get card() { return current; } };
}
