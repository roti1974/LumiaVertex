import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const db = () => env.pools.control;

async function mkUser(companyId: string | null, role: string, totp = false) {
  const email = `${role}-${randomUUID()}@x.test`;
  const r = await db().query(
    'insert into users (company_id, email, role, password_hash, totp_enabled) values ($1,$2,$3,$4,$5) returning id',
    [companyId, email, role, await hashPassword('correct horse battery staple'), totp],
  );
  return { id: r.rows[0].id as string, email };
}
const cookie = (token: string) => ({ cookies: { vl_session: token } });

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

describe('GET /me', () => {
  it('is 401 without a session', async () => {
    const r = await env.app.inject({ method: 'GET', url: '/me' });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ error: 'unauthenticated' });
  });

  it('describes a company member', async () => {
    const c = await createCompany(db(), env.clock, { name: 'Acme' });
    const u = await mkUser(c.companyId, 'member', true);
    const { token, session } = await createSession(db(), env.clock, { userId: u.id });
    const r = await env.app.inject({ method: 'GET', url: '/me', ...cookie(token) });
    expect(r.statusCode).toBe(200);
    expect(r.json().csrfToken).toBe(session.csrfToken);
    expect(r.json()).toEqual({
      email: u.email,
      role: 'member',
      companyId: c.companyId,
      companyName: 'Acme',
      acting: null,
      totpEnabled: true,
      totpVerified: false,
      csrfToken: expect.any(String),
    });
  });

  it('describes a super admin with no company', async () => {
    const u = await mkUser(null, 'super_admin');
    const { token } = await createSession(db(), env.clock, { userId: u.id });
    const r = await env.app.inject({ method: 'GET', url: '/me', ...cookie(token) });
    expect(r.json()).toEqual({
      email: u.email,
      role: 'super_admin',
      companyId: null,
      companyName: null,
      acting: null,
      totpEnabled: false,
      totpVerified: false,
      csrfToken: expect.any(String),
    });
  });

  it('describes an acting session as the support user with the super admin email', async () => {
    const c = await createCompany(db(), env.clock, { name: 'Globex' });
    const support = await db().query('select id, email from users where company_id = $1 and role = $2', [c.companyId, 'support']);
    const sa = await mkUser(null, 'super_admin');
    const { token } = await createSession(db(), env.clock, {
      userId: support.rows[0].id,
      actingSuperAdminId: sa.id,
    });
    const r = await env.app.inject({ method: 'GET', url: '/me', ...cookie(token) });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.role).toBe('company_admin');
    expect(j.email).toBe(support.rows[0].email);
    expect(j.companyName).toBe('Globex');
    expect(j.acting).toEqual({ superAdminEmail: sa.email });
  });
});
