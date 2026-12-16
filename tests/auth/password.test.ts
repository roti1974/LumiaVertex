import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../../src/auth/password.js';

describe('password hashing', () => {
  it('produces an argon2id hash', async () => {
    expect(await hashPassword('a-long-unusual-phrase')).toMatch(/^\$argon2id\$/);
  });
  it('verifies right and rejects wrong', async () => {
    const h = await hashPassword('a-long-unusual-phrase');
    expect(await verifyPassword(h, 'a-long-unusual-phrase')).toBe(true);
    expect(await verifyPassword(h, 'another-long-phrase')).toBe(false);
  });
  it('returns false for a malformed hash', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever-long-pw')).toBe(false);
  });
});

describe('password policy', () => {
  it('rejects short passwords', () => {
    expect(checkPasswordPolicy('short')).toEqual({ ok: false, reason: 'too_short' });
    expect(checkPasswordPolicy('elevenchars')).toEqual({ ok: false, reason: 'too_short' });
  });
  it('rejects a list word padded with trailing digits', () => {
    expect(checkPasswordPolicy('dragon20242024')).toEqual({ ok: false, reason: 'common' });
  });
  it('rejects common passwords case-insensitively', () => {
    expect(checkPasswordPolicy('password1234')).toEqual({ ok: false, reason: 'common' });
    expect(checkPasswordPolicy('PassWord1234')).toEqual({ ok: false, reason: 'common' });
  });
  it('accepts an uncommon 12+ character password', () => {
    expect(checkPasswordPolicy('violet-anchor-lantern-42')).toEqual({ ok: true });
    expect(checkPasswordPolicy('exactly12chr')).toEqual({ ok: true });
  });
});
