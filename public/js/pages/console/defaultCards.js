import { api } from '../../api.js';
import { el, field, messageBox } from '../../dom.js';
import { cardForm } from '../cardDrawer.js';
import { drawBoard } from '../board.js';
import { chips } from '../cardsCommon.js';

export const WARNING =
  "Companies assigned to this set receive a copy of these cards. Don't include any one company's names, figures or customer details.";

const fieldsOf = (c) => {
  const { id, position, ...rest } = c;
  return rest;
};
const domainOf = (card) => card.domain || card.stage || card.lane;

export async function render(root) {
  const msg = messageBox();
  const list = el('div', { class: 'default-cards' });
  const editor = el('div', {});
  const industryPicker = el('select', { onchange: () => {
    fillSubIndustries();
    switchSet();
  } }, el('option', { value: '' }, 'General'));
  const subPicker = el('select', { onchange: switchSet });
  const domainPicker = el('select', { onchange: draw });
  let selected = '';
  let cards = [];
  let sets = [];
  let industries = [];
  async function switchSet() {
    selected = subPicker.value;
    cards = [];
    editor.replaceChildren();
    draw();
    try { await load(); }
    catch { msg.show('Could not load this default card set.'); }
  }
  function fillSubIndustries(value = '') {
    const options = sets.filter((set) => set.industry && set.industry === industryPicker.value);
    subPicker.replaceChildren(...options.map((set) => el('option', { value: set.id }, set.subIndustry)));
    subPicker.disabled = !options.length;
    if (options.some((set) => set.id === value)) subPicker.value = value;
  }
  const path = (suffix = '', setId = selected) =>
    `/console/default-cards${suffix}${setId ? `?setId=${encodeURIComponent(setId)}` : ''}`;

  root.append(
    el('h1', {}, 'Default cards'),
    el('p', { class: 'warning', role: 'note' }, WARNING),
    el('p', { class: 'muted' }, 'Choose a set by industry and sub-industry. New companies get a copy of their selected cards and card skills. Editing a set leaves existing company cards intact.'),
    msg.node,
    el('div', { class: 'toolbar' },
      field('Industry', industryPicker), field('Sub-industry', subPicker), field('Domain', domainPicker),
      el('button', { type: 'button', onclick: createSet }, 'New industry set'),
      el('button', { type: 'button', class: 'primary', onclick: () => edit(null) }, 'Add card'),
      el('button', { type: 'button', onclick: () => preview() }, 'Preview as a board')),
    editor,
    list,
  );

  async function load() {
    const requested = selected;
    const result = await api('GET', path('', requested));
    if (requested !== selected) return;
    if (result.sets) {
      sets = result.sets;
      const labels = [...new Set(sets.map((set) => set.industry).filter(Boolean))];
      industryPicker.replaceChildren(el('option', { value: '' }, 'General'),
        ...labels.map((label) => el('option', { value: label }, label)));
      industryPicker.value = sets.find((set) => set.id === requested)?.industry ?? '';
      fillSubIndustries(requested);
    }
    industries = result.industries ?? industries;
    cards = result.cards;
    draw();
  }

  function createSet() {
    const industry = el('select', { required: true }, industries.map((entry) =>
      el('option', { value: entry.industry }, entry.industry)));
    const subIndustry = el('select', { required: true });
    function fill() {
      const options = industries.find((entry) => entry.industry === industry.value)?.subIndustries ?? [];
      subIndustry.replaceChildren(...options.map((label) => el('option', { value: label }, label)));
    }
    industry.addEventListener('change', fill);
    fill();
    const feedback = messageBox();
    const create = el('button', { type: 'submit', class: 'primary' }, 'Create set');
    editor.replaceChildren(el('form', { class: 'panel card-form', onsubmit: async (event) => {
      event.preventDefault();
      create.disabled = true;
      try {
        const { set } = await api('POST', '/console/default-card-sets', {
          industry: industry.value.trim(), subIndustry: subIndustry.value.trim(),
        });
        selected = set.id;
        editor.replaceChildren();
        await load();
        msg.show('Industry set created.', 'notice');
      } catch (error) {
        feedback.show(error.status === 409 ? 'A set already exists for this industry and sub-industry.' : 'Could not create the set.');
      } finally {
        create.disabled = false;
      }
    } }, el('h2', {}, 'New industry set'), field('Industry', industry), field('Sub-industry', subIndustry),
    el('a', { href: '#/console/industries' }, 'Manage industries'), feedback.node,
    el('div', { class: 'actions' }, create, el('button', {
      type: 'button', onclick: () => editor.replaceChildren(),
    }, 'Cancel'))));
    industry.focus();
  }

  function draw() {
    const previous = domainPicker.value;
    const domains = [...new Set(cards.map(domainOf))].sort((a, b) => a.localeCompare(b));
    domainPicker.replaceChildren(el('option', { value: '' }, 'All domains'),
      ...domains.map((domain) => el('option', { value: domain }, domain)));
    if (domains.includes(previous)) domainPicker.value = previous;
    const visible = filteredCards();
    list.replaceChildren(
      el('p', { class: 'muted', hidden: visible.length > 0 }, 'This set is empty. Companies assigned to it will start with an empty board.'),
      el('ol', { class: 'default-card-list' }, visible.map((c, i) =>
        el('li', { class: 'default-card' },
          el('div', { class: 'default-card-main' }, el('strong', {}, c.title),
            el('span', { class: 'muted' }, ` · ${domainOf(c)}${domainOf(c) === c.lane ? '' : ` · ${c.lane}`}`), chips(c)),
          el('div', { class: 'row-actions' },
            el('button', { type: 'button', 'aria-label': `Move ${c.title} up`, disabled: i === 0, onclick: () => move(c, visible[i - 1]) }, '↑'),
            el('button', { type: 'button', 'aria-label': `Move ${c.title} down`, disabled: i === visible.length - 1, onclick: () => move(c, visible[i + 1]) }, '↓'),
            el('button', { type: 'button', class: 'link-button', onclick: () => edit(c, true) }, 'Edit base skill'),
            el('button', { type: 'button', onclick: () => edit(c) }, 'Edit'),
            el('button', { type: 'button', class: 'danger', onclick: () => remove(c) }, 'Delete'))))),
    );
  }

  function filteredCards() {
    return cards.filter((card) => !domainPicker.value || domainOf(card) === domainPicker.value);
  }

  async function move(card, neighbor) {
    const setId = selected;
    const ids = cards.map((c) => c.id);
    const i = ids.indexOf(card.id);
    const j = ids.indexOf(neighbor.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    msg.hide();
    try {
      const result = await api('PUT', path('/order', setId), { ids });
      if (setId !== selected) return;
      cards = result.cards;
      draw();
    } catch {
      msg.show('Could not reorder. Reload and try again.');
      await load();
    }
  }

  function edit(card, skillOnly = false) {
    const setId = selected;
    const domain = el('input', { maxlength: 80, value: card?.domain || (card ? domainOf(card) : domainPicker.value) });
    const form = cardForm(card ? fieldsOf(card) : { title: '', lane: '' }, {
      saveLabel: card ? 'Save card' : 'Add card',
      extra: [el('button', { type: 'button', onclick: () => editor.replaceChildren() }, 'Cancel')],
      onSave: async (values, fmsg) => {
        const payload = { ...values, domain: domain.value.trim() };
        try {
          if (card) await api('PUT', path(`/${card.id}`, setId), payload);
          else await api('POST', path('', setId), payload);
          if (setId !== selected) return;
          editor.replaceChildren();
          msg.show(card ? 'Card saved.' : 'Card added.', 'notice');
          await load();
        } catch {
          fmsg.show('Could not save. Check the fields and try again.');
        }
      },
    });
    form.inputs.title.parentElement.before(field('Domain', domain));
    editor.replaceChildren(el('section', { class: 'panel' },
      el('h2', {}, card ? (skillOnly ? `Base skill for ${card.title}` : `Edit "${card.title}"`) : 'New default card'), form.node));
    (skillOnly ? form.inputs.investigationGuide : form.inputs.title).focus();
  }

  async function remove(card) {
    if (!window.confirm(`Remove "${card.title}" from the default set? Existing companies keep their copy.`)) return;
    try {
      await api('DELETE', path(`/${card.id}`));
      await load();
    } catch {
      msg.show('Could not delete the card.');
    }
  }

  function preview() {
    const box = el('section', { class: 'panel preview' },
      el('div', { class: 'drawer-head' }, el('h2', {}, 'Preview: a new company’s board'),
        el('button', { type: 'button', class: 'link-button', onclick: () => editor.replaceChildren() }, 'Close preview')));
    const content = el('div', { class: 'preview-board' });
    const asCards = filteredCards().map((c) => ({ ...c, createdAt: '', version: 1 }));
    drawBoard(content, asCards, { open: () => {}, refresh: async () => {} });
    // The preview is read-only: drop the add-card forms.
    for (const f of content.querySelectorAll('form, .new-lane')) f.remove();
    box.appendChild(content);
    editor.replaceChildren(box);
  }

  await load();
}
