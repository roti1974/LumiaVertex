import { randomUUID } from 'node:crypto';
import { generateSync } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { CSRF_HEADER, SESSION_COOKIE } from '../../src/auth/sessions.js';
import {
  enableTotpIfUnchanged,
  encryptSecret,
  verifyTotpForUser,
  generateTotpSecret,
  storeNewSecret,
  totpUri,
  verifyTotp,
  verifyTotpReturningCipher,
} from '../../src/auth/totp.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
let pwHash: string;
let companyId: string;
let ipCounter = 0;
const nextIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;
const STEP_MS = 30_000;

const codeAt = (secret: string, ms: number) => generateSync({ secret, epoch: Math.floor(ms / 1000) });
const codeNow = (secret: string) => codeAt(secret, env.clock.now().getTime());

beforeAll(async () => {
  env = await makeTestEnv();
  pwHash = await hashPassword(PW);
  companyId = (await env.pools.control.query("insert into companies (name) values ('Acme') returning id")).rows[0].id;
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

async function makeUser(role = 'member') {
  const email = `${randomUUID()}@acme.test`;
  const r = await env.pools.control.query(
    `insert into users (company_id, email, role, password_hash) values ($1, $2, $3, $4) returning id`,
    [role === 'super_admin' ? null : companyId, email, role, pwHash],
  );
  return { id: r.rows[0].id as string, email };
}
const post = (url: string, payload: unknown, extra: { cookie?: string; csrf?: string } = {}) =>
  env.app.inject({
    method: 'POST',
    url,
    remoteAddress: nextIp(),
    payload: payload as object,
    cookies: extra.cookie ? { [SESSION_COOKIE]: extra.cookie } : undefined,
    headers: extra.csrf ? { [CSRF_HEADER]: extra.csrf } : undefined,
  });
const login = (email: string) => post('/auth/login', { email, password: PW });

/** Full email-code login for a user without TOTP; returns the session. */
async function emailLogin(email: string) {
  const b = (await login(email)).json();
  const m = [...env.mailer.sent].reverse().find((x) => x.to === email)!;
  const v = await post('/auth/verify', { pendingId: b.pendingId, code: /\b(\d{6})\b/.exec(m.text)![1] });
  return { cookie: v.cookies.find((c) => c.name === SESSION_COOKIE)!.value, csrf: v.json().csrfToken as string };
}
const secretOf = (uri: string) => new URL(uri).searchParams.get('secret')!;
/** The code from the latest authenticator-enrolment email to this address. */
const enrolCode = (email: string) => {
  const m = [...env.mailer.sent].reverse().find((x) => x.to === email && /authenticator/i.test(x.subject))!;
  return /\b(\d{6})\b/.exec(m.text)![1]!;
};

async function enableTotp(email: string) {
  const s = await emailLogin(email);
  const setup = await post('/auth/totp/setup', {}, s);
  const secret = secretOf(setup.json().uri);
  env.clock.advance(STEP_MS * 3); // keep the enrolment code's step behind the next login's
  const conf = await post('/auth/totp/confirm', { code: codeNow(secret), emailCode: enrolCode(email) }, s);
  expect(conf.statusCode).toBe(200);
  env.clock.advance(STEP_MS * 3);
  return secret;
}

describe('verifyTotp (pure)', () => {
  const secret = generateTotpSecret();
  it('accepts the current code and one step either side, not two', () => {
    const now = env.clock.now().getTime();
    expect(verifyTotp(secret, codeNow(secret), env.clock)).toBe(true);
    expect(verifyTotp(secret, codeAt(secret, now - STEP_MS), env.clock)).toBe(true);
    expect(verifyTotp(secret, codeAt(secret, now + STEP_MS), env.clock)).toBe(true);
    expect(verifyTotp(secret, codeAt(secret, now - 2 * STEP_MS), env.clock)).toBe(false);
    expect(verifyTotp(secret, codeAt(secret, now + 2 * STEP_MS), env.clock)).toBe(false);
  });
  it('builds an otpauth uri with the VertexLumia issuer', () => {
    const uri = totpUri(secret, 'a@acme.test');
    expect(uri.startsWith('otpauth://totp/')).toBe(true);
    expect(new URL(uri).searchParams.get('issuer')).toBe('VertexLumia');
  });
});

describe('member enrolment and login', () => {
  it('setup stores the secret encrypted and never returns it outside the uri', async () => {
    const u = await makeUser();
    const s = await emailLogin(u.email);
    const r = await post('/auth/totp/setup', {}, s);
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json()).sort()).toEqual(['qrSvg', 'uri']);
    const svg: string = r.json().qrSvg;
    expect(svg.trimStart().startsWith('<svg')).toBe(true);
    expect(svg).not.toMatch(/<script|on\w+=/i);
    const secret = secretOf(r.json().uri);
    const row = (await env.pools.control.query('select totp_secret, totp_enabled from users where id = $1', [u.id])).rows[0];
    expect(row.totp_enabled).toBe(false);
    expect(row.totp_secret).toBeTruthy();
    expect(row.totp_secret).not.toContain(secret);
  });

  it('setup needs a session and csrf; confirm needs a valid code', async () => {
    const u = await makeUser();
    expect((await post('/auth/totp/setup', {})).statusCode).toBe(401);
    const s = await emailLogin(u.email);
    expect((await post('/auth/totp/setup', {}, { cookie: s.cookie })).statusCode).toBe(403);
    const secret = secretOf((await post('/auth/totp/setup', {}, s)).json().uri);
    const bad = await post('/auth/totp/confirm', { code: codeNow(secret) === '000000' ? '111111' : '000000', emailCode: enrolCode(u.email) }, s);
    expect(bad.statusCode).toBe(401);
    expect((await env.pools.control.query('select totp_enabled from users where id = $1', [u.id])).rows[0].totp_enabled).toBe(false);
    expect((await post('/auth/totp/confirm', { code: codeNow(secret), emailCode: enrolCode(u.email) }, s)).statusCode).toBe(200);
    expect((await env.pools.control.query('select totp_enabled from users where id = $1', [u.id])).rows[0].totp_enabled).toBe(true);
    // once enabled, the secret cannot be replaced by a session alone
    expect((await post('/auth/totp/setup', {}, s)).statusCode).toBe(409);
  });

  it('a member with TOTP gets step totp and no email; a valid code creates a session', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const before = env.mailer.sent.length;
    const b = (await login(u.email)).json();
    expect(b.step).toBe('totp');
    expect(env.mailer.sent.length).toBe(before);
    const v = await post('/auth/verify', { pendingId: b.pendingId, code: codeNow(secret) });
    expect(v.statusCode).toBe(200);
    expect(v.cookies.some((c) => c.name === SESSION_COOKIE)).toBe(true);
  });

  it('rejects a reused code in the same window', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const code = codeNow(secret);
    const a = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: a.pendingId, code })).statusCode).toBe(200);
    const b = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: b.pendingId, code })).statusCode).toBe(401);
  });

  it('rejects an older step once a later one was accepted, and a code from 2 windows ago', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const old = codeAt(secret, env.clock.now().getTime() - STEP_MS);
    const a = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: a.pendingId, code: codeNow(secret) })).statusCode).toBe(200);
    const b = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: b.pendingId, code: old })).statusCode).toBe(401);
    env.clock.advance(STEP_MS * 3);
    const stale = codeAt(secret, env.clock.now().getTime() - 2 * STEP_MS);
    const c = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: c.pendingId, code: stale })).statusCode).toBe(401);
  });

  it('5 wrong codes lock TOTP for the user for 15 minutes, then it recovers and resets on success', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const wrong = codeNow(secret) === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) {
      const p = (await login(u.email)).json();
      expect((await post('/auth/verify', { pendingId: p.pendingId, code: wrong })).statusCode).toBe(401);
    }
    const locked = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: locked.pendingId, code: codeNow(secret) })).statusCode).toBe(401);
    const ev = await env.pools.control.query("select count(*)::int n from login_events where user_id = $1 and outcome = 'code_fail'", [u.id]);
    expect(ev.rows[0].n).toBe(6);
    env.clock.advance(15 * 60_000 + 1000);
    const p = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: p.pendingId, code: codeNow(secret) })).statusCode).toBe(200);
    expect((await env.pools.control.query('select totp_failures from users where id = $1', [u.id])).rows[0].totp_failures).toBe(0);
  });

  it('wrong codes below the cap reset after a success', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const wrong = codeNow(secret) === '123456' ? '654321' : '123456';
    for (let i = 0; i < 4; i++) {
      const p = (await login(u.email)).json();
      await post('/auth/verify', { pendingId: p.pendingId, code: wrong });
    }
    const ok = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: ok.pendingId, code: codeNow(secret) })).statusCode).toBe(200);
    const again = (await login(u.email)).json();
    expect((await post('/auth/verify', { pendingId: again.pendingId, code: wrong })).statusCode).toBe(401);
    expect((await env.pools.control.query('select totp_failures from users where id = $1', [u.id])).rows[0].totp_failures).toBe(1);
  });

  it('concurrent guesses on one pending login are capped at 5 attempts', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const wrong = codeNow(secret) === '123456' ? '654321' : '123456';
    const p = (await login(u.email)).json();
    await Promise.all(Array.from({ length: 12 }, () => post('/auth/verify', { pendingId: p.pendingId, code: wrong })));
    const row = (await env.pools.control.query('select attempts from pending_logins where user_id = $1 order by created_at desc limit 1', [u.id])).rows[0];
    expect(row.attempts).toBe(5);
  });
});

