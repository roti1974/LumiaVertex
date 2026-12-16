import { el } from '../dom.js';
import { PRIORITY_RANK, STATUSES, boardPage, priorityLabel, statusLabel } from './cardsCommon.js';

const STATUS_RANK = Object.fromEntries(STATUSES.map(([k], i) => [k, i]));
const COLUMNS = [
  ['title', 'Title', (c) => c.title],
  ['lane', 'Lane', (c) => c.lane],
  ['stage', 'Stage', (c) => c.stage],
  ['priority', 'Priority', (c) => priorityLabel(c.priority)],
  ['status', 'Status', (c) => statusLabel(c.status)],
  ['kpis', 'KPIs', (c) => c.kpis],
  ['what', 'What it is', (c) => c.what],
];

export function sortCards(cards, key, dir) {
  const val = (c) => (key === 'priority' ? PRIORITY_RANK[c.priority] : key === 'status' ? STATUS_RANK[c.status] : String(c[key] ?? '').toLowerCase());
  const sign = dir === 'desc' ? -1 : 1;
  return [...cards].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sign || a.title.localeCompare(b.title);
  });
}

export function filterCards(cards, text) {
  const q = text.trim().toLowerCase();
  if (!q) return cards;
  return cards.filter((c) =>
    ['title', 'lane', 'stage', 'what', 'examples', 'evidence', 'kpis', 'notes'].some((k) => String(c[k] ?? '').toLowerCase().includes(q)),
  );
}

export function drawTable(content, cards, { open }) {
  let sortKey = 'lane';
  let dir = 'asc';
  const filter = el('input', { type: 'search', placeholder: 'Filter cards', 'aria-label': 'Filter cards', oninput: () => draw() });
  const holder = el('div', { class: 'table-wrap' });
  content.append(filter, holder);

  function draw() {
    const rows = sortCards(filterCards(cards, filter.value), sortKey, dir);
    const head = el('tr', {}, COLUMNS.map(([key, label]) =>
      el('th', { scope: 'col', 'aria-sort': key === sortKey ? (dir === 'asc' ? 'ascending' : 'descending') : 'none' },
        el('button', {
          type: 'button',
          class: 'th-button',
          'data-key': key,
          onclick: () => {
            if (sortKey === key) dir = dir === 'asc' ? 'desc' : 'asc';
            else {
              sortKey = key;
              dir = 'asc';
            }
            draw();
          },
        }, label, key === sortKey ? (dir === 'asc' ? ' ▲' : ' ▼') : ''))));
    const body = el('tbody', {}, rows.map((c) =>
      el('tr', { class: 'clickable', tabindex: '0', onclick: () => open(c), onkeydown: (ev) => ev.key === 'Enter' && open(c) },
        COLUMNS.map(([key, , get]) => el('td', { class: `col-${key}` }, get(c))))));
    holder.replaceChildren(el('table', { class: 'cards-table' }, el('thead', {}, head), body));
  }
  draw();
}

export async function render(root, ctx) {
  await boardPage(root, ctx, '#/table', drawTable);
}
