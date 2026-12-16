import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { createInvite } from '../../src/routes/invites.js';
import { seedSuperAdmin } from '../../src/seedSuperAdmin.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const HOUR = 3_600_000;
const PW = 'correct horse battery staple';
let ip = 0;
const nextIp = () => `10.1.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

const db = () => env.pools.control;
const tokenOf = (link: string) => link.split('/invite/')[1]!;
const accept = (token: string, password = PW) =>
  env.app.inject({ method: 'POST', url: '/invites/accept', remoteAddress: nextIp(), payload: { token, password } });

async function invite(companyId: string | null, email: string, role: 'super_admin' | 'company_admin' | 'member') {
  const { link } = await createInvite(db(), env.clock, {
    companyId, email, role, invitedBy: null, baseUrl: env.cfg.appBaseUrl,
  });
  return tokenOf(link);
}

async function asUser(userId: string) {
  const { token, session } = await createSession(db(), env.clock, { userId });
  return { cookies: { vl_session: token }, headers: { 'x-csrf-token': session.csrfToken } };
}

async function mkCompany(name: string) {
  const c = await createCompany(db(), env.clock, { name });
  const email = `admin-${randomUUID()}@${name.toLowerCase()}.test`;
  const u = await db().query(
    `insert into users (company_id, email, role, password_hash) values ($1,$2,'company_admin',$3) returning id`,
    [c.companyId, email, await hashPassword(PW)],
  );
  return { ...c, adminId: u.rows[0].id as string, adminEmail: email };
}

describe('invitation accept', () => {
  it('accepts once; the second accept is 410; user can then log in', async () => {
    const { companyId } = await mkCompany('Acme');
    const token = await invite(companyId, '  New.User@Acme.test ', 'member');
    const r = await accept(token);
    expect(r.statusCode).toBe(200);
    const u = await db().query("select email, role, company_id from users where email = 'new.user@acme.test'");
    expect(u.rows[0]).toMatchObject({ role: 'member', company_id: companyId });
    expect((await accept(token)).statusCode).toBe(410);
    const l = await env.app.inject({
      method: 'POST', url: '/auth/login', remoteAddress: nextIp(),
      payload: { email: 'new.user@acme.test', password: PW },
    });
    expect(l.json().step).toBe('code');
    expect(env.mailer.sent.some((m) => m.to === 'new.user@acme.test')).toBe(true);
  });

  it('stores only a hash of the token', async () => {
    const { companyId } = await mkCompany('Acme');
    const token = await invite(companyId, 'hash@acme.test', 'member');
    const rows = await db().query('select token_hash from invitations where email = $1', ['hash@acme.test']);
    expect(rows.rows[0].token_hash).not.toContain(token);
    expect(rows.rows[0].token_hash).toHaveLength(64);
  });

  it('expires after 72 hours', async () => {
    const { companyId } = await mkCompany('Acme');
    const token = await invite(companyId, 'late@acme.test', 'member');
    env.clock.advance(72 * HOUR + 60_000);
    expect((await accept(token)).statusCode).toBe(410);
    expect((await db().query("select 1 from users where email = 'late@acme.test'")).rowCount).toBe(0);
  });

  it('rejects a weak password with 400 and keeps the invite usable', async () => {
    const { companyId } = await mkCompany('Acme');
    const token = await invite(companyId, 'weak@acme.test', 'member');
    const r = await accept(token, 'short');
    expect(r.statusCode).toBe(400);
    expect(r.json().reason).toBe('too_short');
    expect((await accept(token)).statusCode).toBe(200);
  });

  it('409 when the email already has an account, invite not consumed', async () => {
    const { companyId, adminEmail } = await mkCompany('Acme');
    const token = await invite(companyId, adminEmail, 'member');
    expect((await accept(token)).statusCode).toBe(409);
    const inv = await db().query('select used_at from invitations where email = $1', [adminEmail]);
    expect(inv.rows[0].used_at).toBeNull();
  });

  it('writes audit events for created and accepted', async () => {
    const { companyId } = await mkCompany('Acme');
    const token = await invite(companyId, 'audit@acme.test', 'member');
    await accept(token);
    const a = await db().query(
      'select action from audit_events where company_id = $1 order by created_at, id', [companyId]);
    expect(a.rows.map((r) => r.action).sort()).toEqual(['invite_accepted', 'invite_created']);
  });
});

describe('company routes', () => {
  it('requires a session (401) and rejects members (403)', async () => {
    const c = await mkCompany('Acme');
    expect((await env.app.inject({ method: 'GET', url: '/company/users' })).statusCode).toBe(401);
    const m = await db().query(
      `insert into users (company_id, email, role, password_hash) values ($1,$2,'member',null) returning id`,
      [c.companyId, `m-${randomUUID()}@acme.test`]);
    const s = await asUser(m.rows[0].id);
    const r = await env.app.inject({
      method: 'POST', url: '/company/users/invite', ...s, payload: { email: 'x@acme.test', role: 'member' },
    });
    expect(r.statusCode).toBe(403);
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...s })).statusCode).toBe(403);
  });

  it('admin invites by email; link is mailed with the token', async () => {
    const c = await mkCompany('Acme');
    const s = await asUser(c.adminId);
    const r = await env.app.inject({
      method: 'POST', url: '/company/users/invite', ...s, payload: { email: ' Invitee@Acme.test', role: 'member' },
    });
    expect(r.statusCode).toBe(201);
    const mail = env.mailer.sent.filter((m) => m.to === 'invitee@acme.test').pop()!;
    const link = /(http\S+\/invite\/\S+)/.exec(mail.text)![1]!;
    expect(link.startsWith(`${env.cfg.appBaseUrl}/invite/`)).toBe(true);
    expect((await accept(tokenOf(link))).statusCode).toBe(200);
    const dup = await env.app.inject({
      method: 'POST', url: '/company/users/invite', ...s, payload: { email: 'invitee@acme.test', role: 'member' },
    });
    expect(dup.statusCode).toBe(409);
  });

  it('does not reveal accounts of other companies when inviting', async () => {
    const a = await mkCompany('Acme');
    const b = await mkCompany('Globex');
    await db().query(
      `insert into users (company_id, email, role, password_hash) values (null,'root@platform.test','super_admin',null)`);
    const s = await asUser(a.adminId);
    const inv = (email: string) =>
      env.app.inject({ method: 'POST', url: '/company/users/invite', ...s, payload: { email, role: 'member' } });
    const fresh = await inv('brand-new@acme.test');
    const before = env.mailer.sent.length;
    const other = await inv(b.adminEmail);
    const root = await inv('root@platform.test');
    expect(other.statusCode).toBe(fresh.statusCode);
    expect(other.body).toBe(fresh.body);
    expect(root.statusCode).toBe(fresh.statusCode);
    expect(root.body).toBe(fresh.body);
    expect(env.mailer.sent.length).toBe(before);
    const n = await db().query("select 1 from invitations where email in ($1, 'root@platform.test')", [b.adminEmail]);
    expect(n.rowCount).toBe(0);
    expect((await inv(a.adminEmail)).statusCode).toBe(409);
    await db().query("delete from users where email = 'root@platform.test'");
  });

  it('lists the support user as Platform support, which cannot log in by password', async () => {
    const c = await mkCompany('Acme');
    const s = await asUser(c.adminId);
    const r = await env.app.inject({ method: 'GET', url: '/company/users', ...s });
    const support = r.json().users.find((u: { id: string }) => u.id === c.supportUserId);
    expect(support.label).toBe('Platform support');
    const row = await db().query('select email, role, password_hash from users where id = $1', [c.supportUserId]);
    expect(row.rows[0]).toMatchObject({ email: `support+${c.companyId}@vertexlumia.invalid`, role: 'support', password_hash: null });
    const before = env.mailer.sent.length;
    for (const password of [PW, '', 'password']) {
      const l = await env.app.inject({
        method: 'POST', url: '/auth/login', remoteAddress: nextIp(),
        payload: { email: row.rows[0].email, password: password || 'x' },
      });
      expect(l.json().step).toBe('code');
    }
    expect(env.mailer.sent.length).toBe(before);
    // Cannot be removed or remove self.
    expect((await env.app.inject({ method: 'DELETE', url: `/company/users/${c.supportUserId}`, ...s })).statusCode).toBe(400);
    expect((await env.app.inject({ method: 'DELETE', url: `/company/users/${c.adminId}`, ...s })).statusCode).toBe(400);
  });

  it('admin of A cannot list or remove users of B (404)', async () => {
    const a = await mkCompany('Acme');
    const b = await mkCompany('Globex');
    const sa = await asUser(a.adminId);
    const list = await env.app.inject({ method: 'GET', url: '/company/users', ...sa });
    expect(list.json().users.map((u: { id: string }) => u.id)).not.toContain(b.adminId);
    expect((await env.app.inject({ method: 'DELETE', url: `/company/users/${b.adminId}`, ...sa })).statusCode).toBe(404);
    expect((await env.app.inject({ method: 'DELETE', url: `/company/users/not-a-uuid`, ...sa })).statusCode).toBe(404);
    const still = await db().query('select status from users where id = $1', [b.adminId]);
    expect(still.rows[0].status).toBe('active');
  });

  it('removing a user ends their session on the next request and is audited', async () => {
    const c = await mkCompany('Acme');
    const m = await db().query(
      `insert into users (company_id, email, role, password_hash) values ($1,$2,'member',null) returning id`,
      [c.companyId, `m-${randomUUID()}@acme.test`]);
    const victim = await asUser(m.rows[0].id);
    const admin = await asUser(c.adminId);
    // victim is a member: gets 403 (session alive) before removal
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...victim })).statusCode).toBe(403);
    const del = await env.app.inject({ method: 'DELETE', url: `/company/users/${m.rows[0].id}`, ...admin });
    expect(del.statusCode).toBe(200);
    expect((await env.app.inject({ method: 'GET', url: '/company/users', ...victim })).statusCode).toBe(401);
    const a = await db().query("select 1 from audit_events where action = 'user_removed' and company_id = $1", [c.companyId]);
    expect(a.rowCount).toBe(1);
  });

  it('login history lists only that company, newest first', async () => {
    const a = await mkCompany('Acme');
    const b = await mkCompany('Globex');
    for (const [co, e] of [[a.companyId, 'one'], [a.companyId, 'two'], [b.companyId, 'other']] as const) {
      await db().query(
        `insert into login_events (company_id, email, outcome, created_at) values ($1,$2,'password_ok',$3)`,
        [co, e, env.clock.now()]);
      env.clock.advance(1000);
    }
    const s = await asUser(a.adminId);
    const r = await env.app.inject({ method: 'GET', url: '/company/login-history', ...s });
    const emails = r.json().events.map((e: { email: string }) => e.email);
    expect(emails.slice(0, 2)).toEqual(['two', 'one']);
    expect(emails).not.toContain('other');
  });
});

describe('seed super admin', () => {
  it('twice creates one invite; accept then seed again does nothing', async () => {
    const config = { ...env.cfg, superAdminEmail: 'owner@example.test' };
    const deps = { db: db(), clock: env.clock, config };
    const link = await seedSuperAdmin(deps);
    expect(link).toContain('/invite/');
    expect(await seedSuperAdmin(deps)).toBeNull();
    expect((await db().query("select 1 from invitations where role = 'super_admin'")).rowCount).toBe(1);
    expect((await accept(tokenOf(link!))).statusCode).toBe(200);
    expect(await seedSuperAdmin(deps)).toBeNull();
    const su = await db().query("select company_id from users where role = 'super_admin'");
    expect(su.rows).toEqual([{ company_id: null }]);
  });
});
