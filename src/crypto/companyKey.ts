import { hkdfSync } from 'node:crypto';
import { decryptSecret, encryptSecret } from './gcm.js';

/**
 * Each company's connection secrets are encrypted with its own key, derived from the master
 * CONNECTOR_ENC_KEY and the company id (HKDF-SHA256). A secret stored for one company cannot be
 * decrypted with another company's key. Production should move the master key to KMS.
 */
export function companyKey(masterB64: string, companyId: string): string {
  const master = Buffer.from(masterB64, 'base64');
  if (master.length !== 32) throw new Error('connector key must be 32 bytes');
  return Buffer.from(hkdfSync('sha256', master, Buffer.from(companyId, 'utf8'), 'vl-connector-v1', 32)).toString('base64');
}

export const encryptForCompany = (secret: string, masterB64: string, companyId: string): string =>
  encryptSecret(secret, companyKey(masterB64, companyId));

export const decryptForCompany = (stored: string, masterB64: string, companyId: string): string =>
  decryptSecret(stored, companyKey(masterB64, companyId));
