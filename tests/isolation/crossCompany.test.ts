import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminUrl } from '../../src/config.js';
import { createCompany } from '../../src/companies.js';
import { storeNewSecret } from '../../src/auth/totp.js';
import { createSession } from '../../src/auth/sessions.js';
import { generateSync } from 'otplib';
import { hashPassword } from '../../src/auth/password.js';
import { CSRF_HEADER, SESSION_COOKIE } from '../../src/auth/sessions.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

// Cross-company isolation, exercised through HTTP only. Accounts are seeded straight into the
// control database (there is no public sign-up); every session comes from the real login flow:
// password, then the emailed code.
// console_role's column-level limits in the control database (no password_hash / totp_secret)
// are asserted in tests/console/console.test.ts ("console_role privileges").

let env: TestEnv;
const PW = 'correct horse battery staple';
let ipCounter = 0;
const nextIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

interface Actor {
  id: string;
  email: string;
  companyId: string;
  role: string;
  cookies: Record<string, string>;
  headers: Record<string, string>;
}
const actors: Record<'aAdmin' | 'aMember' | 'bAdmin' | 'bMember', Actor> = {} as never;

async function seedAndLogin(companyId: string, role: 'company_admin' | 'member', domain: string): Promise<Actor> {
  const email = `${role}-${randomUUID().slice(0, 8)}@${domain}`;
  const hash = await hashPassword(PW);
  const id = (
    await env.pools.control.query(
      'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
      [companyId, email, role, hash],
    )
  ).rows[0].id as string;
  const l = await env.app.inject({ method: 'POST', url: '/auth/login', remoteAddress: nextIp(), payload: { email, password: PW } });
  expect(l.statusCode).toBe(200);
  const mail = [...env.mailer.sent].reverse().find((m) => m.to === email)!;
  const code = /\b(\d{6})\b/.exec(mail.text)![1]!;
  const v = await env.app.inject({
    method: 'POST',
    url: '/auth/verify',
    remoteAddress: nextIp(),
    payload: { pendingId: l.json().pendingId, code },
  });
  expect(v.statusCode).toBe(200);
  const cookie = v.cookies.find((c) => c.name === SESSION_COOKIE)!;
  return {
    id,
    email,
    companyId,
    role,
    cookies: { [SESSION_COOKIE]: cookie.value },
    headers: { [CSRF_HEADER]: v.json().csrfToken as string },
  };
}

const call = (who: Actor, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  env.app.inject({ method, url, payload: payload as object, cookies: who.cookies, headers: who.headers });

let acmeId: string;
let globexId: string;

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
  // These suites assert exact card lists, so new companies start with an empty default set.
  await env.pools.consoleControl.query('delete from default_cards');
  acmeId = (await createCompany(env.pools.control, env.clock, { name: 'Acme' })).companyId;
  globexId = (await createCompany(env.pools.control, env.clock, { name: 'Globex' })).companyId;
  actors.aAdmin = await seedAndLogin(acmeId, 'company_admin', 'acme.test');
  actors.aMember = await seedAndLogin(acmeId, 'member', 'acme.test');
  actors.bAdmin = await seedAndLogin(globexId, 'company_admin', 'globex.test');
  actors.bMember = await seedAndLogin(globexId, 'member', 'globex.test');

  for (const [who, title] of [
    [actors.aAdmin, 'acme-card-1'],
    [actors.aMember, 'acme-card-2'],
    [actors.bAdmin, 'globex-card-1'],
    [actors.bMember, 'globex-card-2'],
  ] as const) {
    expect((await call(who, 'POST', '/cards', { title, lane: 'General', what: `${title}-body` })).statusCode).toBe(201);
  }
});
afterAll(async () => {
  await env.close();
});

const titles = (r: { json(): { cards: Array<{ title: string }> } }) => r.json().cards.map((c) => c.title).sort();

