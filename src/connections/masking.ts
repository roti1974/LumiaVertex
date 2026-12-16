import type { ProfileField } from '../connectors/types.js';
import { words } from '../connectors/writeLike.js';

export type MaskMode = 'masked' | 'unmasked' | 'excluded';
export const MASK_MODES: readonly MaskMode[] = ['masked', 'unmasked', 'excluded'];

const MASKED_TYPES = new Set(['email', 'phone', 'phonenumber', 'id', 'reference']);
const MASKED_WORDS = new Set(['email', 'phone', 'mobile', 'fax', 'owner', 'user', 'username', 'id', 'ip', 'linkedin', 'twitter']);
const ADDRESS_WORDS = new Set(['street', 'city', 'zip', 'postal', 'postalcode', 'country', 'state', 'address', 'region']);

/**
 * Default per design §15: names, IDs, user names, emails and phones masked; addresses and business
 * fields (stages, dates, amounts, statuses, counts) not; free text excluded until a company admin allows it.
 */
export function defaultMode(f: Pick<ProfileField, 'name' | 'type' | 'freeText'>): MaskMode {
  if (f.freeText) return 'excluded';
  const ws = words(f.name);
  const lower = f.name.toLowerCase();
  if (ws.some((w) => ADDRESS_WORDS.has(w))) return 'unmasked';
  if (MASKED_TYPES.has(f.type.toLowerCase())) return 'masked';
  if (ws.some((w) => MASKED_WORDS.has(w)) || lower.includes('name') || lower.includes('email') || lower.includes('phone')) {
    return 'masked';
  }
  return 'unmasked';
}
