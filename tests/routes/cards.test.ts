import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { CSRF_HEADER, SESSION_COOKIE, createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const db = () => env.pools.control;

type Who = { id: string; email: string; cookies: Record<string, string>; headers: Record<string, string> };

async function mkUser(companyId: string, role: 'company_admin' | 'member'): Promise<Who> {
  const email = `${role}-${randomUUID()}@x.test`;
  const r = await db().query(
    'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
    [companyId, email, role, await hashPassword('correct horse battery staple')],
  );
  return session(r.rows[0].id, email);
}
async function session(userId: string, email: string, actingSuperAdminId?: string): Promise<Who> {
  const { token, session: s } = await createSession(db(), env.clock, { userId, actingSuperAdminId });
  return { id: userId, email, cookies: { [SESSION_COOKIE]: token }, headers: { [CSRF_HEADER]: s.csrfToken } };
}
const call = (who: Who, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  env.app.inject({ method, url, payload: payload as object, cookies: who.cookies, headers: who.headers });

let A: string;
let B: string;
let aAdmin: Who;
let aMember: Who;
let bAdmin: Who;

const full = {
  title: 'Faster quotes',
  lane: 'Sales',
  stage: 'Quote',
  what: 'Draft quotes automatically',
  examples: 'Example text',
  evidence: 'Evidence text',
  sourceProof: 'Source text',
  kpis: 'Quote turnaround',
  impactInputs: 'Inputs',
  impactResult: 'Result',
  notes: 'Notes',
  status: 'assessing',
  priority: 'high',
  position: 3,
};

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
  A = (await createCompany(db(), env.clock, { name: 'Acme' })).companyId;
  B = (await createCompany(db(), env.clock, { name: 'Globex' })).companyId;
  aAdmin = await mkUser(A, 'company_admin');
  aMember = await mkUser(A, 'member');
  bAdmin = await mkUser(B, 'company_admin');
});
afterAll(async () => {
  await env.close();
});

