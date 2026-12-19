import { el } from '../dom.js';
import { PRIORITIES, PRIORITY_RANK, STATUSES, boardPage, byPosition, cardButton } from './cardsCommon.js';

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

const hasSources = (card) => Boolean(card.evidence?.trim() && card.sourceProof?.trim());
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

function section(label, value) {
  return value == null || value === '' ? null : el('div', {}, el('h4', {}, label), el('p', {}, value));
}

function assumption(value) {
  if (value == null || String(value).trim() === '') return null;
  const parsed = Number(String(value).replace(/[,$%]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function estimate(item, rate) {
  const [volume, automation, minutes, base, gain, unitValue] =
    [item.vol, item.auto, item.min, item.rb, item.ru, item.rv].map(assumption);
  const hours = volume === null || automation === null || minutes === null ? null : volume * automation * minutes / 6000;
  const annualLabour = hours === null || rate === null ? null : hours * rate * 12;
  const annualUpside = base === null || gain === null || unitValue === null ? null : base * gain * unitValue * 12 / 100;
  const metrics = [
    hours === null ? null : [`${number.format(hours)} h/month`, 'Time freed'],
    annualLabour === null ? null : [`${usd.format(annualLabour)}/year`, 'Labour value'],
    annualUpside === null ? null : [`${usd.format(annualUpside)}/year`, item.rk === 'rec' ? 'Recovery upside' : 'Revenue upside'],
  ].filter(Boolean);
  return metrics.length ? el('dl', { class: 'summary-metrics' }, metrics.map(([value, label]) =>
    el('div', {}, el('dt', {}, label), el('dd', {}, value)))) : null;
}

function referenceOpportunities(reference) {
  const cards = reference.items.map((item) => referenceCard(item, reference.a?.rate));
  return el('section', { class: 'summary-opportunities' },
    el('h2', {}, reference.title || 'Reference opportunities'),
    el('p', { class: 'hint' }, 'Historical Base Company examples and projections.'),
    reference.sub ? el('p', {}, reference.sub) : null,
    reference.note ? el('p', { class: 'hint' }, reference.note) : null,
    el('div', { class: 'summary-opportunity-grid' }, cards));
}

function referenceCard(item, rate) {
  const assumptions = [
    ['Volume per month', item.vol], ['Share automated (%)', item.auto], ['Minutes per item', item.min],
    ['Loaded hourly cost (USD)', rate], [item.rlb || 'Base per month', item.rb],
    [item.rlu || 'Gain (%)', item.ru], [item.rlv || 'Unit value (USD)', item.rv],
  ].filter(([, value]) => value != null && value !== '');
  const inputs = assumptions.map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, String(value))));
  return el('article', { class: 'panel summary-opportunity' },
    el('h3', {}, item.title), section('Issue', item.issue), estimate(item, assumption(rate)),
    el('details', {}, el('summary', {}, 'Evidence, automation and impact'),
      section('Quantification', item.stat), section('Examples', item.ex),
      section('Impact', item.impact), section('AI automation', item.fix),
      section('Expected result', item.result), section('Upside assumptions', item.rtxt)),
    inputs.length ? el('details', {}, el('summary', {}, 'Estimate inputs'),
      el('dl', { class: 'summary-assumptions' }, inputs)) : null);
}

function priorityOpportunities(cards, open) {
  const tiles = cards.map((card) =>
    el('article', { class: 'panel summary-opportunity' }, cardButton(card, open),
      section('KPIs', card.kpis), section('Expected impact', card.impactResult),
      el('details', {}, el('summary', {}, 'Evidence and assumptions'),
        section('Evidence', card.evidence), section('Source', card.sourceProof), section('Estimate inputs', card.impactInputs),
        hasSources(card) ? null : el('p', { class: 'hint' }, 'Evidence or source details are missing.'))));
  return el('section', { class: 'summary-opportunities' },
    el('h2', {}, 'Priority opportunities'),
    el('p', { class: 'hint' }, 'Ordered by card priority, then by whether evidence and sources have been recorded.'),
    el('div', { class: 'summary-opportunity-grid' }, tiles));
}

export function drawSummary(content, cards, { open, referenceSummary } = {}) {
  const status = countBy(cards, 'status');
  const priority = countBy(cards, 'priority');
  const lanes = [...countBy(cards, 'lane').entries()].sort(([a], [b]) => a.localeCompare(b));
  const shortlist = cards.filter((card) => !['parked', 'live'].includes(card.status))
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3)
      || Number(hasSources(b)) - Number(hasSources(a)) || byPosition(a, b)).slice(0, 5);
  if (referenceSummary?.items.length) content.append(referenceOpportunities(referenceSummary));
  else if (shortlist.length && open) content.append(priorityOpportunities(shortlist, open));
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
  await boardPage(root, ctx, '#/summary', drawSummary, '/cards/summary');
}
