import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImportError, importBoard, mapExportCard } from '../../src/cards/importBoard.js';
import { createCompany } from '../../src/companies.js';
import { withCompany } from '../../src/db/withCompany.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
let A: string;
let B: string;
const titlesOf = async (companyId: string) =>
  withCompany(env.pools.data, companyId, async (c) => (await c.query('select title from cards order by position')).rows.map((r) => r.title));
const run = (p: Partial<Parameters<typeof importBoard>[3]>) =>
  importBoard(env.pools.data, env.pools.control, env.clock, { companyName: 'Acme', cards: [], replace: false, ...p });

beforeAll(async () => {
  env = await makeTestEnv();
  A = (await createCompany(env.pools.control, env.clock, { name: 'Acme' })).companyId;
  B = (await createCompany(env.pools.control, env.clock, { name: 'Globex' })).companyId;
});
afterAll(async () => {
  await env.close();
});

describe('mapExportCard', () => {
  it('maps every field of the board export', () => {
    expect(
      mapExportCard(
        { title: 'T', what: 'W', ex: 'E', proof: 'P', ev: 'V', notes: 'N', pri: 'H', status: 'in progress', area: 'Sales', stage: 'Quote' },
        4,
      ),
    ).toEqual({
      title: 'T',
      what: 'W',
      examples: 'E',
      sourceProof: 'P',
      evidence: 'V',
      notes: 'N',
      investigationGuide: '',
      kpis: '',
      impactInputs: '',
      impactResult: '',
      priority: 'high',
      status: 'in_progress',
      lane: 'Sales',
      stage: 'Quote',
      position: 4,
    });
  });

  it('defaults lane, priority and unknown status', () => {
    expect(mapExportCard({ title: 'T', pri: 'Low', status: 'whatever' }, 0)).toMatchObject({
      lane: 'General',
      priority: 'low',
      status: 'idea',
    });
    expect(mapExportCard({ title: 'T', pri: 'M' }, 0).priority).toBe('medium');
  });

  it('replaces a name in every text field, whole words, any case', () => {
    const c = mapExportCard({ title: 'Acmeco quotes', what: 'ACMECO and acmeco-style', notes: 'Acmecorp stays', area: 'Acmeco ops' }, 0, [
      'Acmeco',
      'Globex',
    ]);
    expect(c.title).toBe('Globex quotes');
    expect(c.what).toBe('Globex and Globex-style');
    expect(c.notes).toBe('Acmecorp stays');
    expect(c.lane).toBe('Globex ops');
  });
});

describe('importBoard', () => {
  it('reports an invalid card by index and writes nothing', async () => {
    await expect(run({ cards: [{ title: 'ok' }, { title: '' }] })).rejects.toThrow(/card 1/);
    await expect(run({ cards: [{ title: 'ok' }, { title: '' }] })).rejects.toBeInstanceOf(ImportError);
    expect(await titlesOf(A)).toEqual([]);
  });

  it('imports into the named company only, and marks the board seeded', async () => {
    const r = await run({ cards: [{ title: 'one' }, { title: 'two' }] });
    expect(r.imported).toBe(2);
    expect(await titlesOf(A)).toEqual(['one', 'two']);
    expect(await titlesOf(B)).toEqual([]);
    const seeded = await withCompany(env.pools.data, A, async (c) => (await c.query('select 1 from board_state')).rowCount);
    expect(seeded).toBe(1);
    const au = await env.pools.control.query("select detail from audit_events where action = 'board_imported' and company_id = $1", [A]);
    expect(au.rows[0].detail).toEqual({ cards: 2, replaced: false });
  });

  it('refuses to add to existing cards without replace, and replaces with it', async () => {
    await expect(run({ cards: [{ title: 'three' }] })).rejects.toThrow(/already has 2 cards/);
    expect(await titlesOf(A)).toEqual(['one', 'two']);
    await run({ cards: [{ title: 'three' }], replace: true });
    expect(await titlesOf(A)).toEqual(['three']);
  });

  it('needs exactly one company with that name', async () => {
    await expect(run({ companyName: 'Nobody', cards: [{ title: 'x' }] })).rejects.toThrow(/no company/);
    await createCompany(env.pools.control, env.clock, { name: 'Twin' });
    await createCompany(env.pools.control, env.clock, { name: 'Twin' });
    await expect(run({ companyName: 'Twin', cards: [{ title: 'x' }] })).rejects.toThrow(/more than one/);
  });
});
