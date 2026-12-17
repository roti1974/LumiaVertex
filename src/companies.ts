import type { Clock } from './clock.js';
import type { Pool } from './db/pools.js';
import { GENERAL_DEFAULT_SET } from './cards/defaultSets.js';

/** Creates a company, its built-in support user and its starting-card snapshot in one transaction. */
export async function createCompany(
  db: Pool,
  clock: Clock,
  p: { name: string; defaultCardSetId?: string },
): Promise<{ companyId: string; supportUserId: string }> {
  const now = clock.now();
  const setId = p.defaultCardSetId ?? GENERAL_DEFAULT_SET;
  const client = await db.connect();
  try {
    await client.query('begin');
    const c = await client.query<{ id: string }>(
      'insert into companies (name, created_at, default_card_set_id) values ($1, $2, $3) returning id',
      [p.name, now, setId],
    );
    const companyId = c.rows[0]!.id;
    // console_role cannot insert users; this function can only create the support user.
    const u = await client.query<{ id: string }>('select create_support_user($1, $2) as id', [companyId, now]);
    await client.query(
      `insert into usage_limits (company_id, tokens_per_day, tokens_per_week, tokens_per_month, max_rows_per_query)
       select $1, tokens_per_day, tokens_per_week, tokens_per_month, max_rows_per_query from default_limits`,
      [companyId],
    );
    // Snapshot of the default card set at this moment; later edits to the set never reach this company.
    await client.query(
      `insert into company_card_seed (company_id, cards, created_at)
       select $1, coalesce(jsonb_agg((fields - 'domain') || jsonb_build_object('position', position) order by position, id), '[]'::jsonb), $2
       from default_cards where set_id = $3`,
      [companyId, now, setId],
    );
    await client.query('commit');
    return { companyId, supportUserId: u.rows[0]!.id };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
