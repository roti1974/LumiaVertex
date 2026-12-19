import { api } from '../api.js';
import { el } from '../dom.js';
import { openCardDrawer } from './cardDrawer.js';
import { priorityLabel, statusLabel } from './cardMeta.js';

export { STATUSES, PRIORITIES, STAGE_ORDER, PRIORITY_RANK, statusLabel, priorityLabel } from './cardMeta.js';

export const byPosition = (a, b) =>
  a.position - b.position || String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id);

export function chips(card) {
  return el(
    'span',
    { class: 'chips' },
    el('span', { class: `chip priority-${card.priority}` }, priorityLabel(card.priority)),
    el('span', { class: `chip status-${card.status}` }, statusLabel(card.status)),
  );
}

export function boardTabs(current) {
  const tab = (href, text) => el('a', { href, class: href === current ? 'tab active' : 'tab' }, text);
  return el(
    'nav',
    { class: 'tabs', 'aria-label': 'Board views' },
    tab('#/board', 'Board'),
    tab('#/table', 'Table'),
    tab('#/summary', 'Summary'),
    tab('#/flow', 'Process flow'),
  );
}

/** Common shell for the four board views: loads the cards, draws the view, reopens after edits. */
export async function boardPage(root, ctx, current, draw, endpoint = '/cards') {
  const content = el('div', { class: 'board-content' });
  root.append(boardTabs(current), content);
  const refresh = async () => {
    const { cards, referenceSummary } = await api('GET', endpoint);
    content.replaceChildren();
    draw(content, cards, { open, refresh, referenceSummary });
  };
  const open = (card) => openCardDrawer(card, { me: ctx.me, onChange: refresh });
  await refresh();
}

export function cardButton(card, open) {
  return el(
    'button',
    { type: 'button', class: 'card-tile', onclick: () => open(card) },
    el('span', { class: 'card-title' }, card.title),
    chips(card),
    card.what ? el('span', { class: 'card-description' }, card.what) : null,
  );
}
