import { api } from '../../api.js';
import { el, messageBox } from '../../dom.js';
import { cardForm } from '../cardDrawer.js';
import { drawBoard } from '../board.js';
import { chips } from '../cardsCommon.js';

export const WARNING =
  "Every new company starts with these cards. Don't include any one company's names, figures or customer details.";

const fieldsOf = (c) => {
  const { id, position, ...rest } = c;
  return rest;
};

export async function render(root) {
  const msg = messageBox();
  const list = el('div', { class: 'default-cards' });
  const editor = el('div', {});
  let cards = [];

  root.append(
    el('h1', {}, 'Default cards'),
    el('p', { class: 'warning', role: 'note' }, WARNING),
    el('p', { class: 'muted' }, 'A new company gets a copy of this set when it is created. Editing the set never changes existing companies.'),
    msg.node,
    el('div', { class: 'toolbar' },
      el('button', { type: 'button', class: 'primary', onclick: () => edit(null) }, 'Add card'),
      el('button', { type: 'button', onclick: () => preview() }, 'Preview as a board')),
    editor,
    list,
  );

  async function load() {
    cards = (await api('GET', '/console/default-cards')).cards;
    draw();
  }

  function draw() {
    list.replaceChildren(
      el('p', { class: 'muted', hidden: cards.length > 0 }, 'The set is empty: new companies will start with an empty board.'),
      el('ol', { class: 'default-card-list' }, cards.map((c, i) =>
        el('li', { class: 'default-card' },
          el('div', { class: 'default-card-main' }, el('strong', {}, c.title), el('span', { class: 'muted' }, ` · ${c.lane}${c.stage ? ` · ${c.stage}` : ''}`), chips(c)),
          el('div', { class: 'row-actions' },
            el('button', { type: 'button', 'aria-label': `Move ${c.title} up`, disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
            el('button', { type: 'button', 'aria-label': `Move ${c.title} down`, disabled: i === cards.length - 1, onclick: () => move(i, 1) }, '↓'),
            el('button', { type: 'button', onclick: () => edit(c) }, 'Edit'),
            el('button', { type: 'button', class: 'danger', onclick: () => remove(c) }, 'Delete'))))),
    );
  }

  async function move(i, delta) {
    const ids = cards.map((c) => c.id);
    const j = i + delta;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    msg.hide();
    try {
      cards = (await api('PUT', '/console/default-cards/order', { ids })).cards;
      draw();
    } catch {
      msg.show('Could not reorder. Reload and try again.');
      await load();
    }
  }

  function edit(card) {
    const form = cardForm(card ? fieldsOf(card) : { title: '', lane: '' }, {
      saveLabel: card ? 'Save card' : 'Add card',
      extra: [el('button', { type: 'button', onclick: () => editor.replaceChildren() }, 'Cancel')],
      onSave: async (values, fmsg) => {
        try {
          if (card) await api('PUT', `/console/default-cards/${card.id}`, values);
          else await api('POST', '/console/default-cards', values);
          editor.replaceChildren();
          msg.show(card ? 'Card saved.' : 'Card added.', 'notice');
          await load();
        } catch {
          fmsg.show('Could not save. Check the fields and try again.');
        }
      },
    });
    editor.replaceChildren(el('section', { class: 'panel' }, el('h2', {}, card ? `Edit "${card.title}"` : 'New default card'), form.node));
    form.inputs.title.focus();
  }

  async function remove(card) {
    if (!window.confirm(`Remove "${card.title}" from the default set? Existing companies keep their copy.`)) return;
    try {
      await api('DELETE', `/console/default-cards/${card.id}`);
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
    const asCards = cards.map((c) => ({ ...c, createdAt: '', version: 1 }));
    drawBoard(content, asCards, { open: () => {}, refresh: async () => {} });
    // The preview is read-only: drop the add-card forms.
    for (const f of content.querySelectorAll('form, .new-lane')) f.remove();
    box.appendChild(content);
    editor.replaceChildren(box);
  }

  await load();
}
