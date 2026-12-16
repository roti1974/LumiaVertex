import { api } from '../../api.js';
import { el, field, formatDate, messageBox } from '../../dom.js';

const names = { salesforce: 'Salesforce', hubspot: 'HubSpot', operations: 'Operations system' };

export async function render(root, ctx) {
  const companyId = ctx.params.id;
  const companyPath = companyId && `/console/companies/${companyId}/connection-dictionaries`;
  const [{ templates }, list] = await Promise.all([
    api('GET', '/console/dictionary-templates'),
    companyPath ? api('GET', companyPath) : null,
  ]);
  if (list) {
    root.append(el('a', { href: `#/console/companies/${companyId}` }, 'Back to company'),
      el('h1', {}, 'Review connection dictionaries'));
    if (!list.connections.length) root.append(el('p', {}, 'This company has no connections.'));
    if (list.connections.length > 1) root.append(mappingEditor(list.mapping, `/console/companies/${companyId}/cross-system-mapping`));
    for (const connection of list.connections) {
      const section = el('section', { class: 'panel' }, el('h2', {}, names[connection.kind]));
      if (connection.accountLabel) section.append(el('p', {}, connection.accountLabel));
      if (connection.companyInstructions) section.append(el('details', {}, el('summary', {}, 'Company instructions'), el('pre', {}, connection.companyInstructions)));
      section.append(profileView(connection), editor(connection, templates.filter((t) => t.kind === connection.kind),
        `${companyPath}/${connection.id}`));
      root.append(section);
    }
    return;
  }

  const listNode = el('div');
  const libraryMessage = messageBox();
  const add = el('button', { type: 'button', onclick: () => draw(null) }, 'New base template');
  root.append(el('h1', {}, 'Base data dictionaries'), add, libraryMessage.node, listNode);
  draw(templates[0]);

  function draw(selected) {
    const select = el('select', {}, el('option', { value: '' }, 'New template'),
      ...templates.map((t, i) => el('option', { value: String(i) }, `${t.industry} / ${t.subIndustry} / ${names[t.kind]}`)));
    select.value = selected ? String(templates.indexOf(selected)) : '';
    select.addEventListener('change', () => draw(select.value === '' ? null : templates[Number(select.value)]));
    listNode.replaceChildren(el('section', { class: 'panel' }, field('Base template', select),
      editor(selected, [], '/console/dictionary-templates', (saved) => {
        const index = templates.findIndex((t) => t.industry === saved.industry && t.subIndustry === saved.subIndustry && t.kind === saved.kind);
        if (index < 0) templates.push(saved);
        else templates[index] = saved;
        draw(saved);
        libraryMessage.show('Base template saved.', 'notice');
      })));
  }
}

function mappingEditor(mapping, path) {
  const panel = el('section', { class: 'panel' }, el('h2', {}, 'Cross-system mapping'));
  if (!mapping?.draft) {
    panel.append(el('p', {}, mapping?.generating ? 'The AI is mapping the connected systems. Refresh this page to check for a draft.'
      : mapping?.lastErrorAt ? 'The AI could not build a mapping. Check that at least two systems expose object schemas, then regenerate a connection dictionary.'
        : 'A draft is generated when at least two systems have passed their connection checks and AI is configured.'));
    return panel;
  }
  const msg = messageBox();
  const status = el('p', {}, mapping.reviewedAt ? `Last reviewed ${formatDate(mapping.reviewedAt)}` : 'Review needed');
  const markdown = el('textarea', { required: true, maxlength: 40000, rows: 14 }, mapping.approved ?? mapping.draft);
  const save = el('button', { type: 'submit', class: 'primary' }, 'Save approved mapping');
  panel.append(status,
    el('details', {}, el('summary', {}, `AI draft · ${formatDate(mapping.draftedAt)}`), el('pre', {}, mapping.draft),
      el('button', { type: 'button', onclick: () => {
        if (markdown.value !== mapping.draft && !window.confirm('Replace the editor text with the latest mapping draft?')) return;
        markdown.value = mapping.draft;
      } }, 'Copy draft into editor')),
    el('form', { class: 'stack', onsubmit: async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const result = await api('PUT', path, { markdown: markdown.value.trim() });
        status.textContent = `Last reviewed ${formatDate(result.reviewedAt)}`;
        msg.show('Mapping saved.', 'notice');
      } catch {
        msg.show('Could not save the mapping. Refresh the page and check that the systems are still connected.');
      } finally {
        save.disabled = false;
      }
    } }, field('Approved mapping (Markdown)', markdown), save, msg.node));
  return panel;
}

