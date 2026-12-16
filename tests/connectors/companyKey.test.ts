import { describe, expect, it } from 'vitest';
import { companyKey, decryptForCompany, encryptForCompany } from '../../src/crypto/companyKey.js';

const MASTER = Buffer.alloc(32, 7).toString('base64');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('per-company connection keys', () => {
  it('gives each company a different 32-byte key', () => {
    const a = companyKey(MASTER, A);
    expect(Buffer.from(a, 'base64')).toHaveLength(32);
    expect(a).not.toBe(companyKey(MASTER, B));
    expect(a).toBe(companyKey(MASTER, A));
  });

  it('round-trips for the same company and fails for another company', () => {
    const stored = encryptForCompany('pat-secret-value', MASTER, A);
    expect(stored).not.toContain('pat-secret-value');
    expect(decryptForCompany(stored, MASTER, A)).toBe('pat-secret-value');
    expect(() => decryptForCompany(stored, MASTER, B)).toThrow();
  });

  it('rejects a master key of the wrong size', () => {
    expect(() => companyKey(Buffer.alloc(16).toString('base64'), A)).toThrow();
  });
});
