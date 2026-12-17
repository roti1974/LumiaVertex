import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { CSRF_HEADER, SESSION_COOKIE, createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { GENERAL_DEFAULT_SET } from '../../src/cards/defaultSets.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

// Default card set (console) and the first-load copy into a new company's board.
let env: TestEnv;
const db = () => env.pools.control;
type Who = { cookies: Record<string, string>; headers: Record<string, string> };

async function mkUser(companyId: string | null, role: string): Promise<string> {
  const r = await db().query(
    'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
    [companyId, `${role}-${randomUUID()}@x.test`, role, await hashPassword('correct horse battery staple')],
  );
  return r.rows[0].id;
}
async function as(userId: string, actingSuperAdminId?: string): Promise<Who> {
  const { token, session } = await createSession(db(), env.clock, { userId, actingSuperAdminId });
  return { cookies: { [SESSION_COOKIE]: token }, headers: { [CSRF_HEADER]: session.csrfToken } };
}
const call = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  env.app.inject({ method, url, payload: payload as object, cookies: who.cookies, headers: who.headers });
const titles = (cards: Array<{ title: string }>) => cards.map((c) => c.title);

let sa: Who;
let saId: string;

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
  saId = await mkUser(null, 'super_admin');
  sa = await as(saId);
});
afterAll(async () => {
  await env.close();
});

describe('default cards (console)', () => {
  it('copies only the assigned industry set and its skills at company creation', async () => {
    const industry = { industry: 'Supply chain', subIndustry: 'Freight forwarding' };
    const p = await call(sa, 'POST', '/console/default-card-sets', industry);
    expect(p.statusCode).toBe(201);
    const { id: setId } = p.json().set;
    expect((await call(sa, 'POST', '/console/default-card-sets', { ...industry, industry: 'supply chain' })).statusCode).toBe(409);
    const scope = `?setId=${setId}`;
    const fields = { title: 'Freight booking', lane: 'Operations', investigationGuide: 'Compare booked and shipped volumes.' };
    const added = await call(sa, 'POST', `/console/default-cards${scope}`, fields);
    expect(added.statusCode).toBe(201);
    const { card } = added.json();
    expect((await call(sa, 'GET', `/console/default-cards${scope}`)).json().cards).toEqual([card]);
    expect((await call(sa, 'GET', '/console/default-cards')).json().cards.some((item: { id: string }) => item.id === card.id)).toBe(false);
    expect((await call(sa, 'PUT', `/console/default-cards/${card.id}`, fields)).statusCode).toBe(404);

    const company = await call(sa, 'POST', '/console/companies', {
      name: 'Freight company', adminEmail: 'freight-test@example.test', defaultCardSetId: setId,
    });
    expect(company.statusCode).toBe(201);
    await call(sa, 'PUT', `/console/default-cards/${card.id}${scope}`, {
      ...fields, investigationGuide: 'Use the updated template.',
    });
    const admin = await as(await mkUser(company.json().companyId, 'company_admin'));
    const board = (await call(admin, 'GET', '/cards')).json().cards;
    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject(fields);
  });

  it('starts with the generic sample set', async () => {
    const r = await call(sa, 'GET', '/console/default-cards');
    expect(r.statusCode).toBe(200);
    const cards = r.json().cards;
    expect(cards).toHaveLength(12);
    expect(cards[0]).toMatchObject({ title: 'Quote turnaround', position: 1, status: 'idea' });
    for (const c of cards) expect(c.lane.length).toBeGreaterThan(0);
  });

  it('create, edit, delete and reorder round-trip, each audited', async () => {
    const created = await call(sa, 'POST', '/console/default-cards', { title: 'New one', lane: 'Ops', priority: 'low' });
    expect(created.statusCode).toBe(201);
    const card = created.json().card;
    expect(card).toMatchObject({ title: 'New one', lane: 'Ops', priority: 'low', status: 'idea', position: 13 });

    const edited = await call(sa, 'PUT', `/console/default-cards/${card.id}`, { title: 'Renamed', lane: 'Ops', notes: 'n' });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().card).toMatchObject({ title: 'Renamed', notes: 'n', priority: 'medium' });

    const ids: string[] = (await call(sa, 'GET', '/console/default-cards')).json().cards.map((c: { id: string }) => c.id);
    const reversed = [...ids].reverse();
    const ord = await call(sa, 'PUT', '/console/default-cards/order', { ids: reversed });
    expect(ord.statusCode).toBe(200);
    expect(ord.json().cards.map((c: { id: string }) => c.id)).toEqual(reversed);

    expect((await call(sa, 'DELETE', `/console/default-cards/${card.id}`)).statusCode).toBe(204);
    expect((await call(sa, 'DELETE', `/console/default-cards/${card.id}`)).statusCode).toBe(404);

    const au = await db().query(
      "select action from audit_events where action like 'default_card%' and actor_user_id = $1 and detail->>'setId' = $2 order by created_at",
      [saId, GENERAL_DEFAULT_SET],
    );
    expect(new Set(au.rows.map((r) => r.action))).toEqual(
      new Set(['default_card_created', 'default_card_updated', 'default_cards_reordered', 'default_card_deleted']),
    );
  });

  it('validates input and reorder sets', async () => {
    expect((await call(sa, 'POST', '/console/default-cards', { title: '', lane: 'Ops' })).statusCode).toBe(400);
    expect((await call(sa, 'POST', '/console/default-cards', { title: 'x', lane: 'Ops', status: 'done' })).statusCode).toBe(400);
    const ids: string[] = (await call(sa, 'GET', '/console/default-cards')).json().cards.map((c: { id: string }) => c.id);
    expect((await call(sa, 'PUT', '/console/default-cards/order', { ids: ids.slice(1) })).statusCode).toBe(400);
    expect((await call(sa, 'PUT', '/console/default-cards/order', { ids: [...ids, randomUUID()] })).statusCode).toBe(400);
    expect((await call(sa, 'PUT', '/console/default-cards/order', { ids: [ids[0], ...ids.slice(0, -1)] })).statusCode).toBe(400);
  });

  it('is hidden from company admins and acting sessions', async () => {
    const { companyId, supportUserId } = await createCompany(db(), env.clock, { name: 'Hidden' });
    const admin = await as(await mkUser(companyId, 'company_admin'));
    const acting = await as(supportUserId, saId);
    for (const who of [admin, acting]) {
      expect((await call(who, 'GET', '/console/default-cards')).statusCode).toBe(404);
      expect((await call(who, 'POST', '/console/default-cards', { title: 'x', lane: 'y' })).statusCode).toBe(404);
    }
    expect((await env.app.inject({ method: 'GET', url: '/console/default-cards' })).statusCode).toBe(404);
  });
});

