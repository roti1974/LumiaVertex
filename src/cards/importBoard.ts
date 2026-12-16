import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import type { PoolClient } from 'pg';
import { withCompany } from '../db/withCompany.js';
import { FIELD_COLUMNS, FIELD_NAMES, TEXT_FIELD_NAMES, cardInput, type CardFields } from './schema.js';

export class ImportError extends Error {}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

function mapPriority(v: unknown): CardFields['priority'] {
  const s = (str(v) ?? '').trim().toLowerCase();
  if (s === 'h' || s === 'high') return 'high';
  if (s === 'l' || s === 'low') return 'low';
  return 'medium';
}

function mapStatus(v: unknown): CardFields['status'] {
  const s = (str(v) ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['idea', 'assessing', 'planned', 'in_progress', 'live', 'parked'].includes(s)) return s as CardFields['status'];
  if (s === 'done' || s === 'complete' || s === 'completed') return 'live';
  if (s === 'doing' || s === 'wip' || s === 'active') return 'in_progress';
  if (s === 'evaluating') return 'assessing';
  if (s === 'pilot') return 'in_progress';
  if (s === 'on_hold' || s === 'paused') return 'parked';
  return 'idea';
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Maps one card from the current board's export (short field names, with the long names accepted too)
 * to card fields. Unknown statuses become 'idea'; a missing area becomes the 'General' lane.
 */
export function mapExportCard(raw: unknown, index: number, replaceText?: [string, string]): CardFields {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const fields = {
    title: str(r.title) ?? '',
    what: str(r.what) ?? '',
    examples: str(r.ex ?? r.examples) ?? '',
    evidence: str(r.ev ?? r.evidence) ?? '',
    sourceProof: str(r.proof ?? r.sourceProof) ?? '',
    kpis: str(r.kpis) ?? '',
    impactInputs: str(r.impactInputs) ?? '',
    impactResult: str(r.impactResult ?? r.impact) ?? '',
    notes: str(r.notes) ?? '',
    investigationGuide: str(r.investigationGuide) ?? '',
    status: mapStatus(r.status),
    priority: mapPriority(r.pri ?? r.priority),
    lane: (str(r.area ?? r.lane) ?? '').trim() || 'General',
    stage: str(r.stage) ?? '',
    position: index,
  };
  if (replaceText) {
    const [from, to] = replaceText;
    const re = new RegExp(`\\b${escapeRe(from)}\\b`, 'gi');
    for (const f of ['title', 'lane', 'stage', ...TEXT_FIELD_NAMES] as const) fields[f] = fields[f].replace(re, to);
  }
  const p = cardInput.safeParse(fields);
  if (!p.success) {
    const why = p.error.issues.map((i) => `${i.path.join('.') || 'card'}: ${i.message}`).join('; ');
    throw new ImportError(`card ${index}: ${why}`);
  }
  return p.data;
}

/**
 * One-off import of an exported board into a company's cards. All cards are checked before anything is
 * written; the write is one transaction under the company's row-level security, and is audited.
 */
export async function importBoard(
  data: Pool,
  control: Pool,
  clock: Clock,
  p: { companyName: string; cards: unknown[]; replace: boolean; replaceText?: [string, string] },
): Promise<{ imported: number; companyId: string }> {
  const companies = await control.query<{ id: string }>('select id from companies where name = $1', [p.companyName]);
  if (companies.rowCount === 0) throw new ImportError(`no company named "${p.companyName}"`);
  if ((companies.rowCount ?? 0) > 1) throw new ImportError(`more than one company named "${p.companyName}"`);
  const companyId = companies.rows[0]!.id;

  if (!Array.isArray(p.cards)) throw new ImportError('the export has no cards list');
  const cards = p.cards.map((c, i) => mapExportCard(c, i, p.replaceText));

  await withCompany(data, companyId, async (c) => {
    const existing = await c.query('select count(*)::int as n from cards');
    if (existing.rows[0].n > 0) {
      if (!p.replace) throw new ImportError(`"${p.companyName}" already has ${existing.rows[0].n} cards; use --replace`);
      await c.query('delete from cards');
    }
    await insertImportedCards(c, companyId, cards, clock.now());
  });
  await control.query(
    `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values ($1, null, 'board_imported', $2, $3)`,
    [companyId, JSON.stringify({ cards: cards.length, replaced: p.replace }), clock.now()],
  );
  return { imported: cards.length, companyId };
}

export async function insertImportedCards(c: PoolClient, companyId: string, cards: CardFields[], now: Date) {
  const cols = FIELD_NAMES.map((n) => FIELD_COLUMNS[n]);
  await c.query('insert into board_state (company_id, seeded_at) values ($1, $2) on conflict do nothing', [companyId, now]);
  for (const fields of cards) {
    const r = await c.query(
      `insert into cards (company_id, created_at, updated_at, ${cols.join(', ')})
       values ($1, $2, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')}) returning id`,
      [companyId, now, ...FIELD_NAMES.map((name) => fields[name])],
    );
    const changes = Object.fromEntries(FIELD_NAMES.map((name) => [name, { from: null, to: fields[name] }]));
    await c.query(
      'insert into card_events (company_id, card_id, user_id, changes, created_at) values ($1, $2, null, $3, $4)',
      [companyId, r.rows[0].id, JSON.stringify({ imported: { from: null, to: true }, ...changes }), now],
    );
  }
}
