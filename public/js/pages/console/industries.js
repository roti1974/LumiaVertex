import { api } from '../../api.js';
import { el, field, messageBox } from '../../dom.js';

export async function render(root) {
  const url = '/console/industries';
  const status = messageBox();
  const list = el('dl', {});
  const choices = el('datalist', { id: 'existing-industries' });
  const industry = el('input', { required: true, maxlength: 100, list: choices.id });
  const subIndustry = el('input', { required: true, maxlength: 100 });
  const add = el('button', { type: 'submit', class: 'primary' }, 'Add industry pair');
  async function load() {
    const { industries } = await api('GET', url);
    choices.replaceChildren(...industries.map((entry) => el('option', { value: entry.industry })));
    list.replaceChildren(...industries.flatMap((entry) => [
      el('dt', {}, el('strong', {}, entry.industry)),
      el('dd', {}, entry.subIndustries.join(', ')),
    ]));
  }
  root.append(el('h1', {}, 'Industries'), status.node, el('form', { class: 'panel inline-form', onsubmit: async (event) => {
    event.preventDefault();
    add.disabled = true;
    try {
      await api('POST', url, { industry: industry.value.trim(), subIndustry: subIndustry.value.trim() });
      subIndustry.value = '';
      await load();
      status.show('Industry pair added.', 'notice');
    } catch (error) {
      status.show(error.status === 409 ? 'This industry pair already exists.' : 'Could not add this industry pair.');
    } finally {
      add.disabled = false;
    }
  } }, field('Industry', industry), field('Sub-industry', subIndustry), choices, add),
  el('section', { class: 'panel' }, el('h2', {}, 'Available industries and sub-industries'), list));
  await load();
}
