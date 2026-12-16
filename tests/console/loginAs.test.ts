import { randomUUID } from 'node:crypto';
import { generateSync } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { storeNewSecret } from '../../src/auth/totp.js';
import { createCompany } from '../../src/companies.js';
import { withCompany } from '../../src/db/withCompany.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
const db = () => env.pools.control;
const codeNow = (secret: string) => generateSync({ secret, epoch: Math.floor(env.clock.now().getTime() / 1000) });

let saId: string;
let saSecret: string;
let A: { companyId: string; supportUserId: string; adminId: string };
let B: { companyId: string; supportUserId: string; adminId: string };

async function mkUser(companyId: string | null, role: string) {
  const r = await db().query(
    'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
    [companyId, `${role}-${randomUUID()}@x.test`, role, await hashPassword(PW)],
  );
  return r.rows[0].id as string;
}
async function mkCompany(name: string) {
  const c = await createCompany(db(), env.clock, { name });
  return { ...c, adminId: await mkUser(c.companyId, 'company_admin') };
}
async function asUser(userId: string) {
  const { token, session } = await createSession(db(), env.clock, { userId });
  return { cookies: { vl_session: token }, headers: { 'x-csrf-token': session.csrfToken } };
}

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
  saId = await mkUser(null, 'super_admin');
  saSecret = (await storeNewSecret(db(), saId, env.cfg.totpEncKey))!;
  await db().query('update users set totp_enabled = true where id = $1', [saId]);
  // These suites assert exact card lists, so new companies start with an empty default set.
  await env.pools.consoleControl.query('delete from default_cards');
  A = await mkCompany('Acme');
  B = await mkCompany('Globex');
  await withCompany(env.pools.data, A.companyId, (c) => c.query("insert into cards (company_id, title) values ($1, 'a-card')", [A.companyId]));
  await withCompany(env.pools.data, B.companyId, (c) => c.query("insert into cards (company_id, title) values ($1, 'b-card')", [B.companyId]));
});
afterAll(async () => {
  await env.close();
});

/** Super admin calls log-in-as with a fresh TOTP step; returns the response and the acting auth. */
async function loginAs(companyId: string, totp?: string) {
  const sa = await asUser(saId);
  env.clock.advance(31_000); // never reuse a TOTP time-step
  const r = await env.app.inject({
    method: 'POST',
    url: `/console/companies/${companyId}/login-as`,
    payload: totp === undefined ? {} : { totp },
    ...sa,
  });
  const c = r.cookies.find((x) => x.name === 'vl_session');
  const acting = c ? { cookies: { vl_session: c.value }, headers: { 'x-csrf-token': r.json().csrfToken as string } } : null;
  return { r, acting, sa };
}
const good = () => codeNow(saSecret);