describe('cards', () => {
  it('each company sees only its own cards', async () => {
    for (const a of [actors.aAdmin, actors.aMember]) {
      const r = await call(a, 'GET', '/cards');
      expect(r.statusCode).toBe(200);
      expect(titles(r)).toEqual(['acme-card-1', 'acme-card-2']);
      expect(r.body).not.toContain('globex');
    }
    for (const b of [actors.bAdmin, actors.bMember]) {
      const r = await call(b, 'GET', '/cards');
      expect(titles(r)).toEqual(['globex-card-1', 'globex-card-2']);
      expect(r.body).not.toContain('acme');
    }
  });

  it('a company id in the request cannot place a card in another company', async () => {
    const r = await call(actors.aMember, 'POST', '/cards', {
      title: 'smuggled',
      lane: 'General',
      company_id: globexId,
      companyId: globexId,
    });
    // Unknown keys are rejected outright, so a company id can never ride along.
    expect(r.statusCode).toBe(400);
    expect(titles(await call(actors.bAdmin, 'GET', '/cards'))).not.toContain('smuggled');
    expect(titles(await call(actors.aAdmin, 'GET', '/cards'))).not.toContain('smuggled');
    expect((await call(actors.aAdmin, 'GET', `/cards?companyId=${globexId}`)).body).not.toContain('globex');
  });
});

describe('company users', () => {
  it('admin lists only their own company users', async () => {
    const r = await call(actors.aAdmin, 'GET', '/company/users');
    expect(r.statusCode).toBe(200);
    const ids = r.json().users.map((u: { id: string }) => u.id).sort();
    // Acme's admin, member and its platform-support user (created with the company); nobody else.
    expect(ids).toContain(actors.aAdmin.id);
    expect(ids).toContain(actors.aMember.id);
    const owners = await env.pools.control.query('select distinct company_id from users where id = any($1)', [ids]);
    expect(owners.rows.map((o) => o.company_id)).toEqual([acmeId]);
    expect(r.body).not.toContain('globex.test');
    expect(r.body).not.toContain(actors.bAdmin.id);
    const rb = await call(actors.bAdmin, 'GET', '/company/users');
    expect(rb.body).not.toContain('acme.test');
  });

  it('members cannot use admin routes', async () => {
    expect((await call(actors.aMember, 'GET', '/company/users')).statusCode).toBe(403);
    expect((await call(actors.aMember, 'GET', '/company/login-history')).statusCode).toBe(403);
    expect((await call(actors.aMember, 'DELETE', `/company/users/${actors.aAdmin.id}`)).statusCode).toBe(403);
    expect((await call(actors.aMember, 'DELETE', `/company/users/${actors.bAdmin.id}`)).statusCode).toBe(403);
  });

  it("DELETE of another company's user is 404 and changes nothing", async () => {
    for (const target of [actors.bAdmin, actors.bMember]) {
      const r = await call(actors.aAdmin, 'DELETE', `/company/users/${target.id}`);
      expect(r.statusCode).toBe(404);
      const st = await env.pools.control.query('select status from users where id = $1', [target.id]);
      expect(st.rows[0].status).toBe('active');
      expect((await call(target, 'GET', '/cards')).statusCode).toBe(200);
    }
    expect((await call(actors.bAdmin, 'DELETE', `/company/users/${randomUUID()}`)).statusCode).toBe(404);
  });

  it('a removal in one company never touches the other', async () => {
    const extra = await seedAndLogin(acmeId, 'member', 'acme.test');
    expect((await call(actors.aAdmin, 'DELETE', `/company/users/${extra.id}`)).statusCode).toBe(200);
    expect((await call(extra, 'GET', '/cards')).statusCode).toBe(401);
    expect((await call(actors.bAdmin, 'GET', '/cards')).statusCode).toBe(200);
  });
});

