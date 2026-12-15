import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { roleUrl } from '../../src/config.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;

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

describe('database roles', () => {
  it('app_data cannot bypass RLS', async () => {
    const r = await env.pools.data.query(
      'select rolbypassrls from pg_roles where rolname = current_user',
    );
    expect(r.rows[0].rolbypassrls).toBe(false);
  });

  it('app_data does not own the data tables and RLS is forced', async () => {
    const r = await env.pools.data.query(
      `select c.relowner::regrole::text as owner, c.relrowsecurity, c.relforcerowsecurity
         from pg_class c where c.relname = 'cards'`,
    );
    expect(r.rows[0].owner).not.toBe('app_data');
    expect(r.rows[0].relrowsecurity).toBe(true);
    expect(r.rows[0].relforcerowsecurity).toBe(true);
  });

  it('console role has no privileges on data tables', async () => {
    const code = await codeOf(
      (async () => {
        const c = new pg.Client({ connectionString: roleUrl(env.cfg, 'console_role', env.cfg.consoleRolePassword, env.cfg.dataDb) });
        try {
          await c.connect();
          await c.query('select * from cards');
        } finally {
          await c.end().catch(() => undefined);
        }
      })(),
    );
    expect(code).toBe('42501');
  });

  it('audit tables are append-only', async () => {
    const upd = await codeOf(env.pools.control.query("update login_events set outcome = 'x'"));
    const del = await codeOf(env.pools.control.query('delete from login_events'));
    const updAudit = await codeOf(env.pools.control.query("update audit_events set action = 'x'"));
    const delAudit = await codeOf(env.pools.control.query('delete from audit_events'));
    expect([upd, del, updAudit, delAudit]).toEqual(['42501', '42501', '42501', '42501']);
  });

  it('cards are isolated by company setting', async () => {
    const client = await env.pools.data.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.company_id', '11111111-1111-1111-1111-111111111111', true)");
      await client.query(
        "insert into cards (company_id, title) values ('11111111-1111-1111-1111-111111111111', 'a')",
      );
      const wrong = await codeOf(
        client.query(
          "insert into cards (company_id, title) values ('22222222-2222-2222-2222-222222222222', 'b')",
        ),
      );
      expect(wrong).toBe('42501');
      await client.query('rollback');
    } finally {
      client.release();
    }
    const none = await env.pools.data.query('select * from cards');
    expect(none.rows).toEqual([]);
  });
});
