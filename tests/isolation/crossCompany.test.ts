import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminUrl } from '../../src/config.js';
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
  const q = env.pools.control.query.bind(env.pools.control);
  acmeId = (await q("insert into companies (name) values ('Acme') returning id")).rows[0].id;
  globexId = (await q("insert into companies (name) values ('Globex') returning id")).rows[0].id;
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
    expect((await call(who, 'POST', '/cards', { title, body: `${title}-body` })).statusCode).toBe(201);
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
      company_id: globexId,
      companyId: globexId,
    });
    expect(r.statusCode).toBe(201);
    expect(titles(await call(actors.bAdmin, 'GET', '/cards'))).not.toContain('smuggled');
    expect(titles(await call(actors.aAdmin, 'GET', '/cards'))).toContain('smuggled');
    expect((await call(actors.aAdmin, 'GET', `/cards?companyId=${globexId}`)).body).not.toContain('globex');
  });
});

describe('company users', () => {
  it('admin lists only their own company users', async () => {
    const r = await call(actors.aAdmin, 'GET', '/company/users');
    expect(r.statusCode).toBe(200);
    const ids = r.json().users.map((u: { id: string }) => u.id).sort();
    expect(ids).toEqual([actors.aAdmin.id, actors.aMember.id].sort());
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
    const r = await call(actors.aAdmin, 'POST', `/console/companies/${globexId}/login-as`, {});
    expect(r.statusCode).toBe(404);
    const n = await env.pools.control.query("select count(*)::int as n from sessions where login_as_by is not null");
    expect(n.rows[0].n).toBe(0);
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
