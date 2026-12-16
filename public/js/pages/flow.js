import { el } from '../dom.js';
import { STAGE_ORDER, boardPage, byPosition, cardButton } from './cardsCommon.js';

export const NO_STAGE = 'No stage';

/** Columns in supply-chain order, then other stages alphabetically, then cards with no stage. */
export function stageColumns(cards) {
  const groups = new Map();
  for (const c of cards) {
    const s = c.stage.trim() || NO_STAGE;
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(c);
  }
  const others = [...groups.keys()].filter((s) => s !== NO_STAGE && !STAGE_ORDER.includes(s)).sort((a, b) => a.localeCompare(b));
  const order = [...STAGE_ORDER, ...others, NO_STAGE];
  return order.filter((s) => STAGE_ORDER.includes(s) || groups.has(s)).map((s) => [s, (groups.get(s) ?? []).sort(byPosition)]);
}

export function drawFlow(content, cards, { open }) {
  content.appendChild(
    el(
      'div',
      { class: 'flow' },
      stageColumns(cards).map(([stage, list]) =>
        el('section', { class: 'flow-stage', 'data-stage': stage }, el('h2', {}, stage), list.length ? list.map((c) => cardButton(c, open)) : el('p', { class: 'muted' }, '—')),
      ),
    ),
  );
}

export async function render(root, ctx) {
  await boardPage(root, ctx, '#/flow', drawFlow);
}
