import type { Clock } from './clock.js';
import type { Config } from './config.js';
import type { Pool } from './db/pools.js';
import { createInvite } from './routes/invites.js';

/** Idempotent: returns the one-time invite link, or null when a super admin or pending invite exists. */
export async function seedSuperAdmin(deps: { db: Pool; clock: Clock; config: Config }): Promise<string | null> {
  const { db, clock, config } = deps;
  if (!config.superAdminEmail) throw new Error('SUPER_ADMIN_EMAIL is not set');
  const client = await db.connect();
  try {
    // Serialise concurrent runs.
    await client.query('select pg_advisory_lock(8675309)');
    const exists = await db.query(
      `select 1 from users where role = 'super_admin' and status = 'active'
       union all
       select 1 from invitations where role = 'super_admin' and used_at is null and expires_at > $1`,
      [clock.now()],
    );
    if (exists.rowCount) return null;
    const { link } = await createInvite(db, clock, {
      companyId: null,
      email: config.superAdminEmail,
      role: 'super_admin',
      invitedBy: null,
      baseUrl: config.appBaseUrl,
    });
    return link;
  } finally {
    await client.query('select pg_advisory_unlock(8675309)').catch(() => undefined);
    client.release();
  }
}
