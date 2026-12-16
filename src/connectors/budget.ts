import type { PoolClient } from 'pg';
import { ConnectorError } from './http.js';

const MINUTE_MS = 60_000;

/**
 * Counts one request against the connection's per-minute and per-day budget, or throws over_budget
 * without counting. `c` must be inside withCompany (a transaction). Days are UTC.
 */
export async function takeBudget(
  c: PoolClient,
  p: { companyId: string; kind: string; perMinute: number; perDay: number; now: Date },
): Promise<void> {
  const minute = new Date(Math.floor(p.now.getTime() / MINUTE_MS) * MINUTE_MS);
  const day = new Date(Date.UTC(p.now.getUTCFullYear(), p.now.getUTCMonth(), p.now.getUTCDate()));
  await c.query('savepoint budget');
  for (const [bucket, start, limit] of [
    ['minute', minute, p.perMinute],
    ['day', day, p.perDay],
  ] as const) {
    const r = await c.query(
      `insert into connection_usage (company_id, kind, bucket, bucket_start, used) values ($1, $2, $3, $4, 1)
       on conflict (company_id, kind, bucket, bucket_start)
         do update set used = connection_usage.used + 1 where connection_usage.used < $5
       returning used`,
      [p.companyId, p.kind, bucket, start, limit],
    );
    if (r.rowCount === 0) {
      await c.query('rollback to savepoint budget');
      throw new ConnectorError('over_budget');
    }
  }
  await c.query('release savepoint budget');
  // Keep the table small: minute buckets older than a day are not needed.
  await c.query(`delete from connection_usage where bucket = 'minute' and bucket_start < $1 and company_id = $2`, [
    new Date(p.now.getTime() - 24 * 60 * MINUTE_MS),
    p.companyId,
  ]);
}

export async function usageToday(c: PoolClient, companyId: string, kind: string, now: Date): Promise<number> {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const r = await c.query<{ used: number }>(
    `select used from connection_usage where company_id = $1 and kind = $2 and bucket = 'day' and bucket_start = $3`,
    [companyId, kind, day],
  );
  return r.rows[0]?.used ?? 0;
}