describe('log in as', () => {
  it('rejects a wrong or missing TOTP with 401 and no acting session', async () => {
    const before = (await db().query('select count(*)::int n from sessions where login_as_by is not null')).rows[0].n;
    expect((await loginAs(A.companyId)).r.statusCode).toBe(401);
    expect((await loginAs(A.companyId, '000000')).r.statusCode).toBe(401);
    const after = (await db().query('select count(*)::int n from sessions where login_as_by is not null')).rows[0].n;
    expect(after).toBe(before);
  });

  it('gives a support-user session with banner, reads only that company cards', async () => {
    const { r, acting } = await loginAs(A.companyId, good());
    expect(r.statusCode).toBe(200);
    expect(r.json().banner).toBe('Acting on behalf of Acme');
    const s = await db().query('select user_id, login_as_by, acting_company_id from sessions order by created_at desc limit 1');
    expect(s.rows[0]).toMatchObject({ user_id: A.supportUserId, login_as_by: saId, acting_company_id: null });
    const cards = await env.app.inject({ method: 'GET', url: '/cards', ...acting! });
    expect(cards.statusCode).toBe(200);
    expect(cards.json().cards.map((c: { title: string }) => c.title)).toEqual(['a-card']);
    expect(cards.body).not.toContain('b-card');
  });

  it('does not touch support last_login_at, and the console list ignores support logins', async () => {
    await loginAs(B.companyId, good());
    const u = await db().query('select last_login_at from users where id = $1', [B.supportUserId]);
    expect(u.rows[0].last_login_at).toBeNull();
    await db().query("update users set last_login_at = now() where id = $1", [B.supportUserId]);
    const sa = await asUser(saId);
    const list = await env.app.inject({ method: 'GET', url: '/console/companies', ...sa });
    expect(list.json().companies.find((c: { id: string }) => c.id === B.companyId).lastLoginAt).toBeNull();
  });

  it("shows login_as_start in the company's history with the super admin marked; logout writes login_as_end", async () => {
    const { acting } = await loginAs(A.companyId, good());
    const admin = await asUser(A.adminId);
    const h = await env.app.inject({ method: 'GET', url: '/company/login-history', ...admin });
    const start = h.json().events.find((e: { outcome: string }) => e.outcome === 'login_as_start');
    expect(start.detail).toEqual({ actingSuperAdminId: saId, label: 'Platform support' });
    expect(start.userId).toBe(A.supportUserId);
    expect(start.email).toBe(`support+${A.companyId}@vertexlumia.invalid`);
    const out = await env.app.inject({ method: 'POST', url: '/auth/logout', ...acting! });
    expect(out.statusCode).toBe(200);
    const h2 = await env.app.inject({ method: 'GET', url: '/company/login-history', ...admin });
    const end = h2.json().events.find((e: { outcome: string }) => e.outcome === 'login_as_end');
    expect(end.detail).toEqual({ actingSuperAdminId: saId, label: 'Platform support' });
    expect(end.email).toBe(`support+${A.companyId}@vertexlumia.invalid`);
    expect(h2.json().events.find((e: { outcome: string }) => e.outcome === 'logout')).toBeUndefined();
  });

  it('is 404 from an acting session and for a non-super-admin', async () => {
    const { acting } = await loginAs(A.companyId, good());
    env.clock.advance(31_000);
    const r = await env.app.inject({
      method: 'POST', url: `/console/companies/${B.companyId}/login-as`, payload: { totp: good() }, ...acting!,
    });
    expect(r.statusCode).toBe(404);
    const ca = await asUser(A.adminId);
    const r2 = await env.app.inject({
      method: 'POST', url: `/console/companies/${B.companyId}/login-as`, payload: { totp: good() }, ...ca,
    });
    expect(r2.statusCode).toBe(404);
  });

  it('suspended company is 409 before TOTP: no session, no event, no cookie; super admin session still works', async () => {
    const S = await mkCompany('Suspended Co');
    await db().query("update companies set status = 'suspended' where id = $1", [S.companyId]);
    const sessions = () => db().query('select count(*)::int n from sessions').then((r) => r.rows[0].n);
    const before = await sessions();
    const sa = await asUser(saId);
    env.clock.advance(31_000);
    const r = await env.app.inject({
      method: 'POST', url: `/console/companies/${S.companyId}/login-as`, payload: { totp: good() }, ...sa,
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('company_suspended');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(await sessions()).toBe(before + 1); // only the super admin session made above
    const ev = await db().query("select 1 from login_events where company_id = $1 and outcome = 'login_as_start'", [S.companyId]);
    expect(ev.rowCount).toBe(0);
    expect((await env.app.inject({ method: 'GET', url: '/console/companies', ...sa })).statusCode).toBe(200);
  });

  it('unknown company is 404', async () => {
    expect((await loginAs(randomUUID(), good())).r.statusCode).toBe(404);
  });

  it('records acting_super_admin_id on cards and tags the audit event', async () => {
    const { acting } = await loginAs(A.companyId, good());
    const r = await env.app.inject({ method: 'POST', url: '/cards', payload: { title: 'acting-card', lane: 'General' }, ...acting! });
    expect(r.statusCode).toBe(201);
    const row = await withCompany(env.pools.data, A.companyId, async (c) =>
      (await c.query("select acting_super_admin_id from cards where title = 'acting-card'")).rows[0]);
    expect(row.acting_super_admin_id).toBe(saId);
    const au = await db().query("select detail from audit_events where action = 'card_created' and actor_user_id = $1", [A.supportUserId]);
    expect(au.rows[0].detail.actingSuperAdminId).toBe(saId);
    // normal session: null
    const admin = await asUser(A.adminId);
    await env.app.inject({ method: 'POST', url: '/cards', payload: { title: 'plain', lane: 'General', what: 'x' }, ...admin });
    const plain = await withCompany(env.pools.data, A.companyId, async (c) =>
      (await c.query("select acting_super_admin_id from cards where title = 'plain'")).rows[0]);
    expect(plain.acting_super_admin_id).toBeNull();
  });

  it('cards routes need a session', async () => {
    expect((await env.app.inject({ method: 'GET', url: '/cards' })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'POST', url: '/cards', payload: { title: 'x' } })).statusCode).toBe(401);
  });

  it('invite audit during an acting session carries actingSuperAdminId', async () => {
    const { acting } = await loginAs(A.companyId, good());
    const r = await env.app.inject({
      method: 'POST', url: '/company/users/invite', payload: { email: `n-${randomUUID()}@acme.test`, role: 'member' }, ...acting!,
    });
    expect(r.statusCode).toBe(201);
    const au = await db().query("select detail from audit_events where action = 'invite_created' and company_id = $1 order by created_at desc limit 1", [A.companyId]);
    expect(au.rows[0].detail.actingSuperAdminId).toBe(saId);
  });

  it('ends at 60 minutes even with activity every minute', async () => {
    const { acting } = await loginAs(A.companyId, good());
    const get = () => env.app.inject({ method: 'GET', url: '/cards', ...acting! });
    for (let i = 0; i < 59; i++) {
      env.clock.advance(60_000);
      expect((await get()).statusCode, `minute ${i + 1}`).toBe(200);
    }
    // ~59 min elapsed since creation; step to 60 min 1 s
    env.clock.advance(61_000);
    expect((await get()).statusCode).toBe(401);
  });
});
