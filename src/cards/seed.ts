import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import { FIELD_COLUMNS, FIELD_NAMES, cardInput } from './schema.js';

/**
 * Gives a company its starting cards the first time its board is opened: copies the default-card snapshot
 * taken when the company was created (control database) into its own cards (data database).
 * The `board_state` row is inserted in the same transaction, so concurrent first loads copy once.
 */
export async function copySeedIfNeeded(data: Pool, control: Pool, companyId: string, clock: Clock): Promise<void> {
  await withCompany(data, companyId, async (c) => {
    const seeded = await c.query('select 1 from board_state where company_id = $1', [companyId]);
    if (seeded.rowCount) return;
    const now = clock.now();
    const mark = await c.query(
      'insert into board_state (company_id, seeded_at) values ($1, $2) on conflict do nothing returning company_id',
      [companyId, now],
    );
    if (!mark.rowCount) return;
    const snap = await control.query<{ cards: unknown[] }>('select cards from company_card_seed where company_id = $1', [
      companyId,
    ]);
    const cards = snap.rows[0]?.cards ?? [];
    const cols = FIELD_NAMES.map((n) => FIELD_COLUMNS[n]);
    for (const raw of cards) {
      const p = cardInput.safeParse(raw);
      if (!p.success) continue; // the console validates on save; skip anything malformed rather than block the board
      await c.query(
        `insert into cards (company_id, created_at, updated_at, ${cols.join(', ')})
         values ($1, $2, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')})`,
        [companyId, now, ...FIELD_NAMES.map((n) => p.data[n])],
      );
    }
  });
}
