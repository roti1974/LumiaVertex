import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSession,
  getSession,
  revokeSession,
  revokeUserSessions,
  sessionPlugin,
  setSessionCookie,
} from '../../src/auth/sessions.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
let app: FastifyInstance;
const MIN = 60_000;

beforeAll(async () => {
  env = await makeTestEnv();
  app = Fastify();
  await app.register(sessionPlugin, { db: env.pools.control, clock: env.clock });
  app.post('/test/login', async (req, reply) => {
    const { token } = req.body as { token: string };
    setSessionCookie(reply, token);
    return { ok: true };
  });
  app.post('/test/change', async (req) => ({ ok: true, user: req.session?.userId ?? null }));
  app.get('/test/me', async (req) => ({ session: req.session }));
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await env.close();
});

async function makeUser(role = 'member'): Promise<{ userId: string; companyId: string }> {
  const company = await env.pools.control.query(
    "insert into companies (name) values ('Acme') returning id",
  );
  const companyId = company.rows[0].id as string;
  const user = await env.pools.control.query(
    'insert into users (company_id, email, role) values ($1, $2, $3) returning id',
    [companyId, `${randomUUID()}@acme.test`, role],
  );
  return { userId: user.rows[0].id, companyId };
}

const create = (userId: string, extra: object = {}) =>
  createSession(env.pools.control, env.clock, { userId, ...extra });
const get = (token: string) => getSession(env.pools.control, env.clock, token);

describe('sessions', () => {
  it('creates a session, stores only the token hash, and returns it', async () => {
    const { userId, companyId } = await makeUser();
    const { token, session } = await create(userId);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(session).toMatchObject({ userId, companyId, role: 'member', actingSuperAdminId: null });
    expect(session.csrfToken.length).toBeGreaterThan(20);
    const rows = (await env.pools.control.query('select * from sessions where user_id = $1', [userId])).rows;
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(await get(token)).toMatchObject({ id: session.id, csrfToken: session.csrfToken });
  });

  it('returns null for an unknown token', async () => {
    expect(await get('nope')).toBeNull();
  });

  it('expires after 31 minutes idle', async () => {
    const { userId } = await makeUser();
    const { token } = await create(userId);
    env.clock.advance(31 * MIN);
    expect(await get(token)).toBeNull();
  });

  it('slides the idle expiry on activity', async () => {
    const { userId } = await makeUser();
    const { token } = await create(userId);
    for (let i = 0; i < 3; i++) {
      env.clock.advance(20 * MIN);
      expect(await get(token)).not.toBeNull();
    }
  });

  it('ends at the 12 hour absolute limit despite activity every 10 minutes', async () => {
    const { userId } = await makeUser();
    const { token } = await create(userId);
    let elapsed = 0;
    while (elapsed < 12 * 60 - 10) {
      env.clock.advance(10 * MIN);
      elapsed += 10;
      expect(await get(token)).not.toBeNull();
    }
    env.clock.advance(11 * MIN); // 12 h 1 min
    expect(await get(token)).toBeNull();
  });

  it('honours absoluteMinutes and acting-as fields', async () => {
    const admin = await makeUser('super_admin');
    const target = await makeUser();
    const { token, session } = await create(admin.userId, {
      actingSuperAdminId: admin.userId,
      actingCompanyId: target.companyId,
      absoluteMinutes: 60,
    });
    expect(session).toMatchObject({
      companyId: target.companyId,
      actingSuperAdminId: admin.userId,
      role: 'super_admin',
    });
    for (let i = 0; i < 5; i++) {
      env.clock.advance(10 * MIN);
      expect(await get(token)).not.toBeNull();
    }
    env.clock.advance(11 * MIN); // 61 min
    expect(await get(token)).toBeNull();
  });

  it('exposes the support role as company_admin', async () => {
    const { userId } = await makeUser('support');
    expect((await create(userId)).session.role).toBe('company_admin');
  });

  it('is null after revokeUserSessions and after revokeSession', async () => {
    const { userId } = await makeUser();
    const a = await create(userId);
    const b = await create(userId);
    await revokeSession(env.pools.control, a.token);
    expect(await get(a.token)).toBeNull();
    expect(await get(b.token)).not.toBeNull();
    await revokeUserSessions(env.pools.control, userId);
    expect(await get(b.token)).toBeNull();
  });

  it('is null once the user is removed', async () => {
    const { userId } = await makeUser();
    const { token } = await create(userId);
    await env.pools.control.query("update users set status = 'removed' where id = $1", [userId]);
    expect(await get(token)).toBeNull();
  });

  it('is null once the company is suspended', async () => {
    const { userId, companyId } = await makeUser();
    const { token } = await create(userId);
    await env.pools.control.query("update companies set status = 'suspended' where id = $1", [companyId]);
    expect(await get(token)).toBeNull();
  });
});

describe('sessionPlugin', () => {
  it('sets the cookie with HttpOnly, Secure, SameSite=Strict, Path=/', async () => {
    const res = await app.inject({ method: 'POST', url: '/test/login', payload: { token: 'abc' } });
    const c = String(res.headers['set-cookie']);
    expect(c).toContain('vl_session=abc');
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/Secure/i);
    expect(c).toMatch(/SameSite=Strict/i);
    expect(c).toMatch(/Path=\//i);
  });

  it('attaches request.session from the cookie, null without one', async () => {
    const { userId } = await makeUser();
    const { token, session } = await create(userId);
    const ok = await app.inject({ method: 'GET', url: '/test/me', cookies: { vl_session: token } });
    expect(ok.json().session.id).toBe(session.id);
    const anon = await app.inject({ method: 'GET', url: '/test/me' });
    expect(anon.json().session).toBeNull();
  });

  it('rejects state-changing requests without a matching CSRF header with 403', async () => {
    const { userId } = await makeUser();
    const { token, session } = await create(userId);
    const cookies = { vl_session: token };
    const none = await app.inject({ method: 'POST', url: '/test/change', cookies, payload: {} });
    expect(none.statusCode).toBe(403);
    const wrong = await app.inject({
      method: 'POST', url: '/test/change', cookies, payload: {}, headers: { 'x-csrf-token': 'wrong' },
    });
    expect(wrong.statusCode).toBe(403);
    const good = await app.inject({
      method: 'POST', url: '/test/change', cookies, payload: {},
      headers: { 'x-csrf-token': session.csrfToken },
    });
    expect(good.statusCode).toBe(200);
  });

  it('does not require CSRF when there is no session (login routes)', async () => {
    const res = await app.inject({ method: 'POST', url: '/test/change', payload: {} });
    expect(res.statusCode).toBe(200);
  });
});