describe('cards', () => {
  it('create with all fields round-trips', async () => {
    const r = await call(aMember, 'POST', '/cards', full);
    expect(r.statusCode).toBe(201);
    const card = r.json().card;
    expect(card).toMatchObject({ ...full, version: 1, updatedBy: aMember.id });
    const list = await call(aAdmin, 'GET', '/cards');
    expect(list.json().cards.find((c: { id: string }) => c.id === card.id)).toMatchObject(full);
  });

  it('defaults optional fields', async () => {
    const r = await call(aMember, 'POST', '/cards', { title: 'Minimal', lane: 'Ops' });
    expect(r.json().card).toMatchObject({ status: 'idea', priority: 'medium', what: '', stage: '', position: 0 });
  });

  it('rejects bad input', async () => {
    expect((await call(aMember, 'POST', '/cards', { lane: 'Ops' })).statusCode).toBe(400);
    expect((await call(aMember, 'POST', '/cards', { title: 'x' })).statusCode).toBe(400);
    expect((await call(aMember, 'POST', '/cards', { title: 'x', lane: 'Ops', status: 'done' })).statusCode).toBe(400);
    expect((await call(aMember, 'POST', '/cards', { title: 'x', lane: 'Ops', notes: 'a'.repeat(10_001) })).statusCode).toBe(400);
    expect((await call(aMember, 'POST', '/cards', { title: 'x'.repeat(201), lane: 'Ops' })).statusCode).toBe(400);
  });

  it('patch with the current version bumps it and records only changed fields', async () => {
    const card = (await call(aMember, 'POST', '/cards', { title: 'Edit me', lane: 'Ops', notes: 'n' })).json().card;
    const r = await call(aAdmin, 'PATCH', `/cards/${card.id}`, { version: 1, title: 'Edited', notes: 'n', priority: 'low' });
    expect(r.statusCode).toBe(200);
    expect(r.json().card).toMatchObject({ title: 'Edited', priority: 'low', version: 2, updatedBy: aAdmin.id });
    const h = (await call(aMember, 'GET', `/cards/${card.id}/history`)).json().events;
    expect(h).toHaveLength(2);
    expect(h[0].userEmail).toBe(aMember.email);
    expect(h[1]).toMatchObject({
      userEmail: aAdmin.email,
      actingSuperAdmin: false,
      changes: { title: { from: 'Edit me', to: 'Edited' }, priority: { from: 'medium', to: 'low' } },
    });
    expect(Object.keys(h[1].changes).sort()).toEqual(['priority', 'title']);
  });

  it('a stale version gets 409 with the current card and changes nothing', async () => {
    const card = (await call(aMember, 'POST', '/cards', { title: 'Race', lane: 'Ops' })).json().card;
    expect((await call(aMember, 'PATCH', `/cards/${card.id}`, { version: 1, notes: 'first' })).statusCode).toBe(200);
    const r = await call(aAdmin, 'PATCH', `/cards/${card.id}`, { version: 1, notes: 'second' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: 'version_conflict', card: { notes: 'first', version: 2 } });
  });

  it('patch needs a version and rejects unknown keys', async () => {
    const card = (await call(aMember, 'POST', '/cards', { title: 'V', lane: 'Ops' })).json().card;
    expect((await call(aMember, 'PATCH', `/cards/${card.id}`, { notes: 'x' })).statusCode).toBe(400);
    expect((await call(aMember, 'PATCH', `/cards/${card.id}`, { version: 1, companyId: B })).statusCode).toBe(400);
  });

  it('only company admins can delete', async () => {
    const card = (await call(aMember, 'POST', '/cards', { title: 'Delete me', lane: 'Ops' })).json().card;
    expect((await call(aMember, 'DELETE', `/cards/${card.id}`)).statusCode).toBe(403);
    expect((await call(aAdmin, 'DELETE', `/cards/${card.id}`)).statusCode).toBe(204);
    expect((await call(aAdmin, 'GET', `/cards/${card.id}/history`)).statusCode).toBe(404);
    const au = await db().query("select 1 from audit_events where action = 'card_deleted' and detail->>'cardId' = $1", [card.id]);
    expect(au.rowCount).toBe(1);
  });

  it("company B cannot read, edit, delete or see history of A's card", async () => {
    const card = (await call(aMember, 'POST', '/cards', { title: 'Acme secret', lane: 'Ops' })).json().card;
    expect((await call(bAdmin, 'PATCH', `/cards/${card.id}`, { version: 1, title: 'hijack' })).statusCode).toBe(404);
    expect((await call(bAdmin, 'DELETE', `/cards/${card.id}`)).statusCode).toBe(404);
    expect((await call(bAdmin, 'GET', `/cards/${card.id}/history`)).statusCode).toBe(404);
    expect((await call(bAdmin, 'GET', '/cards')).body).not.toContain('Acme secret');
    const still = (await call(aAdmin, 'GET', '/cards')).json().cards.find((c: { id: string }) => c.id === card.id);
    expect(still).toMatchObject({ title: 'Acme secret', version: 1 });
  });

  it('flags edits made during log in as', async () => {
    const support = (await db().query("select id, email from users where company_id = $1 and role = 'support'", [A])).rows[0];
    const sa = (
      await db().query("insert into users (company_id, email, role) values (null, $1, 'super_admin') returning id", [
        `sa-${randomUUID()}@x.test`,
      ])
    ).rows[0].id;
    const acting = await session(support.id, support.email, sa);
    const card = (await call(aMember, 'POST', '/cards', { title: 'Acted', lane: 'Ops' })).json().card;
    expect((await call(acting, 'PATCH', `/cards/${card.id}`, { version: 1, notes: 'by support' })).statusCode).toBe(200);
    const h = (await call(aAdmin, 'GET', `/cards/${card.id}/history`)).json().events;
    expect(h[1]).toMatchObject({ actingSuperAdmin: true, userEmail: support.email });
  });

  it('needs a session', async () => {
    expect((await env.app.inject({ method: 'GET', url: '/cards' })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url: `/cards/${randomUUID()}/history` })).statusCode).toBe(401);
  });

  it('card_events is append-only for the application role', async () => {
    const card = (await call(aMember, 'POST', '/cards', { title: 'Audit', lane: 'Ops' })).json().card;
    const c = await env.pools.data.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.company_id', $1, true)", [A]);
      await expect(c.query('update card_events set changes = $1 where card_id = $2', ['{}', card.id])).rejects.toMatchObject({
        code: '42501',
      });
      await c.query('rollback');
    } finally {
      c.release();
    }
  });
});