describe('login history', () => {
  it('shows only the caller company events', async () => {
    const r = await call(actors.aAdmin, 'GET', '/company/login-history');
    expect(r.statusCode).toBe(200);
    const events = r.json().events as Array<{ userId: string; email: string }>;
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.email).toMatch(/@acme\.test$/);
    expect(r.body).not.toContain('globex.test');
    expect(r.body).not.toContain(actors.bAdmin.id);
    const rb = await call(actors.bAdmin, 'GET', '/company/login-history');
    expect(rb.body).not.toContain('acme.test');
    expect(rb.json().events.length).toBeGreaterThan(0);
  });
});

describe('invitations', () => {
  const countInvites = async (email: string, companyId: string) =>
    (await env.pools.control.query('select count(*)::int n from invitations where lower(email) = $1 and company_id = $2', [email, companyId])).rows[0].n as number;

  it("an admin's invite lands in their own company only", async () => {
    const email = `new-${randomUUID().slice(0, 8)}@acme.test`;
    const r = await call(actors.aAdmin, 'POST', '/company/users/invite', { email, role: 'member' });
    expect(r.statusCode).toBe(201);
    expect(await countInvites(email, acmeId)).toBe(1);
    expect(await countInvites(email, globexId)).toBe(0);
    for (const path of ['/company/users', '/company/login-history']) {
      expect((await call(actors.bAdmin, 'GET', path)).body).not.toContain(email);
    }
  });

  it('a body carrying another company id is ignored', async () => {
    const email = `smuggle-${randomUUID().slice(0, 8)}@acme.test`;
    const r = await call(actors.aAdmin, 'POST', '/company/users/invite', {
      email,
      role: 'member',
      company_id: globexId,
      companyId: globexId,
    });
    expect(r.statusCode).toBe(201);
    expect(await countInvites(email, acmeId)).toBe(1);
    expect(await countInvites(email, globexId)).toBe(0);
    expect((await call(actors.bAdmin, 'GET', '/company/users')).body).not.toContain(email);
  });

  it('a member cannot invite', async () => {
    const email = `member-try-${randomUUID().slice(0, 8)}@acme.test`;
    const r = await call(actors.aMember, 'POST', '/company/users/invite', { email, role: 'member' });
    expect(r.statusCode).toBe(403);
    expect(await countInvites(email, acmeId)).toBe(0);
  });
});

describe('acting (log in as) session', () => {
  it('sees only the acted-on company, cannot chain, and is logged in that company only', async () => {
    const c = env.pools.control;
    const saId = (
      await c.query("insert into users (company_id, email, role, password_hash) values (null, $1, 'super_admin', $2) returning id", [
        `sa-${randomUUID().slice(0, 8)}@platform.test`,
        await hashPassword(PW),
      ])
    ).rows[0].id as string;
    const secret = (await storeNewSecret(c, saId, env.cfg.totpEncKey))!;
    await c.query('update users set totp_enabled = true where id = $1', [saId]);
    const sess = await createSession(c, env.clock, { userId: saId });
    const sa = { cookies: { [SESSION_COOKIE]: sess.token }, headers: { [CSRF_HEADER]: sess.session.csrfToken } };
    env.clock.advance(31_000);
    const totp = generateSync({ secret, epoch: Math.floor(env.clock.now().getTime() / 1000) });
    const r = await env.app.inject({ method: 'POST', url: `/console/companies/${acmeId}/login-as`, payload: { totp }, ...sa });
    expect(r.statusCode).toBe(200);
    const acting: Actor = {
      id: '',
      email: '',
      companyId: acmeId,
      role: 'acting',
      cookies: { [SESSION_COOKIE]: r.cookies.find((x) => x.name === SESSION_COOKIE)!.value },
      headers: { [CSRF_HEADER]: r.json().csrfToken as string },
    };

    const cards = await call(acting, 'GET', '/cards');
    expect(cards.statusCode).toBe(200);
    expect(titles(cards)).toContain('acme-card-1');
    expect(cards.body).not.toContain('globex');
    const users = await call(acting, 'GET', '/company/users');
    expect(users.statusCode).toBe(200);
    expect(users.body).not.toContain('globex.test');
    expect(users.body).not.toContain(actors.bAdmin.id);
    const hist = await call(acting, 'GET', '/company/login-history');
    expect(hist.statusCode).toBe(200);
    expect(hist.body).not.toContain('globex.test');
    expect(hist.body).not.toContain(actors.bAdmin.id);

    // cannot start another log in as, for either company
    for (const id of [globexId, acmeId]) {
      const t = generateSync({ secret, epoch: Math.floor(env.clock.now().getTime() / 1000) + 30 });
      expect((await call(acting, 'POST', `/console/companies/${id}/login-as`, { totp: t })).statusCode).toBe(404);
    }

    const ev = async (companyId: string) =>
      (await c.query("select count(*)::int n from login_events where company_id = $1 and outcome = 'login_as_start'", [companyId])).rows[0].n as number;
    expect(await ev(acmeId)).toBe(1);
    expect(await ev(globexId)).toBe(0);
    expect(hist.json().events.some((e: { outcome: string }) => e.outcome === 'login_as_start')).toBe(true);
    const hb = await call(actors.bAdmin, 'GET', '/company/login-history');
    expect(hb.json().events.some((e: { outcome: string }) => e.outcome === 'login_as_start')).toBe(false);
  });
});

