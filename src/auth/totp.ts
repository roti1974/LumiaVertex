import { timingSafeEqual } from 'node:crypto';
import { generateSecret, generateSync, generateURI } from 'otplib';
import type { Clock } from '../clock.js';
import { decryptSecret, encryptSecret } from '../crypto/gcm.js';
import type { Pool } from '../db/pools.js';

const PERIOD_S = 30;
const DIGITS = 6;
const ISSUER = 'VertexLumia';
export const TOTP_FAILURE_CAP = 5;
export const TOTP_LOCK_MS = 15 * 60_000;

export { decryptSecret, encryptSecret };

export class TotpDecryptError extends Error {
  constructor() {
    super('stored TOTP secret could not be decrypted');
  }
}

export const generateTotpSecret = (): string => generateSecret();

export const totpUri = (secret: string, email: string): string =>
  generateURI({ issuer: ISSUER, label: email, secret, algorithm: 'sha1', digits: DIGITS, period: PERIOD_S });

const stepAt = (clock: Clock): number => Math.floor(clock.now().getTime() / 1000 / PERIOD_S);

const codeForStep = (secret: string, step: number): string =>
  generateSync({ secret, algorithm: 'sha1', digits: DIGITS, period: PERIOD_S, epoch: step * PERIOD_S });

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The time-step whose code matches (current step, one before or one after), or null. */
export function matchTotpStep(secret: string, code: string, clock: Clock): number | null {
  const now = stepAt(clock);
  let hit: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    if (safeEq(codeForStep(secret, step), code) && hit === null) hit = step;
  }
  return hit;
}

export const verifyTotp = (secret: string, code: string, clock: Clock): boolean =>
  matchTotpStep(secret, code, clock) !== null;

/** Stores a fresh encrypted secret (enabled stays false until confirmed) and returns it for the setup URI. */
export async function storeNewSecret(db: Pool, userId: string, keyB64: string): Promise<string | null> {
  const secret = generateTotpSecret();
  const r = await db.query(
    `update users set totp_secret = $2, totp_last_step = null, totp_failures = 0, totp_locked_until = null
     where id = $1 and not totp_enabled returning id`,
    [userId, encryptSecret(secret, keyB64)],
  );
  return r.rowCount ? secret : null;
}

/** Enables TOTP only if the secret is still exactly the one that was verified and not yet enabled. */
export async function enableTotpIfUnchanged(db: Pool, userId: string, verifiedCipher: string): Promise<boolean> {
  const r = await db.query(
    'update users set totp_enabled = true where id = $1 and not totp_enabled and totp_secret = $2 returning id',
    [userId, verifiedCipher],
  );
  return !!r.rowCount;
}

/**
 * Checks a code against the user's stored secret. Accepts each time-step at most once per user
 * (atomic UPDATE ... WHERE last_step < step) and enforces the per-user failure cap:
 * 5 consecutive failures lock TOTP verification for 15 minutes; success resets the counter.
 * Works whether or not totp_enabled is set so enrolment confirmation shares the same protections.
 */
export async function verifyTotpForUser(
  db: Pool,
  clock: Clock,
  userId: string,
  code: string,
  keyB64: string,
): Promise<boolean> {
  return (await verifyTotpReturningCipher(db, clock, userId, code, keyB64)) !== null;
}

/** Same as verifyTotpForUser; on success returns the stored ciphertext the code was verified against. */
export async function verifyTotpReturningCipher(
  db: Pool,
  clock: Clock,
  userId: string,
  code: string,
  keyB64: string,
): Promise<string | null> {
  const now = clock.now();
  const r = await db.query<{ totp_secret: string | null; totp_locked_until: Date | null }>(
    'select totp_secret, totp_locked_until from users where id = $1',
    [userId],
  );
  const u = r.rows[0];
  if (!u?.totp_secret) return null;
  if (u.totp_locked_until && new Date(u.totp_locked_until).getTime() > now.getTime()) return null;

  // A secret that cannot be decrypted (wrong or rotated key, corrupt row) is a server fault, not a
  // wrong code: log it (never the secret) and fail the request rather than counting a user failure.
  let plain: string;
  try {
    plain = decryptSecret(u.totp_secret, keyB64);
  } catch (err) {
    console.error(`totp: stored secret for user ${userId} could not be decrypted: ${(err as Error).message}`);
    throw new TotpDecryptError();
  }
  const step = matchTotpStep(plain, code, clock);
  if (step !== null) {
    const ok = await db.query(
      `update users set totp_last_step = $2, totp_failures = 0, totp_locked_until = null
       where id = $1 and totp_secret = $4 and (totp_last_step is null or totp_last_step < $2)
         and (totp_locked_until is null or totp_locked_until <= $3)
       returning id`,
      [userId, step, now, u.totp_secret],
    );
    if (ok.rowCount) return u.totp_secret;
  }
  await db.query(
    `update users set
       totp_failures = case when totp_failures + 1 >= $2 then 0 else totp_failures + 1 end,
       totp_locked_until = case when totp_failures + 1 >= $2 then $3::timestamptz else totp_locked_until end
     where id = $1`,
    [userId, TOTP_FAILURE_CAP, new Date(now.getTime() + TOTP_LOCK_MS)],
  );
  return null;
}
