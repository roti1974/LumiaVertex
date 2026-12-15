import argon2 from 'argon2';
import { readFileSync } from 'node:fs';

export const MIN_PASSWORD_LENGTH = 12;

// Source of the list: danielmiessler/SecLists (MIT licence), see file header.
const common: ReadonlySet<string> = new Set(
  readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l !== '' && !l.startsWith('#')),
);

/** Pinned so a library default change cannot silently weaken new hashes. */
export const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 } as const;

export async function hashPassword(pw: string): Promise<string> {
  return argon2.hash(pw, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, pw: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, pw);
  } catch {
    return false;
  }
}

export type PasswordPolicyResult = { ok: true } | { ok: false; reason: 'too_short' | 'common' };

export function checkPasswordPolicy(pw: string): PasswordPolicyResult {
  if ([...pw].length < MIN_PASSWORD_LENGTH) return { ok: false, reason: 'too_short' };
  const lower = pw.toLowerCase();
  // The list holds almost nothing of 12+ characters, so also reject a list
  // word padded with trailing digits (e.g. "password1234").
  const base = lower.replace(/\d+$/, '');
  if (common.has(lower) || (base !== '' && common.has(base))) return { ok: false, reason: 'common' };
  return { ok: true };
}
