import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';

/** Hook for the authenticator-app second factor. Task 7 provides the real check. */
export async function verifyTotpForUser(
  _db: Pool,
  _clock: Clock,
  _userId: string,
  _code: string,
): Promise<boolean> {
  return false;
}