describe('secret replacement races', () => {
  it('storeNewSecret leaves an enabled user untouched (SQL-level guard)', async () => {
    const u = await makeUser();
    await enableTotp(u.email);
    const q = () => env.pools.control.query('select totp_secret, totp_last_step, totp_enabled from users where id = $1', [u.id]);
    const before = (await q()).rows[0];
    expect(before.totp_last_step).not.toBeNull();
    expect(await storeNewSecret(env.pools.control, u.id, env.cfg.totpEncKey)).toBeNull();
    expect((await q()).rows[0]).toEqual(before);
  });

  it('confirm does not enable when the secret was replaced after the code was verified', async () => {
    const u = await makeUser();
    const s1 = (await storeNewSecret(env.pools.control, u.id, env.cfg.totpEncKey))!;
    const cipher1 = await verifyTotpReturningCipher(env.pools.control, env.clock, u.id, codeNow(s1), env.cfg.totpEncKey);
    expect(cipher1).not.toBeNull();
    expect(await storeNewSecret(env.pools.control, u.id, env.cfg.totpEncKey)).not.toBeNull(); // S2
    expect(await enableTotpIfUnchanged(env.pools.control, u.id, cipher1!)).toBe(false);
    expect((await env.pools.control.query('select totp_enabled from users where id = $1', [u.id])).rows[0].totp_enabled).toBe(false);
  });
});

