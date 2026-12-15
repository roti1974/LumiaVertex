import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DAILY_FAILURE_CAP,
  DAILY_SEND_CAP,
  issueEmailCode,
  verifyEmailCode,
} from '../../src/auth/emailCode.js';
import { hashPassword } from '../../src/auth/password.js';
import { createCompany } from '../../src/companies.js';
import { flushMail, makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let ip = 0;
const nextIp = () => `10.5.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;
let companyId: string;

beforeAll(async () => {
  env = await makeTestEnv();
  companyId = (await createCompany(env.pools.control, env.clock, { name: 'Acme' })).companyId;
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

async function mkUser() {
  const email = `${randomUUID()}@acme.test`;
  const r = await env.pools.control.query(
    `insert into users (company_id, email, role, password_hash) values ($1,$2,'member',$3) returning id`,
    [companyId, email, await hashPassword(PW)],
  );
  return { id: r.rows[0].id as string, email };
}
const issue = (u: string, purpose: 'login' | 'reset' = 'login') => issueEmailCode(env.pools.control, env.clock, u, purpose);
const verify = (u: string, code: string, purpose: 'login' | 'reset' = 'login') =>
  verifyEmailCode(env.pools.control, env.clock, u, purpose, code);
const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');
const post = (url: string, payload: unknown) =>
  env.app.inject({ method: 'POST', url, remoteAddress: nextIp(), payload: payload as object });
const mailTo = async (email: string) => {
  await flushMail(env.mailer);
  return env.mailer.sent.filter((m) => m.to === email);
};

describe('per-account daily caps (emailCode)', () => {
  it('caps are 10 sends and 20 failed checks', () => {
    expect(DAILY_SEND_CAP).toBe(10);
    expect(DAILY_FAILURE_CAP).toBe(20);
  });

  it('the 11th send in a rolling 24 h is refused, per purpose, and allowed again once the window passes', async () => {
    const u = await mkUser();
    for (let i = 0; i < 10; i++) {
      expect(await issue(u.id), `send ${i + 1}`).toHaveProperty('code');
      env.clock.advance(6 * MIN); // stay under the 3 per 15 minutes limit
    }
    expect(await issue(u.id)).toMatchObject({ error: 'flow_locked' });
    expect(await issue(u.id, 'reset')).toHaveProperty('code'); // other purpose unaffected
    env.clock.advance(DAY - 60 * MIN + MIN); // first send now older than 24 h
    expect(await issue(u.id)).toHaveProperty('code');
  });

  it('after 20 failed checks the flow is locked: the right code fails and no code is sent', async () => {
    const u = await mkUser();
    let code = '';
    for (let fails = 0; fails < 20; ) {
      const r = await issue(u.id);
      code = (r as { code: string }).code;
      for (let i = 0; i < 5 && fails < 20; i++, fails++) expect(await verify(u.id, wrongFor(code))).toBe('invalid');
      env.clock.advance(6 * MIN);
    }
    const r = await issue(u.id);
    expect(r).toMatchObject({ error: 'flow_locked' });
    // a still-unused earlier code no longer works either
    expect(await verify(u.id, code)).toBe('locked');
    expect(await issue(u.id, 'reset')).toHaveProperty('code');
    env.clock.advance(DAY);
    const fresh = (await issue(u.id)) as { code: string };
    expect(await verify(u.id, fresh.code)).toBe('ok');
  });
});

describe('per-account daily caps (routes)', () => {
  it('login: after 10 code sends, login still answers the same, sends no code and emails one notice', async () => {
    const u = await mkUser();
    for (let i = 0; i < 10; i++) {
      const r = await post('/auth/login', { email: u.email, password: PW });
      expect(r.json().step).toBe('code');
      env.clock.advance(6 * MIN);
    }
    expect(await mailTo(u.email)).toHaveLength(10);
    for (let i = 0; i < 3; i++) {
      const r = await post('/auth/login', { email: u.email, password: PW });
      expect(r.statusCode).toBe(200);
      expect(Object.keys(r.json()).sort()).toEqual(['pendingId', 'step']);
      expect(r.json().step).toBe('code');
      env.clock.advance(6 * MIN);
    }
    const mails = await mailTo(u.email);
    expect(mails).toHaveLength(11);
    expect(mails[10]!.subject).toMatch(/paused/i);
    expect(mails[10]!.text).not.toMatch(/\b\d{6}\b/);
  });

  it('login: 20 wrong codes lock the code flow; the right code then fails generically; one notice', async () => {
    const u = await mkUser();
    let fails = 0;
    let last: { pendingId: string; code: string } | null = null;
    while (fails < 20) {
      const b = (await post('/auth/login', { email: u.email, password: PW })).json();
      const m = (await mailTo(u.email)).at(-1)!;
      const code = /\b(\d{6})\b/.exec(m.text)![1]!;
      last = { pendingId: b.pendingId, code };
      for (let i = 0; i < 5 && fails < 20; i++, fails++) {
        expect((await post('/auth/verify', { pendingId: b.pendingId, code: wrongFor(code) })).statusCode).toBe(401);
      }
      env.clock.advance(6 * MIN);
    }
    const r = await post('/auth/verify', { pendingId: last!.pendingId, code: last!.code });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ error: 'invalid_credentials' });
    const notices = (await mailTo(u.email)).filter((m) => /paused/i.test(m.subject));
    expect(notices).toHaveLength(1);
  });

  it('reset: after 10 sends, reset/start stays 200 { ok: true }, sends no code, one notice', async () => {
    const u = await mkUser();
    for (let i = 0; i < 13; i++) {
      const r = await post('/auth/reset/start', { email: u.email });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ ok: true });
      env.clock.advance(6 * MIN);
    }
    const mails = await mailTo(u.email);
    expect(mails.filter((m) => /reset code/i.test(m.subject))).toHaveLength(10);
    expect(mails.filter((m) => /paused/i.test(m.subject))).toHaveLength(1);
  });
});
