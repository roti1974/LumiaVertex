import { api } from '../api.js';
import { el, field, formatDate, messageBox } from '../dom.js';
import { PRIORITIES, STAGE_ORDER, STATUSES } from './cardMeta.js';
import { cardResearch } from './cardResearch.js';
import { skillDraftButton } from './skillDraft.js';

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
  ['investigationGuide', 'Card skill'],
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
  for (const [k] of TEXT_FIELDS) inputs[k] = el('textarea', {
    name: k, maxlength: k === 'investigationGuide' ? '4000' : '10000', rows: k === 'what' ? '3' : '2',
    ...(k === 'investigationGuide' ? { placeholder: 'What to investigate, how to measure it, and what evidence to ask for' } : {}),
  });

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
  const researchTab = el('button', { type: 'button', class: 'tab', onclick: () => showResearch() }, 'Play & Chat');
  const skillTab = el('button', { type: 'button', class: 'tab', onclick: () => showSkill() }, 'Skill');
  tabs.append(detailsTab, historyTab, researchTab, skillTab);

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
      for (const k of Object.keys(v)) if (v[k] !== (current[k] ?? '')) changed[k] = v[k];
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
  form.inputs.investigationGuide.parentElement.after(skillDraftButton(
    `/cards/${current.id}/research/skill-draft`, form.inputs.investigationGuide, form.msg,
    (text) => ({ current: text, scope: 'card' }),
  ));

  function setTab(selected) {
    for (const tab of [detailsTab, skillTab, historyTab, researchTab]) tab.className = tab === selected ? 'tab active' : 'tab';
  }
  const research = cardResearch(current.id, {
    visible: () => researchTab.classList.contains('active') && body.isConnected,
    onReview(run, message) {
      if (run.cardVersion !== current.version) {
        message.show('The card changed after this draft started. Run Play again for the current version.');
        return;
      }
      const lines = run.result.evidence.map((metric) =>
        `${metric.label}: ${metric.value} ${metric.unit} (${metric.eligible} of ${metric.total} historical worksheet records)`);
      const sources = run.result.evidence.map((metric) => `${metric.file} / ${metric.sheet} / ${metric.field}`);
      const values = form.values();
      const draft = { notes: run.result.text };
      if (lines.length) {
        draft.evidence = lines.join('\n');
        draft.sourceProof = [...new Set(sources)].join('\n');
      }
      const preview = el('section', { class: 'card-form' },
        el('h3', {}, 'Review draft changes'),
        ...Object.entries(draft).map(([key, value]) => el('div', {},
          el('strong', {}, FIELD_LABELS[key]), el('p', {}, `Current: ${values[key] || 'Empty'}`), el('p', {}, `Draft: ${value}`))),
        el('button', { type: 'button', class: 'primary', onclick: () => {
          form.setValues({ ...form.values(), ...draft });
          showDetails();
          form.msg.show('Draft loaded. Review or edit the fields, then save.', 'notice');
        } }, 'Use draft in editor'),
        el('button', { type: 'button', onclick: () => showResearch() }, 'Back'));
      body.replaceChildren(preview);
    },
  });
  function showResearch() {
    setTab(researchTab);
    body.replaceChildren(research.node);
    void research.refresh();
  }
  function showDetails() {
    setTab(detailsTab);
    body.replaceChildren(form.node);
  }
  async function showSkill() {
    setTab(skillTab);
    const instructions = el('pre', { class: 'card-skill-text' }, current.investigationGuide || 'Checking default instructions…');
    const base = el('section', { class: 'panel' }, el('h3', {}, 'Card instructions'),
      instructions,
      el('button', { type: 'button', onclick: () => {
        showDetails();
        form.inputs.investigationGuide.focus();
      } }, 'Open card instructions in Details'));
    const localized = el('section', { class: 'panel', role: 'status' },
      el('h3', {}, 'Approved company card skill'), el('p', {}, 'Checking assessment…'));
    body.replaceChildren(base, localized);
    try {
      const { assessment, readiness, cardInstructions } = await api('GET', `/cards/${current.id}/research`);
      instructions.textContent = cardInstructions || current.investigationGuide || 'Card instructions are unavailable.';
      const approved = readiness?.ready && assessment?.skill;
      localized.lastElementChild.replaceWith(approved
        ? el('pre', { class: 'card-skill-text' }, approved)
        : el('p', {}, 'A current approved company skill is unavailable. See Play & Chat for assessment status.'));
    } catch {
      if (!current.investigationGuide) instructions.textContent = 'Could not load default instructions. Reopen this tab to retry.';
      localized.lastElementChild.textContent = 'Could not load the company skill. Reopen this tab to retry.';
    }
  }
  async function showHistory() {
    setTab(historyTab);
    body.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    try {
      const { events } = await api('GET', `/cards/${current.id}/history`);
      if (historyTab.classList.contains('active')) body.replaceChildren(historyList(events));
    } catch {
      if (historyTab.classList.contains('active')) body.replaceChildren(el('p', { class: 'message error' }, 'Could not load the history.'));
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
