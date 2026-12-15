import type { PoolClient } from 'pg';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { revokeUserSessions } from './sessions.js';

type Q = Pick<PoolClient, 'query'>;

/**
 * Clears a user's authenticator: secret, enabled flag, replay step, failure count and lock.
 * Touches only the TOTP columns (console_role holds column-level UPDATE on exactly these).
 * Returns the user's company id, or undefined when no such user.
 */
export async function clearTotp(q: Q, userId: string): Promise<{ companyId: string | null } | undefined> {
  const r = await q.query<{ company_id: string | null }>(
    `update users set totp_secret = null, totp_enabled = false, totp_last_step = null,
       totp_failures = 0, totp_locked_until = null
     where id = $1 returning company_id`,
    [userId],
  );
  return r.rows[0] ? { companyId: r.rows[0].company_id } : undefined;
}

export async function inTransaction<T>(db: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Break-glass: resets the authenticator of the super admin with this email, using the admin
 * (migration) database role. Ends their sessions and writes an audit row with no actor.
 * Returns false when no active super admin has that email.
 */
export async function breakGlassResetSuperAdminTotp(adminDb: Pool, clock: Clock, email: string): Promise<boolean> {
  return inTransaction(adminDb, async (c) => {
    const u = await c.query<{ id: string }>(
      `select id from users where lower(email) = $1 and role = 'super_admin' and status = 'active' for update`,
      [email.trim().toLowerCase()],
    );
    const id = u.rows[0]?.id;
    if (!id) return false;
    await clearTotp(c, id);
    await revokeUserSessions(c, id);
    await c.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values (null, null, 'totp_reset', $1, $2)`,
      [JSON.stringify({ userId: id, via: 'break_glass' }), clock.now()],
    );
    return true;
  });
}
