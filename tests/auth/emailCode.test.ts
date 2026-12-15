import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueEmailCode, verifyEmailCode } from '../../src/auth/emailCode.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;

beforeAll(async () => {
  env = await makeTestEnv();
});
afterAll(async () => {
  await env.close();
});

async function makeUser(): Promise<string> {
  const company = await env.pools.control.query(
    "insert into companies (name) values ('Acme') returning id",
  );
  const user = await env.pools.control.query(
    "insert into users (company_id, email, role) values ($1, $2, 'member') returning id",
    [company.rows[0].id, `${randomUUID()}@acme.test`],
  );
  return user.rows[0].id;
}

async function issue(userId: string, purpose: 'login' | 'reset' = 'login'): Promise<string> {
  const r = await issueEmailCode(env.pools.control, env.clock, userId, purpose);
  if ('error' in r) throw new Error(r.error);
  return r.code;
}

const verify = (userId: string, code: string, purpose: 'login' | 'reset' = 'login') =>
  verifyEmailCode(env.pools.control, env.clock, userId, purpose, code);

describe('email codes', () => {
  it('issues a 6 digit code and never stores it in plain', async () => {
    const u = await makeUser();
    const code = await issue(u);
    expect(code).toMatch(/^\d{6}$/);
    const rows = (await env.pools.control.query('select * from email_codes where user_id = $1', [u])).rows;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(code);
    expect(rows[0].salt).not.toBe('');
  });

  it('accepts the right code once', async () => {
    const u = await makeUser();
    const code = await issue(u);
    expect(await verify(u, code)).toBe('ok');
    expect(await verify(u, code)).toBe('invalid');
  });

  it('succeeds at most once under concurrent submissions', async () => {
    const u = await makeUser();
    const code = await issue(u);
    const results = await Promise.all(Array.from({ length: 6 }, () => verify(u, code)));
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
  });

  it('expires after 10 minutes', async () => {
    const u = await makeUser();
    const code = await issue(u);
    env.clock.advance(10 * 60 * 1000 + 1000);
    expect(await verify(u, code)).toBe('expired');
  });

  it('is still valid just inside 10 minutes', async () => {
    const u = await makeUser();
    const code = await issue(u);
    env.clock.advance(10 * 60 * 1000 - 1000);
    expect(await verify(u, code)).toBe('ok');
  });

  it('locks after 5 wrong attempts, even for the correct code', async () => {
    const u = await makeUser();
    const code = await issue(u);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect(await verify(u, wrong)).toBe('invalid');
    expect(await verify(u, code)).toBe('locked');
    expect(await verify(u, code)).toBe('locked');
  });

  it('a new code clears the lock', async () => {
    const u = await makeUser();
    const code = await issue(u);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await verify(u, wrong);
    const fresh = await issue(u);
    expect(await verify(u, fresh)).toBe('ok');
  });

  it('limits to 3 sends per 15 minutes, then allows again', async () => {
    const u = await makeUser();
    await issue(u);
    await issue(u);
    await issue(u);
    expect(await issueEmailCode(env.pools.control, env.clock, u, 'login')).toEqual({ error: 'too_many_sends' });
    env.clock.advance(15 * 60 * 1000 + 1000);
    expect(await issueEmailCode(env.pools.control, env.clock, u, 'login')).toHaveProperty('code');
  });

  it('send cap is per purpose: reset sends do not use up the login budget', async () => {
    const u = await makeUser();
    await issue(u, 'reset');
    await issue(u, 'reset');
    await issue(u, 'reset');
    expect(await issueEmailCode(env.pools.control, env.clock, u, 'reset')).toEqual({ error: 'too_many_sends' });
    expect(await issueEmailCode(env.pools.control, env.clock, u, 'login')).toHaveProperty('code');
  });

  it('a new code invalidates the previous one', async () => {
    const u = await makeUser();
    const first = await issue(u);
    const second = await issue(u);
    if (first !== second) expect(await verify(u, first)).toBe('invalid');
    expect(await verify(u, second)).toBe('ok');
  });

  it('keeps purposes separate', async () => {
    const u = await makeUser();
    const login = await issue(u, 'login');
    const reset = await issue(u, 'reset');
    expect(await verify(u, login, 'login')).toBe('ok');
    expect(await verify(u, reset, 'reset')).toBe('ok');
  });

  it('rejects when no code was issued', async () => {
    expect(await verify(await makeUser(), '123456')).toBe('invalid');
  });
});
