import type { Clock } from './clock.js';
import type { Pool } from './db/pools.js';

/** Creates a company and its built-in support user in one transaction. */
export async function createCompany(
  db: Pool,
  clock: Clock,
  p: { name: string },
): Promise<{ companyId: string; supportUserId: string }> {
  const now = clock.now();
  const client = await db.connect();
  try {
    await client.query('begin');
    const c = await client.query<{ id: string }>(
      'insert into companies (name, created_at) values ($1, $2) returning id',
      [p.name, now],
    );
    const companyId = c.rows[0]!.id;
    const u = await client.query<{ id: string }>(
      `insert into users (company_id, email, role, password_hash, created_at)
       values ($1, $2, 'support', null, $3) returning id`,
      [companyId, `support+${companyId}@vertexlumia.invalid`, now],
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
