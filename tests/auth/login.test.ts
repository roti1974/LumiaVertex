import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { CSRF_HEADER, SESSION_COOKIE } from '../../src/auth/sessions.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const MIN = 60_000;
const PW = 'correct horse battery staple';
let pwHash: string;
let companyId: string;
let ipCounter = 0;
const nextIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

beforeAll(async () => {
  env = await makeTestEnv();
  pwHash = await hashPassword(PW);
  companyId = (await env.pools.control.query("insert into companies (name) values ('Acme') returning id")).rows[0].id;
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

async function makeUser(o: { email?: string; role?: string; status?: string; totp?: boolean } = {}) {
  const email = o.email ?? `${randomUUID()}@acme.test`;
  const r = await env.pools.control.query(
    `insert into users (company_id, email, role, status, password_hash, totp_enabled)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [o.role === 'super_admin' ? null : companyId, email, o.role ?? 'member', o.status ?? 'active', pwHash, o.totp ?? false],
  );
  return { id: r.rows[0].id as string, email };
}

const login = (email: string, password: string, ip = nextIp()) =>
  env.app.inject({ method: 'POST', url: '/auth/login', remoteAddress: ip, payload: { email, password } });
const verify = (pendingId: string, code: string, ip = nextIp()) =>
  env.app.inject({ method: 'POST', url: '/auth/verify', remoteAddress: ip, payload: { pendingId, code } });
const codeFrom = (to: string) => {
  const m = [...env.mailer.sent].reverse().find((x) => x.to === to);
  return /\b(\d{6})\b/.exec(m!.text)![1]!;
};
const events = async (email: string) =>
  (await env.pools.control.query('select outcome from login_events where email = $1 order by created_at, id', [email.toLowerCase()]))
    .rows.map((r) => r.outcome as string);

describe('login flow', () => {
  it('password then emailed code gives a session cookie and csrf token', async () => {
    const u = await makeUser();
    const r = await login(u.email, PW);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.step).toBe('code');
    expect(typeof body.pendingId).toBe('string');
    expect(env.mailer.sent.filter((m) => m.to === u.email)).toHaveLength(1);
    const v = await verify(body.pendingId, codeFrom(u.email));
    expect(v.statusCode).toBe(200);
    expect(typeof v.json().csrfToken).toBe('string');
    const c = v.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c.httpOnly).toBe(true);
    expect(c.secure).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(await events(u.email)).toEqual(['password_ok', 'code_ok']);
    // the pending login is single use
    const again = await verify(body.pendingId, codeFrom(u.email));
    expect(again.statusCode).toBe(401);
  });

  it('trims and lower-cases the email', async () => {
    const u = await makeUser({ email: 'owner@acme.test' });
    const r = await login(' Owner@Acme.test ', PW);
    expect(r.json().step).toBe('code');
    expect(env.mailer.sent.some((m) => m.to === u.email)).toBe(true);
  });

  it('unknown email: same body shape, no mail, and verify fails generically', async () => {
    const known = await makeUser();
    const a = (await login(known.email, 'wrong password here')).json();
    const before = env.mailer.sent.length;
    const r = await login('nobody@acme.test', PW);
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json()).sort()).toEqual(Object.keys(a).sort());
    expect(r.json().step).toBe('code');
    expect(env.mailer.sent.length).toBe(before);
    const v = await verify(r.json().pendingId, '123456');
    expect(v.statusCode).toBe(401);
    expect(v.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('wrong password: same shape as success, no mail, verify fails', async () => {
    const u = await makeUser();
    const r = await login(u.email, 'wrong password here');
    expect(r.statusCode).toBe(200);
    expect(r.json().step).toBe('code');
    expect(env.mailer.sent.filter((m) => m.to === u.email)).toHaveLength(0);
    expect((await verify(r.json().pendingId, '123456')).statusCode).toBe(401);
    expect(await events(u.email)).toEqual(['password_fail']);
  });

  it('removed user or suspended company: generic failure even with the right password', async () => {
    const removed = await makeUser({ status: 'removed' });
    const r = await login(removed.email, PW);
    expect(r.statusCode).toBe(200);
    expect(env.mailer.sent.filter((m) => m.to === removed.email)).toHaveLength(0);
    expect((await verify(r.json().pendingId, '123456')).statusCode).toBe(401);

    const sus = (await env.pools.control.query("insert into companies (name, status) values ('Globex', 'suspended') returning id")).rows[0].id;
    const email = `${randomUUID()}@globex.test`;
    await env.pools.control.query(
      "insert into users (company_id, email, role, password_hash) values ($1, $2, 'member', $3)",
      [sus, email, pwHash],
    );
    await login(email, PW);
    expect(env.mailer.sent.filter((m) => m.to === email)).toHaveLength(0);
  });

  it('validates bodies: malformed code is 400 and does not burn attempts', async () => {
    const u = await makeUser();
    const p = (await login(u.email, PW)).json().pendingId;
    for (let i = 0; i < 8; i++) expect((await verify(p, 'abc')).statusCode).toBe(400);
    expect((await verify(p, codeFrom(u.email))).statusCode).toBe(200);
    expect((await env.app.inject({ method: 'POST', url: '/auth/login', payload: { email: 1 } })).statusCode).toBe(400);
  });

  it('wrong code attempts are capped per pending login', async () => {
    const u = await makeUser();
    const p = (await login(u.email, PW)).json().pendingId;
    const code = codeFrom(u.email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 6; i++) expect((await verify(p, wrong)).statusCode).toBe(401);
    expect((await verify(p, code)).statusCode).toBe(401);
    expect((await events(u.email)).filter((e) => e === 'code_fail').length).toBeGreaterThan(0);
  });

  it('a pending login expires after 10 minutes', async () => {
    const u = await makeUser();
    const p = (await login(u.email, PW)).json().pendingId;
    const code = codeFrom(u.email);
    env.clock.advance(11 * MIN);
    expect((await verify(p, code)).statusCode).toBe(401);
  });

  it('10 wrong passwords lock the account for 15 minutes and email the user once', async () => {
    const u = await makeUser();
    for (let i = 0; i < 10; i++) await login(u.email, 'wrong password here');
    const lockMails = () => env.mailer.sent.filter((m) => m.to === u.email);
    expect(lockMails()).toHaveLength(1);
    expect(lockMails()[0]!.subject.toLowerCase()).toContain('locked');
    const r = await login(u.email, PW);
    expect(r.statusCode).toBe(200);
    expect(lockMails()).toHaveLength(1);
    expect((await verify(r.json().pendingId, '123456')).statusCode).toBe(401);
    await login(u.email, 'wrong password here');
    expect(lockMails()).toHaveLength(1);
    expect(await events(u.email)).toContain('locked');
    env.clock.advance(15 * MIN + 1000);
    const ok = await login(u.email, PW);
    expect(lockMails()).toHaveLength(2);
    const v = await verify(ok.json().pendingId, codeFrom(u.email));
    expect(v.statusCode).toBe(200);
    const row = (await env.pools.control.query('select failed_attempts, last_login_at from users where id = $1', [u.id])).rows[0];
    expect(row.failed_attempts).toBe(0);
    expect(row.last_login_at).not.toBeNull();
  });

  it('failures outside the 15 minute window do not accumulate; success resets the counter', async () => {
    const u = await makeUser();
    for (let i = 0; i < 6; i++) await login(u.email, 'wrong password here');
    env.clock.advance(16 * MIN);
    for (let i = 0; i < 6; i++) await login(u.email, 'wrong password here');
    const ok = await login(u.email, PW);
    expect(env.mailer.sent.filter((m) => m.to === u.email && /locked/i.test(m.subject))).toHaveLength(0);
    await verify(ok.json().pendingId, codeFrom(u.email));
    expect((await env.pools.control.query('select failed_attempts from users where id = $1', [u.id])).rows[0].failed_attempts).toBe(0);
  });

  it('21st login request in a minute from one IP is 429; the window slides', async () => {
    const ip = '192.0.2.77';
    for (let i = 0; i < 20; i++) expect((await login('nobody@acme.test', PW, ip)).statusCode).toBe(200);
    expect((await login('nobody@acme.test', PW, ip)).statusCode).toBe(429);
    expect((await login('nobody@acme.test', PW, '192.0.2.78')).statusCode).toBe(200);
    env.clock.advance(61_000);
    expect((await login('nobody@acme.test', PW, ip)).statusCode).toBe(200);
  });

  it('the limit cannot be bypassed by varying the query string', async () => {
    for (const path of ['/auth/login', '/auth/verify']) {
      const ip = path === '/auth/login' ? '192.0.2.150' : '192.0.2.151';
      const payload =
        path === '/auth/login'
          ? { email: 'nobody@acme.test', password: PW }
          : { pendingId: randomUUID(), code: '123456' };
      for (let i = 0; i < 20; i++) {
        const r = await env.app.inject({ method: 'POST', url: `${path}?n=${i}`, remoteAddress: ip, payload });
        expect(r.statusCode).not.toBe(429);
      }
      const r = await env.app.inject({ method: 'POST', url: `${path}?n=99`, remoteAddress: ip, payload });
      expect(r.statusCode).toBe(429);
    }
  });

  it('verify is rate limited per IP too', async () => {
    const ip = '192.0.2.99';
    for (let i = 0; i < 20; i++) expect((await verify(randomUUID(), '123456', ip)).statusCode).toBe(401);
    expect((await verify(randomUUID(), '123456', ip)).statusCode).toBe(429);
  });

  it("super admin without TOTP gets {step:'totp_setup'}; an emailed code is never accepted for the super admin", async () => {
    const sa = await makeUser({ role: 'super_admin' });
    const r = await login(sa.email, PW);
    expect(r.json().step).toBe('totp_setup');
    expect(env.mailer.sent.filter((m) => m.to === sa.email)).toHaveLength(0);
    // even a valid emailed-style code planted in the DB is rejected
    const { issueEmailCode } = await import('../../src/auth/emailCode.js');
    const issued = (await issueEmailCode(env.pools.control, env.clock, sa.id, 'login')) as { code: string };
    expect((await verify(r.json().pendingId, issued.code)).statusCode).toBe(401);
  });

  it('TOTP-enabled company user gets step totp and no mail', async () => {
    const u = await makeUser({ totp: true });
    const r = await login(u.email, PW);
    expect(r.json().step).toBe('totp');
    expect(env.mailer.sent.filter((m) => m.to === u.email)).toHaveLength(0);
  });
});

describe('logout and csrf', () => {
  async function session() {
    const u = await makeUser();
    const p = (await login(u.email, PW)).json().pendingId;
    const v = await verify(p, codeFrom(u.email));
    const cookie = v.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    return { u, cookie, csrf: v.json().csrfToken as string };
  }

  it('logout without a session is 401', async () => {
    expect((await env.app.inject({ method: 'POST', url: '/auth/logout' })).statusCode).toBe(401);
  });

  it('logout revokes the session and records logout', async () => {
    const s = await session();
    const r = await env.app.inject({
      method: 'POST', url: '/auth/logout',
      cookies: { [SESSION_COOKIE]: s.cookie }, headers: { [CSRF_HEADER]: s.csrf },
    });
    expect(r.statusCode).toBe(200);
    expect(await events(s.u.email)).toContain('logout');
    const again = await env.app.inject({
      method: 'POST', url: '/auth/logout',
      cookies: { [SESSION_COOKIE]: s.cookie }, headers: { [CSRF_HEADER]: s.csrf },
    });
    expect(again.statusCode).toBe(401);
  });

  it('logout needs the csrf header', async () => {
    const s = await session();
    const r = await env.app.inject({ method: 'POST', url: '/auth/logout', cookies: { [SESSION_COOKIE]: s.cookie } });
    expect(r.statusCode).toBe(403);
  });

  it('an empty stored csrf token never matches an empty header', async () => {
    const s = await session();
    await env.pools.control.query("update sessions set csrf_token = ''");
    const r = await env.app.inject({
      method: 'POST', url: '/auth/logout',
      cookies: { [SESSION_COOKIE]: s.cookie }, headers: { [CSRF_HEADER]: '' },
    });
    expect(r.statusCode).toBe(403);
  });
});
