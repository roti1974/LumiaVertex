import type { PoolClient } from 'pg';
import type { Pool } from './pools.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs `fn` in a transaction with `app.company_id` set (transaction-local),
 * so row-level security limits every query to that company.
 * Commits on success, rolls back on throw.
 */
export async function withCompany<T>(
  pool: Pool,
  companyId: string,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  if (typeof companyId !== 'string' || !UUID_RE.test(companyId)) {
    throw new Error('invalid company id');
  }
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Rollback failed: the connection may still be inside the transaction with the
      // company set. Tell the pool to destroy it instead of reusing it.
      destroy = true;
    }
    throw e;
  } finally {
    client.release(destroy);
  }
}
