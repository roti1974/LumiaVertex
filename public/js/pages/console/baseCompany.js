import { api } from '../../api.js';
import { el, field, messageBox } from '../../dom.js';

const URL = '/console/base-company';

export async function render(root) {
  const status = messageBox();
  const content = el('div', {});
  const file = el('input', { type: 'file', accept: '.json,application/json', required: true });
  const upload = el('button', { type: 'submit', class: 'primary' }, 'Import reference package');

  const importForm = el('form', {
    class: 'panel inline-form',
    onsubmit: async (event) => {
      event.preventDefault();
      const selected = file.files?.[0];
      if (!selected) return;
      if (selected.size > 12 * 1024 * 1024) return status.show('The reference package is too large.');
      upload.disabled = true;
      try {
        const result = await api('POST', URL + '/import', JSON.parse(await selected.text()));
        status.show(`Base Company has ${result.cards} reference cards and ${result.files} source files.`, 'notice');
        file.value = '';
        await refresh();
      } catch (error) {
        status.show(error.body?.message || 'Could not import this reference package. Check that it was prepared for VertexLumia.');
      } finally {
        upload.disabled = false;
      }
    },
  }, field('Reference package', file), upload);

  function guideEditor(guide) {
    const industry = el('input', { value: guide?.industry, maxlength: '100', required: true, readonly: !!guide });
    const subIndustry = el('input', { value: guide?.subIndustry, maxlength: '100', required: true, readonly: !!guide });
    const instructions = el('textarea', { value: guide?.instructions, rows: '6', maxlength: '6000', required: true });
    const save = el('button', { type: 'submit', class: 'primary' }, 'Save industry guide');
    return el('form', {
      class: 'panel card-form',
      onsubmit: async (event) => {
        event.preventDefault();
        save.disabled = true;
        try {
          await api('PUT', URL + '/guide', { industry: industry.value, subIndustry: subIndustry.value, instructions: instructions.value });
          status.show('Industry guide saved.', 'notice');
          await refresh();
        } catch {
          status.show('Could not save the industry guide.');
        } finally {
          save.disabled = false;
        }
      },
    }, el('h3', {}, guide ? `${guide.industry} · ${guide.subIndustry}` : 'New industry guide'),
    el('div', { class: 'row' }, field('Industry', industry), field('Sub-industry', subIndustry)),
    field('Reusable investigation instructions', instructions), save);
  }

  async function refresh() {
    const { id, summary, guides } = await api('GET', URL);
    content.replaceChildren(
      summary ? el('section', { class: 'panel' },
        el('h2', {}, `${summary.industry} · ${summary.subIndustry}`),
        el('p', {}, `${summary.cards} reference cards · ${summary.files.length} source files`),
        el('a', { href: `#/console/companies/${id}` }, 'Open Base Company administration'),
        el('ul', {}, summary.files.map((name) => el('li', {}, name))),
      ) : el('p', {}, 'Import a reference package to create Base Company and load its board.'),
      el('h2', {}, 'Industry guides'),
      el('p', { class: 'hint' }, 'Guides are shared with AI for matching industries. Use reusable methods and definitions. Keep customer records and sample figures in Base Company.'),
      ...guides.map(guideEditor), guideEditor(null),
    );
  }

  root.append(el('h1', {}, 'Base Company'), status.node, importForm, content);
  await refresh();
}
