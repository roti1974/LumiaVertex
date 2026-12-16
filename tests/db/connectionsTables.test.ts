import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCompany } from '../../src/companies.js';
import { withCompany } from '../../src/db/withCompany.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const A = randomUUID();
const B = randomUUID();

beforeAll(async () => {
  env = await makeTestEnv();
});
afterAll(async () => {
  await env.close();
});

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

describe('connection tables', () => {
  it('row-level security keeps every connection table to its company', async () => {
    for (const t of ['connections', 'connection_events', 'connection_usage', 'system_profiles', 'field_masks', 'oauth_pending']) {
      const r = await env.pools.data.query(`select relrowsecurity, relforcerowsecurity from pg_class where relname = $1`, [t]);
      expect(r.rows[0], t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
    await withCompany(env.pools.data, A, (c) => c.query(`insert into connections (company_id, kind) values ($1, 'hubspot')`, [A]));
    const seenByB = await withCompany(env.pools.data, B, async (c) => (await c.query('select * from connections')).rows);
    expect(seenByB).toHaveLength(0);
    const noCompany = await env.pools.data.query('select * from connections');
    expect(noCompany.rows).toHaveLength(0);
    const sneak = await codeOf(
      withCompany(env.pools.data, B, (c) => c.query(`insert into connections (company_id, kind) values ($1, 'salesforce')`, [A])),
    );
    expect(sneak).toBe('42501');
  });

  it('connection history is append-only for the app', async () => {
    await withCompany(env.pools.data, A, (c) =>
      c.query(`insert into connection_events (company_id, kind, action) values ($1, 'hubspot', 'saved')`, [A]),
    );
    expect(await codeOf(withCompany(env.pools.data, A, (c) => c.query(`update connection_events set action = 'x'`)))).toBe('42501');
    expect(await codeOf(withCompany(env.pools.data, A, (c) => c.query(`delete from connection_events`)))).toBe('42501');
  });

  it('the app can ask for an approval but never approve one; the console can', async () => {
    const { companyId } = await createCompany(env.pools.consoleControl, env.clock, { name: 'Acme' });
    const r = await env.pools.control.query(
      `insert into connection_approvals (company_id, address, requested_at) values ($1, 'https://mcp.acme.test/', now()) returning id`,
      [companyId],
    );
    const id = r.rows[0].id;
    expect(await codeOf(env.pools.control.query(`update connection_approvals set status = 'approved' where id = $1`, [id]))).toBe('P0001');
    expect(await codeOf(env.pools.control.query(`update connection_approvals set decided_by = null where id = $1`, [id]))).toBe('42501');
    await env.pools.consoleControl.query(`update connection_approvals set status = 'rejected', decided_at = now() where id = $1`, [id]);
    await env.pools.control.query(`update connection_approvals set status = 'pending' where id = $1`, [id]);
    expect(await codeOf(env.pools.consoleControl.query(`delete from connection_approvals`))).toBe('42501');
    expect(await codeOf(env.pools.consoleControl.query(`insert into connection_approvals (company_id, address, requested_at) values ($1, 'x', now())`, [companyId]))).toBe('42501');
  });
});
