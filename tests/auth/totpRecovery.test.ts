import { randomUUID } from 'node:crypto';
import { generateSync } from 'otplib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { storeNewSecret } from '../../src/auth/totp.js';
import { breakGlassResetSuperAdminTotp } from '../../src/auth/totpReset.js';
import { createCompany } from '../../src/companies.js';
import { adminUrl } from '../../src/config.js';
import { flushMail, makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
const db = () => env.pools.control;
const codeNow = (secret: string) => generateSync({ secret, epoch: Math.floor(env.clock.now().getTime() / 1000) });
const wrong = (c: string) => (c === '000000' ? '111111' : '000000');
let ip = 0;
const nextIp = () => `10.6.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

type Auth = { cookies: { vl_session: string }; headers: { 'x-csrf-token': string } };
async function mkUser(companyId: string | null, role: string) {
  const email = `${role}-${randomUUID()}@x.test`;
  const r = await db().query(
    'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
    [companyId, email, role, await hashPassword(PW)],
  );
  return { id: r.rows[0].id as string, email };
}
async function asUser(userId: string): Promise<Auth> {
  const { token, session } = await createSession(db(), env.clock, { userId });
  return { cookies: { vl_session: token }, headers: { 'x-csrf-token': session.csrfToken } };
}
/** Gives the user an enabled authenticator directly; returns its secret. */
async function withTotp(userId: string) {
  const secret = (await storeNewSecret(db(), userId, env.cfg.totpEncKey))!;
  await db().query('update users set totp_enabled = true, totp_failures = 2 where id = $1', [userId]);
  return secret;
}
const call = (method: 'GET' | 'POST', url: string, who?: Auth, payload: unknown = {}) =>
  env.app.inject({ method, url, remoteAddress: nextIp(), payload: payload as object, ...(who ?? {}) });
const totpRow = async (id: string) =>
  (await db().query(
    'select totp_secret, totp_enabled, totp_failures, totp_locked_until, totp_last_step from users where id = $1',
    [id],
  )).rows[0];
const CLEARED = { totp_secret: null, totp_enabled: false, totp_failures: 0, totp_locked_until: null, totp_last_step: null };
const audits = async (action: string) =>
  (await db().query('select company_id, actor_user_id, detail from audit_events where action = $1 order by created_at', [action])).rows;
/** True while the session still works. */
const alive = async (a: Auth) => (await call('GET', '/company/users', a)).statusCode !== 401;

let saId: string;
let saSecret: string;
let sa: Auth;
let A: { companyId: string; supportUserId: string };
let B: { companyId: string; supportUserId: string };
let adminA: { id: string; email: string };

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
  saId = (await mkUser(null, 'super_admin')).id;
  saSecret = await withTotp(saId);
  sa = await asUser(saId);
  A = await createCompany(db(), env.clock, { name: 'Acme' });
  B = await createCompany(db(), env.clock, { name: 'Globex' });
  adminA = await mkUser(A.companyId, 'company_admin');
});
afterAll(async () => {
  await env.close();
});

describe('enabling TOTP from a session needs a fresh emailed code', () => {
  async function setup(u: { id: string; email: string }) {
    const s = await asUser(u.id);
    const r = await call('POST', '/auth/totp/setup', s);
    expect(r.statusCode).toBe(200);
    await flushMail(env.mailer);
    const m = [...env.mailer.sent].reverse().find((x) => x.to === u.email && /authenticator/i.test(x.subject))!;
    const secret = new URL(r.json().uri).searchParams.get('secret')!;
    return { s, secret, emailCode: /\b(\d{6})\b/.exec(m.text)![1]! };
  }

  it('setup emails a code; confirm without it is refused and does not enable', async () => {
    const u = await mkUser(A.companyId, 'member');
    const { s, secret } = await setup(u);
    expect((await call('POST', '/auth/totp/confirm', s, { code: codeNow(secret) })).statusCode).toBe(400);
    expect((await totpRow(u.id)).totp_enabled).toBe(false);
  });

  it('a wrong emailed code is refused', async () => {
    const u = await mkUser(A.companyId, 'member');
    const { s, secret, emailCode } = await setup(u);
    const r = await call('POST', '/auth/totp/confirm', s, { code: codeNow(secret), emailCode: wrong(emailCode) });
    expect(r.statusCode).toBe(401);
    expect((await totpRow(u.id)).totp_enabled).toBe(false);
  });

  it('the right emailed code plus TOTP enables it and writes an audit row', async () => {
    const u = await mkUser(A.companyId, 'member');
    const { s, secret, emailCode } = await setup(u);
    const r = await call('POST', '/auth/totp/confirm', s, { code: codeNow(secret), emailCode });
    expect(r.statusCode).toBe(200);
    expect((await totpRow(u.id)).totp_enabled).toBe(true);
    const a = (await audits('totp_enabled')).find((x) => x.actor_user_id === u.id);
    expect(a).toMatchObject({ company_id: A.companyId, detail: { via: 'session' } });
  });

  it('a login code cannot be used as the enrolment code', async () => {
    const u = await mkUser(A.companyId, 'member');
    const { s, secret } = await setup(u);
    const { issueEmailCode } = await import('../../src/auth/emailCode.js');
    const login = (await issueEmailCode(db(), env.clock, u.id, 'login')) as { code: string };
    const r = await call('POST', '/auth/totp/confirm', s, { code: codeNow(secret), emailCode: login.code });
    expect(r.statusCode).toBe(401);
  });
});

describe('super admin console: reset a user authenticator', () => {
  const reset = (id: string, totp?: string, who: Auth = sa) => {
    env.clock.advance(31_000); // fresh TOTP step each call
    return call('POST', `/console/users/${id}/reset-totp`, who, totp === undefined ? {} : { totp: totp === 'GOOD' ? codeNow(saSecret) : totp });
  };

  it('needs the super admin TOTP: missing or wrong changes nothing', async () => {
    const u = await mkUser(B.companyId, 'member');
    await withTotp(u.id);
    const before = await totpRow(u.id);
    expect((await reset(u.id)).statusCode).toBe(401);
    expect((await reset(u.id, '000000')).statusCode).toBe(401);
    expect(await totpRow(u.id)).toEqual(before);
  });

  it('clears the authenticator, ends the user sessions and is audited', async () => {
    const u = await mkUser(B.companyId, 'company_admin');
    await withTotp(u.id);
    await db().query("update users set totp_locked_until = now() + interval '1 hour' where id = $1", [u.id]);
    const theirs = await asUser(u.id);
    expect(await alive(theirs)).toBe(true);
    const r = await reset(u.id, 'GOOD');
    expect(r.statusCode).toBe(200);
    expect(await totpRow(u.id)).toEqual(CLEARED);
    expect(await alive(theirs)).toBe(false);
    const a = (await audits('totp_reset')).find((x) => x.detail.userId === u.id);
    expect(a).toMatchObject({ company_id: B.companyId, actor_user_id: saId, detail: { via: 'console' } });
  });

  it('unknown id is 404; non super admins get 404', async () => {
    expect((await reset(randomUUID(), 'GOOD')).statusCode).toBe(404);
    expect((await reset('not-a-uuid', 'GOOD')).statusCode).toBe(404);
    const u = await mkUser(A.companyId, 'member');
    expect((await reset(u.id, 'GOOD', await asUser(adminA.id))).statusCode).toBe(404);
  });

  it('console_role can only touch the TOTP columns of users and cannot write sessions directly', async () => {
    const c = env.pools.consoleControl;
    await expect(c.query("update users set password_hash = 'x' where id = $1", [saId])).rejects.toMatchObject({ code: '42501' });
    await expect(c.query("update users set role = 'super_admin' where id = $1", [adminA.id])).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('update sessions set revoked_at = now()')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('select token_hash from sessions')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('company admin: reset a user authenticator', () => {
  const reset = (id: string, who: Auth) => call('POST', `/company/users/${id}/reset-totp`, who);

  it('resets a user of their own company, ends their sessions, audited', async () => {
    const u = await mkUser(A.companyId, 'member');
    await withTotp(u.id);
    const theirs = await asUser(u.id);
    const r = await reset(u.id, await asUser(adminA.id));
    expect(r.statusCode).toBe(200);
    expect(await totpRow(u.id)).toEqual(CLEARED);
    expect(await alive(theirs)).toBe(false);
    const a = (await audits('totp_reset')).find((x) => x.detail.userId === u.id);
    expect(a).toMatchObject({ company_id: A.companyId, actor_user_id: adminA.id, detail: { via: 'company_admin' } });
  });

  it('a user of another company is 404 and unchanged', async () => {
    const u = await mkUser(B.companyId, 'member');
    await withTotp(u.id);
    const before = await totpRow(u.id);
    expect((await reset(u.id, await asUser(adminA.id))).statusCode).toBe(404);
    expect(await totpRow(u.id)).toEqual(before);
  });

  it('not themselves, not the support user, not for members', async () => {
    const me = await asUser(adminA.id);
    expect((await reset(adminA.id, me)).statusCode).toBe(400);
    expect((await reset(A.supportUserId, me)).statusCode).toBe(400);
    const m = await mkUser(A.companyId, 'member');
    const other = await mkUser(A.companyId, 'member');
    expect((await reset(other.id, await asUser(m.id))).statusCode).toBe(403);
    expect((await reset('not-a-uuid', me)).statusCode).toBe(404);
  });
});

describe('break-glass super admin reset (admin DB credentials)', () => {
  it('clears the super admin authenticator and sessions; next sign-in must set it up again', async () => {
    const s2 = await mkUser(null, 'super_admin');
    await withTotp(s2.id);
    const theirs = await asUser(s2.id);
    expect(await alive(theirs)).toBe(true);
    const admin = new pg.Pool({ connectionString: adminUrl(env.cfg, env.cfg.controlDb) });
    try {
      expect(await breakGlassResetSuperAdminTotp(admin, env.clock, `  ${s2.email.toUpperCase()} `)).toBe(true);
      expect(await breakGlassResetSuperAdminTotp(admin, env.clock, adminA.email)).toBe(false); // not a super admin
      expect(await breakGlassResetSuperAdminTotp(admin, env.clock, 'nobody@x.test')).toBe(false);
    } finally {
      await admin.end();
    }
    expect(await totpRow(s2.id)).toEqual(CLEARED);
    expect(await alive(theirs)).toBe(false);
    const a = (await audits('totp_reset')).find((x) => x.detail.userId === s2.id);
    expect(a).toMatchObject({ actor_user_id: null, detail: { via: 'break_glass' } });
    const l = await call('POST', '/auth/login', undefined, { email: s2.email, password: PW });
    expect(l.json().step).toBe('totp_setup');
  });
});
