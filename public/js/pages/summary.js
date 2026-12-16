import { el } from '../dom.js';
import { PRIORITIES, STATUSES, boardPage } from './cardsCommon.js';

export function countBy(cards, key) {
  const m = new Map();
  for (const c of cards) m.set(c[key], (m.get(c[key]) ?? 0) + 1);
  return m;
}

function block(title, entries) {
  return el(
    'section',
    { class: 'panel summary-block' },
    el('h2', {}, title),
    el('table', { class: 'summary-table' }, el('tbody', {}, entries.map(([label, n]) => el('tr', {}, el('th', { scope: 'row' }, label), el('td', {}, String(n)))))),
  );
}

export function drawSummary(content, cards) {
  const status = countBy(cards, 'status');
  const priority = countBy(cards, 'priority');
  const lanes = [...countBy(cards, 'lane').entries()].sort(([a], [b]) => a.localeCompare(b));
  content.append(
    el('p', {}, `${cards.length} cards in total.`),
    el(
      'div',
      { class: 'summary-grid' },
      block('By status', STATUSES.map(([k, label]) => [label, status.get(k) ?? 0])),
      block('By priority', PRIORITIES.map(([k, label]) => [label, priority.get(k) ?? 0])),
      block('By lane', lanes),
    ),
  );
}

export async function render(root, ctx) {
  await boardPage(root, ctx, '#/summary', drawSummary);
}