describe('first board load', () => {
  it('copies the default set at creation time; later edits only reach later companies', async () => {
    const setNow = (await call(sa, 'GET', '/console/default-cards')).json().cards;
    const A = await createCompany(db(), env.clock, { name: 'Acme' });
    const first = setNow[0];
    await call(sa, 'PUT', `/console/default-cards/${first.id}`, { ...first, id: undefined, position: undefined, title: 'Edited later' });
    const B = await createCompany(db(), env.clock, { name: 'Globex' });

    const aCards = (await call(await as(await mkUser(A.companyId, 'member')), 'GET', '/cards')).json().cards;
    const bCards = (await call(await as(await mkUser(B.companyId, 'member')), 'GET', '/cards')).json().cards;
    expect(aCards).toHaveLength(setNow.length);
    expect(titles(aCards)).toContain(first.title);
    expect(titles(aCards)).not.toContain('Edited later');
    expect(titles(bCards)).toContain('Edited later');
    expect(titles(bCards)).not.toContain(first.title);
    expect(aCards.find((c: { title: string }) => c.title === first.title)).toMatchObject({
      lane: first.lane,
      stage: first.stage,
      what: first.what,
      position: first.position,
      version: 1,
    });
  });

  it('copies once, even with parallel first loads, and never again after cards are deleted', async () => {
    const C = await createCompany(db(), env.clock, { name: 'Initech' });
    const admin = await as(await mkUser(C.companyId, 'company_admin'));
    const loads = await Promise.all(Array.from({ length: 5 }, () => call(admin, 'GET', '/cards')));
    for (const r of loads) expect(r.statusCode).toBe(200);
    const cards = (await call(admin, 'GET', '/cards')).json().cards;
    const n = (await call(sa, 'GET', '/console/default-cards')).json().cards.length;
    expect(cards).toHaveLength(n);
    for (const c of cards) expect((await call(admin, 'DELETE', `/cards/${c.id}`)).statusCode).toBe(204);
    expect((await call(admin, 'GET', '/cards')).json().cards).toEqual([]);
  });

  it('an empty default set gives an empty board', async () => {
    for (const c of (await call(sa, 'GET', '/console/default-cards')).json().cards) {
      await call(sa, 'DELETE', `/console/default-cards/${c.id}`);
    }
    const D = await createCompany(db(), env.clock, { name: 'Umbrella' });
    expect((await call(await as(await mkUser(D.companyId, 'member')), 'GET', '/cards')).json().cards).toEqual([]);
  });
});

describe('structure', () => {
  it('the default-card console module never imports withCompany', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../../src/console/defaultCards.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/withCompany|pools\.data|seed\.js/);
  });
});
