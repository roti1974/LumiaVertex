import { describe, expect, it } from 'vitest';
import { defaultMode } from '../../src/connections/masking.js';

const f = (name: string, type = 'string', freeText = false) => ({ name, type, freeText });

describe('default masking', () => {
  it('masks names, ids, users, emails and phones', () => {
    for (const x of [f('firstname'), f('LastName'), f('Name'), f('email', 'text'), f('Email', 'email'), f('mobilephone'), f('Phone', 'phone'), f('hs_object_id'), f('Id', 'id'), f('OwnerId', 'reference'), f('hubspot_owner_id')])
      expect(defaultMode(x), x.name).toBe('masked');
  });
  it('leaves addresses and business fields unmasked', () => {
    for (const x of [f('BillingCity'), f('address'), f('zip'), f('country'), f('dealstage'), f('amount', 'currency'), f('CloseDate', 'date'), f('Status'), f('num_associated_deals'), f('Paid', 'boolean')])
      expect(defaultMode(x), x.name).toBe('unmasked');
  });
  it('excludes free text', () => {
    expect(defaultMode(f('Description', 'textarea', true))).toBe('excluded');
  });
});
