/**
 * Break-glass: resets a super admin's authenticator app when they have lost it.
 * Connects with the admin (migration) database credentials, not the application roles.
 *
 *   npx tsx scripts/reset-super-admin-totp.ts owner@example.com
 *
 * Clears the authenticator, ends their sessions and writes an audit row. On next sign-in
 * (password) they must set up a new authenticator before getting a session.
 */
import pg from 'pg';
import { breakGlassResetSuperAdminTotp } from '../src/auth/totpReset.js';
import { systemClock } from '../src/clock.js';
import { adminUrl, assertAdminCredentials, loadConfig } from '../src/config.js';

const email = process.argv[2];
if (!email) {
  console.error('usage: tsx scripts/reset-super-admin-totp.ts <super-admin-email>');
  process.exit(2);
}
const cfg = loadConfig();
assertAdminCredentials(cfg);
const pool = new pg.Pool({ connectionString: adminUrl(cfg, cfg.controlDb) });
try {
  const ok = await breakGlassResetSuperAdminTotp(pool, systemClock, email);
  if (!ok) {
    console.error('No active super admin with that email; nothing changed.');
    process.exitCode = 1;
  } else {
    console.log('Authenticator reset and sessions ended. The super admin must set up a new authenticator at next sign-in.');
  }
} finally {
  await pool.end();
}
