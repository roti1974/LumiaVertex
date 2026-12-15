import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { roleUrl } from '../../src/config.js';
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

async function addCard(company: string, title: string, rowCompany = company) {
  await withCompany(env.pools.data, company, (c) =>
    c.query('insert into cards (company_id, title) values ($1, $2)', [rowCompany, title]),
  );
}

describe('withCompany', () => {
  it('reads only own company', async () => {
    await addCard(A, 'a-card');
    await addCard(B, 'b-card');
    const rows = await withCompany(env.pools.data, A, async (c) => (await c.query('select * from cards')).rows);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('a-card');
    expect(rows[0].company_id).toBe(A);
  });

  it('insert for another company is refused', async () => {
    await expect(addCard(A, 'sneaky', B)).rejects.toThrow(/row-level security/);
  });

  it('no company set returns nothing', async () => {
    const r = await env.pools.data.query('select * from cards');
    expect(r.rows).toHaveLength(0);
  });

  it('setting does not leak across pooled connections', async () => {
    const pool = new pg.Pool({
      connectionString: roleUrl(env.cfg, 'app_data', env.cfg.appDataPassword, env.cfg.dataDb),
      max: 1,
    });
    try {
      await expect(
        withCompany(pool, A, async (c) => {
          const inside = await c.query('select * from cards');
          expect(inside.rows.length).toBeGreaterThan(0);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      const r = await pool.query('select * from cards');
      expect(r.rows).toHaveLength(0);
    } finally {
      await pool.end();
    }
  });

  it('bad company id rejected', async () => {
    await expect(withCompany(env.pools.data, 'x', async () => 1)).rejects.toThrow('invalid company id');
  });

  it('destroys the connection when ROLLBACK fails', async () => {
    const real = new pg.Pool({
      connectionString: roleUrl(env.cfg, 'app_data', env.cfg.appDataPassword, env.cfg.dataDb),
      max: 1,
    });
    const releaseArgs: unknown[] = [];
    const wrapped = {
      connect: async () => {
        const client = await real.connect();
        const q = client.query.bind(client) as (...a: unknown[]) => unknown;
        (client as unknown as { query: unknown }).query = (...a: unknown[]) =>
          a[0] === 'ROLLBACK' ? Promise.reject(new Error('rollback failed')) : q(...a);
        const rel = client.release.bind(client);
        client.release = ((err?: boolean | Error) => {
          releaseArgs.push(err);
          rel(err);
        }) as typeof client.release;
        return client;
      },
    } as unknown as pg.Pool;
    try {
      await expect(
        withCompany(wrapped, A, async () => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(releaseArgs).toHaveLength(1);
      expect(releaseArgs[0]).toBeTruthy();
      const r = await real.query('select * from cards');
      expect(r.rows).toHaveLength(0);
    } finally {
      await real.end();
    }
  });
});