describe('console', () => {
  // Route URLs are built before companies exist; the placeholder is swapped at call time.
  // Route URLs are built before companies exist; __GLOBEX__ is swapped at call time.
  const routes: Array<['GET' | 'POST' | 'PUT' | 'DELETE', string]> = [
    ['GET', '/console/companies'],
    ['POST', '/console/companies'],
    ['GET', `/console/companies/__GLOBEX__/users`],
    ['POST', `/console/companies/__GLOBEX__/suspend`],
    ['POST', `/console/companies/__GLOBEX__/login-as`],
    ['GET', `/console/companies/__GLOBEX__/limits`],
    ['PUT', `/console/companies/__GLOBEX__/limits`],
    ['PUT', `/console/companies/__GLOBEX__/model`],
    ['GET', '/console/default-limits'],
    ['PUT', '/console/default-limits'],
    ['GET', '/console/usage/total'],
    ['GET', '/console/ai-settings'],
    ['PUT', '/console/ai-settings/api-key'],
    ['DELETE', '/console/ai-settings/api-key'],
    ['PUT', '/console/ai-settings/default-model'],
  ];

  it('no company user (admin or member, either company) reaches any console route', async () => {
    for (const who of Object.values(actors)) {
      for (const [m, u] of routes) {
        const url = u.replace('__GLOBEX__', globexId);
        const r = await call(who, m, url, {});
        expect(r.statusCode, `${who.role} ${m} ${url}`).toBe(404);
      }
    }
  });

  it('login-as against another company is not possible for a company admin', async () => {
    const count = async () =>
      (await env.pools.control.query('select count(*)::int as n from sessions where login_as_by is not null')).rows[0].n as number;
    const before = await count();
    const r = await call(actors.aAdmin, 'POST', `/console/companies/${globexId}/login-as`, {});
    expect(r.statusCode).toBe(404);
    expect(await count()).toBe(before);
  });
});

describe('database roles', () => {
  it('console_role has zero table grants in the data database', async () => {
    // Connect as the admin so information_schema shows every grant, not only those visible to app_data.
    const admin = new pg.Client({ connectionString: adminUrl(env.cfg, env.cfg.dataDb) });
    await admin.connect();
    try {
      const r = await admin.query(
        "select count(*)::int as n from information_schema.role_table_grants where grantee = 'console_role'",
      );
      expect(r.rows[0].n).toBe(0);
      const acl = await admin.query(
        `select count(*)::int as n from pg_class c cross join lateral aclexplode(c.relacl) a
         join pg_roles ro on ro.oid = a.grantee
         where ro.rolname = 'console_role' and c.relnamespace = 'public'::regnamespace`,
      );
      expect(acl.rows[0].n).toBe(0);
    } finally {
      await admin.end();
    }
  });
});