function profileView(connection) {
  if (!connection.builtAt) return el('p', { class: 'hint' }, 'Build the system profile from the company’s Connections screen to review live schema evidence here.');
  const details = el('details', {}, el('summary', {}, `System profile · ${formatDate(connection.builtAt)}`));
  for (const object of connection.profile.objects) {
    details.append(el('h3', {}, `${object.label} (${object.name})`),
      el('p', {}, `${object.sampled} records sampled${object.count === null ? '' : ` of ${object.count}`}`),
      el('ul', {}, object.fields.map((f) => el('li', {}, `${f.label} (${f.name}) · ${f.type}${f.fill === null ? '' : ` · ${Math.round(f.fill * 100)}% filled`}`))));
    for (const pipeline of object.pipelines ?? []) details.append(el('p', {}, `${pipeline.name} · ${pipeline.stages.join(' → ')}`));
  }
  if (connection.profile.tools?.length) details.append(el('h3', {}, 'Discovered tools'),
    el('ul', {}, connection.profile.tools.map((tool) => el('li', {}, tool.name))));
  return details;
}

function editor(current, templates, path, onTemplateSaved) {
  const msg = messageBox();
  const editingBase = Boolean(onTemplateSaved && current);
  const industry = el('input', { required: true, readonly: editingBase, maxlength: 100, value: current?.industry ?? '' });
  const subIndustry = el('input', { required: true, readonly: editingBase, maxlength: 100, value: current?.subIndustry ?? '' });
  const dictionary = el('textarea', { required: true, rows: 12, maxlength: 40000 }, current?.dictionary ?? '');
  const instructions = el('textarea', { required: true, rows: 12, maxlength: 40000 }, current?.instructions ?? '');
  const kind = el('select', { disabled: editingBase }, Object.entries(names).map(([key, label]) => el('option', { value: key }, label)));
  kind.value = current?.kind ?? 'salesforce';
  const reviewed = el('p', { class: 'hint' }, current?.reviewedAt ? `Last reviewed ${formatDate(current.reviewedAt)}` : 'Review needed');
  const base = el('select', {}, el('option', { value: '' }, 'Select a base template'), ...templates.map((t, i) =>
    el('option', { value: String(i) }, `${t.industry} / ${t.subIndustry}`)));
  const load = el('button', { type: 'button', disabled: true, onclick: () => {
    if ((dictionary.value || instructions.value) && !window.confirm('Replace the text in this editor with the base template?')) return;
    const template = templates[Number(base.value)];
    industry.value = template.industry;
    subIndustry.value = template.subIndustry;
    dictionary.value = template.dictionary;
    instructions.value = template.instructions;
  } }, 'Copy base into editor');
  const useDraft = current?.draft ? el('details', {}, el('summary', {}, `AI draft · ${formatDate(current.draftedAt)}`),
    el('h3', {}, 'Draft dictionary'), el('pre', {}, current.draft),
    current.draftInstructions ? el('div', {}, el('h3', {}, 'Draft instructions'), el('pre', {}, current.draftInstructions)) : null,
    el('button', { type: 'button', onclick: () => {
      if ((dictionary.value || (current.draftInstructions && instructions.value)) && !window.confirm('Replace the editor text with the AI draft?')) return;
      dictionary.value = current.draft;
      if (current.draftInstructions) instructions.value = current.draftInstructions;
    } }, 'Copy draft into editor')) : null;
  base.addEventListener('change', () => { load.disabled = base.value === ''; });
  const save = el('button', { type: 'submit', class: 'primary' }, onTemplateSaved ? 'Save base template' : 'Save reviewed dictionary');
  return el('form', { class: 'stack', onsubmit: async (event) => {
    event.preventDefault();
    save.disabled = true;
    const body = { industry: industry.value.trim(), subIndustry: subIndustry.value.trim(), dictionary: dictionary.value.trim(), instructions: instructions.value.trim() };
    if (onTemplateSaved) body.kind = kind.value;
    try {
      const result = await api('PUT', path, body);
      if (onTemplateSaved) onTemplateSaved(body);
      else reviewed.textContent = `Last reviewed ${formatDate(result.reviewedAt)}`;
      msg.show('Saved.', 'notice');
    } catch {
      msg.show('Could not save the dictionary.');
    } finally {
      save.disabled = false;
    }
  } }, onTemplateSaved ? field('Connection type', kind) : reviewed,
  useDraft,
  templates.length ? el('div', { class: 'actions' }, field('Base template', base), load) : null,
  field('Industry', industry), field('Sub-industry', subIndustry), field('Data dictionary', dictionary),
  field('Instructions', instructions), save, msg.node);
}
