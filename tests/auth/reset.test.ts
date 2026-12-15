import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { adminUrl } from '../../src/config.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSync } from 'otplib';
import { hashPassword, verifyPassword } from '../../src/auth/password.js';
import { createSession, getSession } from '../../src/auth/sessions.js';
import { encryptSecret, generateTotpSecret } from '../../src/auth/totp.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
const NEW_PW = 'a brand new long passphrase';
let pwHash: string;
let companyId: string;
let ipCounter = 0;
const nextIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

beforeAll(async () => {
  env = await makeTestEnv();
  pwHash = await hashPassword(PW);
  companyId = (await env.pools.control.query("insert into companies (name) values ('Acme') returning id")).rows[0].id;
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

async function makeUser(o: { email?: string; role?: string; status?: string; totp?: boolean; password?: boolean } = {}) {
  const email = o.email ?? `${randomUUID()}@acme.test`;
  const secret = generateTotpSecret();
  const r = await env.pools.control.query(
    `insert into users (company_id, email, role, status, password_hash, totp_enabled, totp_secret)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [
      o.role === 'super_admin' ? null : companyId,
      email,
      o.role ?? 'member',
      o.status ?? 'active',
      o.password === false ? null : pwHash,
      o.totp ?? o.role === 'super_admin',
      o.totp || o.role === 'super_admin' ? encryptSecret(secret, env.cfg.totpEncKey) : null,
    ],
  );
  return { id: r.rows[0].id as string, email, secret };
}
const start = (email: string, ip = nextIp()) =>
  env.app.inject({ method: 'POST', url: '/auth/reset/start', remoteAddress: ip, payload: { email } });
const finish = (payload: Record<string, unknown>, ip = nextIp()) =>
  env.app.inject({ method: 'POST', url: '/auth/reset/finish', remoteAddress: ip, payload });
const login = (email: string, password: string) =>
  env.app.inject({ method: 'POST', url: '/auth/login', remoteAddress: nextIp(), payload: { email, password } });
const codeFrom = (to: string) => {
  const m = [...env.mailer.sent].reverse().find((x) => x.to === to);
  return /\b(\d{6})\b/.exec(m!.text)![1]!;
};
const totpNow = (secret: string) =>
  generateSync({ secret, algorithm: 'sha1', digits: 6, period: 30, epoch: Math.floor(env.clock.now().getTime() / 30_000) * 30 });
const GENERIC = { error: 'invalid_credentials' };

describe('password reset', () => {
  it('right code sets the new password, old fails, sessions revoked, no session created, audited', async () => {
    const u = await makeUser();
    const { token } = await createSession(env.pools.control, env.clock, { userId: u.id });
    expect(await getSession(env.pools.control, env.clock, token)).not.toBeNull();
    await env.pools.control.query('update users set failed_attempts = 4, locked_until = $2 where id = $1', [
      u.id,
      new Date(env.clock.now().getTime() + 60_000),
    ]);
    const s = await start(u.email);
    expect(s.statusCode).toBe(200);
    const f = await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW });
    expect(f.statusCode).toBe(200);
    expect(f.cookies).toHaveLength(0);
    expect(await getSession(env.pools.control, env.clock, token)).toBeNull();
    const row = (await env.pools.control.query('select password_hash, failed_attempts, locked_until from users where id = $1', [u.id])).rows[0];
    expect(await verifyPassword(row.password_hash, NEW_PW)).toBe(true);
    expect(await verifyPassword(row.password_hash, PW)).toBe(false);
    expect(row.failed_attempts).toBe(0);
    expect(row.locked_until).toBeNull();
    expect((await login(u.email, PW)).json().step).toBe('code'); // generic shape
    const ev = await env.pools.control.query("select 1 from login_events where user_id = $1 and outcome = 'password_reset'", [u.id]);
    expect(ev.rowCount).toBe(1);
    const au = await env.pools.control.query("select 1 from audit_events where actor_user_id = $1 and action = 'password_reset'", [u.id]);
    expect(au.rowCount).toBe(1);
  });

  it('start: unknown, removed, suspended company, support (no password) all return the same 200 body without mail', async () => {
    const known = await makeUser();
    const base = await start(known.email);
    const removed = await makeUser({ status: 'removed' });
    const support = await makeUser({ password: false });
    const susCo = (await env.pools.control.query("insert into companies (name, status) values ('Globex', 'suspended') returning id")).rows[0].id;
    const sus = await makeUser();
    await env.pools.control.query('update users set company_id = $2 where id = $1', [sus.id, susCo]);
    const before = env.mailer.sent.length;
    for (const email of ['nobody@acme.test', removed.email, support.email, sus.email]) {
      const r = await start(email);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual(base.json());
    }
    expect(env.mailer.sent.length).toBe(before);
  });

  it('start trims and lower-cases the email; over the send cap is still 200', async () => {
    const u = await makeUser({ email: 'cap@acme.test' });
    for (let i = 0; i < 3; i++) await start(' Cap@Acme.test ');
    expect(env.mailer.sent.filter((m) => m.to === u.email)).toHaveLength(3);
    const r = await start(u.email);
    expect(r.statusCode).toBe(200);
    expect(env.mailer.sent.filter((m) => m.to === u.email)).toHaveLength(3);
  });

  it('a login code cannot be used for reset', async () => {
    const u = await makeUser();
    await login(u.email, PW);
    const f = await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW });
    expect(f.statusCode).toBe(401);
    expect(f.json()).toEqual(GENERIC);
  });

  it('wrong code, unknown email: identical generic 401; 5 wrong tries lock the code', async () => {
    const u = await makeUser();
    await start(u.email);
    const good = codeFrom(u.email);
    const bad = good === '000000' ? '000001' : '000000';
    const unknown = await finish({ email: 'nobody@acme.test', code: bad, newPassword: NEW_PW });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(GENERIC);
    for (let i = 0; i < 5; i++) {
      const r = await finish({ email: u.email, code: bad, newPassword: NEW_PW });
      expect(r.statusCode).toBe(401);
      expect(r.json()).toEqual(GENERIC);
    }
    const locked = await finish({ email: u.email, code: good, newPassword: NEW_PW });
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toEqual(GENERIC);
  });

  it('malformed code is 400 and burns no attempt; weak password is 400 with reason', async () => {
    const u = await makeUser();
    await start(u.email);
    const code = codeFrom(u.email);
    for (let i = 0; i < 6; i++) {
      expect((await finish({ email: u.email, code: 'abc', newPassword: NEW_PW })).statusCode).toBe(400);
    }
    const weak = await finish({ email: u.email, code, newPassword: 'short' });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().reason).toBe('too_short');
    expect((await finish({ email: u.email, code, newPassword: NEW_PW })).statusCode).toBe(200);
  });

  it('code is single use', async () => {
    const u = await makeUser();
    await start(u.email);
    const code = codeFrom(u.email);
    expect((await finish({ email: u.email, code, newPassword: NEW_PW })).statusCode).toBe(200);
    expect((await finish({ email: u.email, code, newPassword: 'another long passphrase 1' })).statusCode).toBe(401);
  });

  it('super admin reset also requires a valid TOTP; replay is rejected', async () => {
    const u = await makeUser({ role: 'super_admin' });
    await start(u.email);
    // a good code is spent by a failed second factor; request a new one afterwards
    const wrong = await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW, totp: '000000' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual(GENERIC);
    await start(u.email);
    const t = totpNow(u.secret);
    const ok = await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW, totp: t });
    expect(ok.statusCode).toBe(200);
    await start(u.email);
    const replay = await finish({ email: u.email, code: codeFrom(u.email), newPassword: 'yet another long passphrase', totp: t });
    expect(replay.statusCode).toBe(401);
    expect(replay.json()).toEqual(GENERIC);
  });

  it('company user with TOTP enabled needs the totp field too', async () => {
    const u = await makeUser({ totp: true });
    await start(u.email);
    const code = codeFrom(u.email);
    expect((await finish({ email: u.email, code, newPassword: NEW_PW })).statusCode).toBe(401);
    await start(u.email);
    expect((await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW, totp: totpNow(u.secret) })).statusCode).toBe(200);
  });

  it('both routes are per-IP rate limited', async () => {
    const ip = '10.9.9.9';
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await start('nobody@acme.test', ip)).statusCode;
    expect(last).toBe(429);
    let last2 = 0;
    for (let i = 0; i < 21; i++) last2 = (await finish({ email: 'x@acme.test', code: '123456', newPassword: NEW_PW }, '10.9.9.10')).statusCode;
    expect(last2).toBe(429);
  });

  it('three reset starts do not stop a login code from being issued', async () => {
    const u = await makeUser();
    for (let i = 0; i < 3; i++) await start(u.email);
    const before = env.mailer.sent.length;
    await login(u.email, PW);
    expect(env.mailer.sent.length).toBe(before + 1);
  });

  it('wrong totp values without a valid emailed code do not touch the TOTP failure counter', async () => {
    const u = await makeUser({ role: 'super_admin' });
    await start(u.email);
    const good = codeFrom(u.email);
    const bad = good === '000000' ? '000001' : '000000';
    for (let i = 0; i < 8; i++) {
      expect((await finish({ email: u.email, code: bad, newPassword: NEW_PW, totp: '123456' })).statusCode).toBe(401);
    }
    const row = (await env.pools.control.query('select totp_failures, totp_locked_until from users where id = $1', [u.id])).rows[0];
    expect(row.totp_failures).toBe(0);
    expect(row.totp_locked_until).toBeNull();
  });

  it('good code with wrong totp: 401 and the password is unchanged', async () => {
    const u = await makeUser({ role: 'super_admin' });
    await start(u.email);
    const r = await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW, totp: '000000' });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual(GENERIC);
    const row = (await env.pools.control.query('select password_hash from users where id = $1', [u.id])).rows[0];
    expect(await verifyPassword(row.password_hash, PW)).toBe(true);
  });

  it('is atomic: if the audit insert fails, password and sessions are unchanged', async () => {
    const u = await makeUser();
    const { token } = await createSession(env.pools.control, env.clock, { userId: u.id });
    const admin = new pg.Client({ connectionString: adminUrl(env.cfg, env.cfg.controlDb) });
    await admin.connect();
    await admin.query(`create function fail_audit() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`);
    await admin.query('create trigger fail_audit_t before insert on audit_events for each row execute function fail_audit()');
    try {
      await start(u.email);
      const r = await finish({ email: u.email, code: codeFrom(u.email), newPassword: NEW_PW });
      expect(r.statusCode).toBe(500);
      const row = (await env.pools.control.query('select password_hash from users where id = $1', [u.id])).rows[0];
      expect(await verifyPassword(row.password_hash, PW)).toBe(true);
      expect(await getSession(env.pools.control, env.clock, token)).not.toBeNull();
    } finally {
      await admin.query('drop trigger fail_audit_t on audit_events');
      await admin.end();
    }
  });
});
