import { api } from '../../api.js';
import { el, field, messageBox } from '../../dom.js';
import { skillDraftButton } from '../skillDraft.js';

const labels = { card_coach: 'Card coach', stage_investigator: 'Stage investigator' };

export async function render(root) {
  const { skills } = await api('GET', '/console/skills');
  root.append(el('h1', {}, 'Skills'),
    el('p', {}, 'Company and card skills are available through Log in as in ', el('a', { href: '#/console/companies' }, 'Companies'), '.'),
    ...skills.map((skill) => {
      const path = `/console/skills/${skill.key}`;
      const input = el('textarea', { rows: '7', maxlength: '4000', required: true, value: skill.instructions });
      const status = messageBox();
      const save = el('button', { type: 'submit', class: 'primary' }, 'Save skill');
      let version = skill.version;
      const form = el('form', { class: 'card-form', onsubmit: async (event) => {
        event.preventDefault();
        save.disabled = true;
        try {
          const result = await api('PUT', path, { instructions: input.value, version });
          version = result.version;
          status.show('Skill saved.', 'notice');
        } catch (error) {
          status.show(error.status === 409 ? 'Someone updated this skill. Reload before saving.' : 'Could not save this skill.');
        } finally {
          save.disabled = false;
        }
      } }, field('Instructions', input), status.node, el('div', { class: 'actions' }, save,
        skillDraftButton(path + '/draft', input, status, (instructions) => ({ instructions }))));
      return el('section', { class: 'panel' }, el('h2', {}, labels[skill.key]),
        skill.key === 'stage_investigator' ? el('p', { class: 'muted' }, 'Used when Phase 3 Auto-discovery is enabled.') : null, form);
    }));
}
