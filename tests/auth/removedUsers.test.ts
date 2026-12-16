import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { flushMail, makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
const NEW_PW = 'a brand new passphrase here';
const db = () => env.pools.control;
let ip = 0;
const nextIp = () => `10.7.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;
type Auth = { cookies: { vl_session: string }; headers: { 'x-csrf-token': string } };

async function mkUser(companyId: string | null, role: string, email = `${role}-${randomUUID()}@x.test`) {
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
const call = (method: 'POST' | 'DELETE', url: string, who: Auth | undefined, payload: unknown = {}) =>
  env.app.inject({ method, url, remoteAddress: nextIp(), payload: payload as object, ...(who ?? {}) });
const mailsTo = async (email: string) => {
  await flushMail(env.mailer);
  return env.mailer.sent.filter((m) => m.to === email);
};
const invitesFor = async (email: string) =>
  (await db().query('select company_id from invitations where email = $1', [email])).rows;

let A: { companyId: string; admin: { id: string; email: string } };
let B: { companyId: string; admin: { id: string; email: string } };
let sa: Auth;

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
  const a = await createCompany(db(), env.clock, { name: 'Acme' });
  const b = await createCompany(db(), env.clock, { name: 'Globex' });
  A = { companyId: a.companyId, admin: await mkUser(a.companyId, 'company_admin') };
  B = { companyId: b.companyId, admin: await mkUser(b.companyId, 'company_admin') };
  sa = await asUser((await mkUser(null, 'super_admin')).id);
});
afterAll(async () => {
  await env.close();
});

async function removedFromA() {
  const u = await mkUser(A.companyId, 'member');
  await db().query("update users set totp_enabled = true, totp_secret = 'x', failed_attempts = 4 where id = $1", [u.id]);
  expect((await call('DELETE', `/company/users/${u.id}`, await asUser(A.admin.id))).statusCode).toBe(200);
  return u;
}

describe('removed users', () => {
  it('re-inviting a removed user to the same company reactivates the same account on accept', async () => {
    const u = await removedFromA();
    const r = await call('POST', '/company/users/invite', await asUser(A.admin.id), { email: u.email, role: 'company_admin' });
    expect(r.statusCode).toBe(201);
    const mail = (await mailsTo(u.email)).at(-1)!;
    const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
    const acc = await call('POST', '/invites/accept', undefined, { token, password: NEW_PW });
    expect(acc.statusCode).toBe(200);
    const rows = (await db().query('select id, status, role, password_hash, totp_enabled, totp_secret, failed_attempts from users where lower(email) = $1', [u.email])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: u.id, status: 'active', role: 'company_admin', totp_enabled: false, totp_secret: null, failed_attempts: 0 });
    expect(await verifyPassword(rows[0].password_hash, NEW_PW)).toBe(true);
    const audit = (await db().query("select detail from audit_events where action = 'invite_accepted' and actor_user_id = $1", [u.id])).rows;
    expect(audit.at(-1)!.detail).toMatchObject({ reactivated: true });
    const login = await call('POST', '/auth/login', undefined, { email: u.email, password: NEW_PW });
    expect(login.json().step).toBe('code');
  });

  it('an active user of the same company is still 409', async () => {
    const u = await mkUser(A.companyId, 'member');
    expect((await call('POST', '/company/users/invite', await asUser(A.admin.id), { email: u.email, role: 'member' })).statusCode).toBe(409);
  });

  it('a removed user of another company stays on the silent path: 201, no invitation, no mail', async () => {
    const u = await removedFromA();
    const before = (await mailsTo(u.email)).length;
    const r = await call('POST', '/company/users/invite', await asUser(B.admin.id), { email: u.email, role: 'member' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ ok: true });
    expect(await invitesFor(u.email)).toEqual([]);
    expect((await mailsTo(u.email)).length).toBe(before);
  });

  it('console company creation with a removed user email elsewhere is silent, not 409', async () => {
    const u = await removedFromA();
    const before = (await mailsTo(u.email)).length;
    const r = await call('POST', '/console/companies', sa, { name: 'Initech', adminEmail: u.email });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toHaveProperty('companyId');
    expect(await invitesFor(u.email)).toEqual([]);
    expect((await mailsTo(u.email)).length).toBe(before);
  });

  it('console company creation with an active account email is 409', async () => {
    const u = await mkUser(B.companyId, 'member');
    expect((await call('POST', '/console/companies', sa, { name: 'Umbrella', adminEmail: u.email })).statusCode).toBe(409);
  });
});
