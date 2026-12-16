import { api } from '../api.js';
import { el, messageBox } from '../dom.js';
import { boardPage, byPosition, cardButton } from './cardsCommon.js';

/** Groups cards into lanes, sorted by lane name, each lane in position order. */
export function lanesOf(cards) {
  const lanes = new Map();
  for (const c of cards) {
    if (!lanes.has(c.lane)) lanes.set(c.lane, []);
    lanes.get(c.lane).push(c);
  }
  return [...lanes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([lane, list]) => [lane, list.sort(byPosition)]);
}

function addCardForm(lane, refresh, cardsInLane) {
  const msg = messageBox();
  const title = el('input', { name: 'title', maxlength: '200', placeholder: 'New card title', 'aria-label': 'New card title' });
  const laneInput = lane === null ? el('input', { name: 'lane', maxlength: '80', placeholder: 'Lane name', 'aria-label': 'Lane name' }) : null;
  const form = el(
    'form',
    {
      class: 'add-card',
      hidden: lane !== null,
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        const t = title.value.trim();
        const l = lane ?? laneInput.value.trim();
        if (!t || !l) return msg.show('Give the card a title and a lane.');
        try {
          const position = cardsInLane.length ? Math.max(...cardsInLane.map((c) => c.position)) + 1 : 0;
          await api('POST', '/cards', { title: t, lane: l, position });
          await refresh();
        } catch {
          msg.show('Could not add the card. Try again.');
        }
      },
    },
    msg.node,
    title,
    laneInput,
    el('button', { type: 'submit' }, lane === null ? 'Add lane' : 'Add card'),
  );
  if (lane === null) return form;
  // In a lane the form stays folded away behind one button, so lanes stay short.
  const toggle = el('button', {
    type: 'button',
    class: 'add-toggle',
    onclick: () => {
      toggle.hidden = true;
      form.hidden = false;
      title.focus();
    },
  }, '+ Add card');
  return el('div', {}, toggle, form);
}

export function drawBoard(content, cards, { open, refresh }) {
  const lanes = lanesOf(cards);
  const wrap = el('div', { class: 'lanes' });
  for (const [lane, list] of lanes) {
    wrap.appendChild(
      el(
        'section',
        { class: 'lane' },
        el('h2', {}, lane, el('span', { class: 'count' }, ` ${list.length}`)),
        list.map((c) => cardButton(c, open)),
        addCardForm(lane, refresh, list),
      ),
    );
  }
  wrap.appendChild(el('section', { class: 'lane new-lane' }, el('h2', {}, 'New lane'), addCardForm(null, refresh, [])));
  if (!cards.length) content.appendChild(el('p', { class: 'muted' }, 'No cards yet. Add one to start your roadmap.'));
  content.appendChild(wrap);
}

export async function render(root, ctx) {
  await boardPage(root, ctx, '#/board', drawBoard);
}