describe('super admin', () => {
  it('first sign-in forces setup; confirming enables totp and creates the session', async () => {
    const sa = await makeUser('super_admin');
    const b = (await login(sa.email)).json();
    expect(b.step).toBe('totp_setup');
    // the setup pending cannot be redeemed through /auth/verify
    expect((await post('/auth/verify', { pendingId: b.pendingId, code: '123456' })).statusCode).toBe(401);
    const setup = await post('/auth/totp/setup', { pendingId: b.pendingId });
    expect(setup.statusCode).toBe(200);
    const secret = secretOf(setup.json().uri);
    const conf = await post('/auth/totp/confirm', { pendingId: b.pendingId, code: codeNow(secret) });
    expect(conf.statusCode).toBe(200);
    expect(conf.cookies.some((c) => c.name === SESSION_COOKIE)).toBe(true);
    expect((await env.pools.control.query('select totp_enabled from users where id = $1', [sa.id])).rows[0].totp_enabled).toBe(true);
    // pending is single use
    expect((await post('/auth/totp/confirm', { pendingId: b.pendingId, code: codeNow(secret) })).statusCode).toBe(401);
  });

  it('login with a valid TOTP creates a session after setup', async () => {
    const sa = await makeUser('super_admin');
    const b = (await login(sa.email)).json();
    const secret = secretOf((await post('/auth/totp/setup', { pendingId: b.pendingId })).json().uri);
    await post('/auth/totp/confirm', { pendingId: b.pendingId, code: codeNow(secret) });
    env.clock.advance(STEP_MS * 3);
    const b2 = (await login(sa.email)).json();
    expect(b2.step).toBe('totp');
    const v = await post('/auth/verify', { pendingId: b2.pendingId, code: codeNow(secret) });
    expect(v.statusCode).toBe(200);
    expect(v.cookies.some((c) => c.name === SESSION_COOKIE)).toBe(true);
  });

  it('a wrong confirm code does not enable totp or create a session', async () => {
    const sa = await makeUser('super_admin');
    const b = (await login(sa.email)).json();
    const secret = secretOf((await post('/auth/totp/setup', { pendingId: b.pendingId })).json().uri);
    const wrong = codeNow(secret) === '123456' ? '654321' : '123456';
    const r = await post('/auth/totp/confirm', { pendingId: b.pendingId, code: wrong });
    expect(r.statusCode).toBe(401);
    expect(r.cookies.length).toBe(0);
    expect((await env.pools.control.query('select totp_enabled from users where id = $1', [sa.id])).rows[0].totp_enabled).toBe(false);
  });
});

describe('undecryptable secret', () => {
  it('is a server error, not a user failure: no failure counted, 500 from verify', async () => {
    const u = await makeUser();
    const secret = await enableTotp(u.email);
    const otherKey = Buffer.alloc(32, 7).toString('base64');
    await env.pools.control.query('update users set totp_secret = $2 where id = $1', [u.id, encryptSecret(secret, otherKey)]);
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      await expect(verifyTotpForUser(env.pools.control, env.clock, u.id, codeNow(secret), env.cfg.totpEncKey)).rejects.toThrow(
        /decrypt/i,
      );
      const p = (await login(u.email)).json();
      expect((await post('/auth/verify', { pendingId: p.pendingId, code: codeNow(secret) })).statusCode).toBe(500);
    } finally {
      console.error = orig;
    }
    expect(errors.length).toBeGreaterThan(0);
    expect(JSON.stringify(errors)).not.toContain(secret);
    const row = (await env.pools.control.query('select totp_failures, totp_locked_until from users where id = $1', [u.id])).rows[0];
    expect(row).toEqual({ totp_failures: 0, totp_locked_until: null });
  });
});
