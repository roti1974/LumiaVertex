import { api } from '../api.js';
import { el, field, messageBox } from '../dom.js';
import { skillDraftButton } from './skillDraft.js';

const errors = {
  ai_not_configured: 'Set the Anthropic API key in Console → AI settings to run Play or Chat.',
  no_reference: 'Choose the company industry in Connections to use its matching Base Company guide.',
  run_in_progress: 'A run is already in progress for this card.',
  usage_limit: 'This company has reached its AI usage limit.',
  research_failed: 'The run could not produce a verified response. Try again.',
  interrupted: 'This run was interrupted. Start it again.',
};

export function cardResearch(cardId, { onReview, visible }) {
  const path = `/cards/${cardId}/research`;
  const message = messageBox();
  const activity = el('div', { 'aria-live': 'polite' });
  const question = el('textarea', { maxlength: '1500', rows: '3' });
  const play = el('button', { type: 'button', class: 'primary', onclick: () => submit('play') }, 'Play');
  const send = el('button', { type: 'submit' }, 'Send');
  const scope = el('p', { class: 'muted' });
  const originals = el('div', {});
  const companyEditor = el('div', {});
  let skillVersion = 0;
  let generation = 0;
  let starting = false;
  let hasReference = false;
  let hasRunning = false;
  const updateButtons = () => {
    play.disabled = !hasReference || hasRunning || starting;
    send.disabled = !hasReference || hasRunning || starting || !question.value.trim();
  };
  question.addEventListener('input', updateButtons);
  const node = el('section', {}, scope, originals, companyEditor, message.node, play,
    el('form', {
      class: 'card-form',
      onsubmit: (event) => { event.preventDefault(); void submit('chat'); },
    }, field('Ask the card coach', question), el('div', { class: 'actions' }, send)),
    activity);

  function evidenceList(metrics) {
    return el('ul', {}, metrics.map((metric) => el('li', {},
      el('strong', {}, `${metric.label} · ${metric.value} ${metric.unit}`),
      el('div', {}, `${metric.eligible} of ${metric.total} worksheet records contributed`),
      metric.fromDate && metric.throughDate ? el('div', {}, `Opportunity dates ${metric.fromDate} to ${metric.throughDate}`) : null,
      el('small', {}, `${metric.file} · ${metric.sheet} · ${metric.field}`),
    )));
  }

  async function refresh() {
    const thisRefresh = ++generation;
    try {
      const { reference, runs } = await api('GET', path);
      if (thisRefresh !== generation || !visible()) return;
      hasReference = !!reference;
      scope.textContent = reference
        ? `${reference.industry} · ${reference.subIndustry} · ${reference.sample === false ? 'Industry guidance' : 'Historical sample data'}`
        : 'Set the company industry in Connections to use a matching Base Company guide.';
      const files = reference?.files ?? [];
      if (!originals.childElementCount && files.length) {
        originals.append(el('details', {}, el('summary', {}, 'Reference files'),
          el('ul', {}, files.map((name) =>
            el('li', {}, el('a', { href: `${path}/source/${encodeURIComponent(name)}` }, name))))));
      }
      if (reference?.companySkill && !companyEditor.childElementCount) {
        const skill = el('textarea', { rows: '6', maxlength: '4000', required: true, value: reference.companySkill.text });
        skillVersion = reference.companySkill.version;
        const feedback = messageBox();
        const save = el('button', { type: 'submit' }, 'Save company skill');
        companyEditor.append(el('details', {}, el('summary', {}, 'Company skill'),
          el('form', { class: 'card-form', onsubmit: async (event) => {
            event.preventDefault();
            if (!skill.value.trim()) return;
            save.disabled = true;
            try {
              const saved = await api('PUT', `${path}/company-skill`, { text: skill.value, version: skillVersion });
              skillVersion = saved.companySkill.version;
              feedback.show('Company skill saved.', 'notice');
            } catch {
              feedback.show('Could not save. Reopen the card if the skill was edited elsewhere.');
            } finally {
              save.disabled = false;
            }
          } }, field('Instructions for every card in this company', skill), feedback.node, save,
          skillDraftButton(path + '/skill-draft', skill, feedback, (current) => ({ current, scope: 'company' })))));
      }
      hasRunning = runs.some((run) => run.status === 'running');
      updateButtons();
      activity.replaceChildren(...runs.map((run) => {
        const label = run.kind === 'play' ? 'Play' : 'Chat';
        const section = el('section', { class: 'card-form' },
          el('strong', {}, label), run.question ? el('div', {}, run.question) : null);
        if (run.status === 'running') {
          section.append(el('p', {}, 'Research in progress…'));
          if (run.canCancel) section.append(el('button', { type: 'button', onclick: async () => {
            try { await api('DELETE', `${path}/${run.id}`); }
            catch { message.show('This run may have already finished.'); }
            await refresh();
          } }, 'Cancel'));
        } else if (run.status === 'failed') {
          section.append(el('p', {}, errors[run.error] ?? errors.research_failed));
        } else if (run.status === 'cancelled') {
          section.append(el('p', {}, 'Cancelled'));
        } else if (run.result) {
          section.append(el('p', {}, run.result.text));
          if (run.result.evidence.length) section.append(evidenceList(run.result.evidence),
            el('a', { href: `${path}/${run.id}/evidence.xlsx` }, 'Download evidence workbook'));
          if (run.kind === 'play') section.append(el('button', {
            type: 'button', onclick: () => onReview(run, message),
          }, 'Review draft'));
        }
        return section;
      }));
      if (hasRunning) setTimeout(() => {
        if (visible() && thisRefresh === generation) void refresh();
      }, 1250);
    } catch {
      if (visible()) message.show('Could not load the research history.');
    }
  }

  async function submit(kind) {
    const prompt = kind === 'chat' ? question.value.trim() : '';
    if (starting || (kind === 'chat' && !prompt)) return;
    starting = true;
    updateButtons();
    message.hide();
    try {
      await api('POST', path, { id: crypto.randomUUID(), kind, question: prompt });
      if (kind === 'chat' && question.value.trim() === prompt) question.value = '';
    } catch (error) {
      message.show(errors[error.error] ?? 'Could not start the run. Try again.');
    } finally {
      starting = false;
      await refresh();
    }
  }
  return { node, refresh };
}
