import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CSRF_HEADER, createSession, SESSION_COOKIE } from '../../src/auth/sessions.js';
import { verifyResearch, type SourceMetric } from '../../src/cards/research.js';
import { createCompany } from '../../src/companies.js';
import { encryptForCompany } from '../../src/crypto/companyKey.js';
import { encryptSecret } from '../../src/crypto/gcm.js';
import { withCompany } from '../../src/db/withCompany.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

const metric: SourceMetric = {
  label: 'Median quote turnaround', value: 4.5, unit: 'hours', eligible: 3, total: 4,
  file: 'Quotes.xlsx', sheet: 'Opportunities', field: 'Hours after cost table',
  calculation: 'Median of observed durations', fromDate: '2026-05-01', throughDate: '2026-05-08',
};
const runner = vi.fn(async () => verifyResearch({ text: 'Verify the quote handoff.', evidence: [0] }, [metric]));
let env: TestEnv;
type Auth = { cookies: Record<string, string>; headers: Record<string, string> };
let first: Auth, outside: Auth, cardId: string;

async function company(name: string, reference: boolean) {
  const { companyId, supportUserId } = await createCompany(env.pools.consoleControl, env.clock, { name });
  if (reference) {
    const context = encryptForCompany(JSON.stringify({ board: {}, documents: [], metrics: [metric] }), env.cfg.connectorEncKey, companyId);
    await withCompany(env.pools.data, companyId, (c) => c.query(
      `insert into sample_reference (company_id, industry, sub_industry, fingerprint, context_enc)
       values ($1, 'Supply chain', 'Freight forwarding', 'testing', $2)`, [companyId, context],
    ));
  }
  const { token, session } = await createSession(env.pools.control, env.clock, { userId: supportUserId });
  return { cookies: { [SESSION_COOKIE]: token }, headers: { [CSRF_HEADER]: session.csrfToken } };
}

beforeAll(async () => {
  env = await makeTestEnv({ researchRunner: runner });
  await env.pools.consoleControl.query('update ai_settings set api_key_enc = $1',
    [encryptSecret('test-key', env.cfg.settingsEncKey)]);
  first = await company('Sample', true);
  outside = await company('Outside company', false);
  const card = await env.app.inject({
    ...first, method: 'POST', url: '/cards', payload: { title: 'Quote turnaround', lane: 'Quote' },
  });
  expect(card.statusCode).toBe(201);
  cardId = card.json().card.id;
});

afterAll(async () => { await env?.close(); });

it('runs Play once, keeps a verified draft, exports it, and scopes evidence to the tenant', async () => {
  const url = `/cards/${cardId}/research`;
  const id = randomUUID();
  const payload = { id, kind: 'play', question: '' };
  expect((await env.app.inject({ ...outside, method: 'POST', url, payload })).statusCode).toBe(404);
  expect((await env.app.inject({ ...first, method: 'POST', url, payload })).statusCode).toBe(202);
  await vi.waitFor(async () => {
    const state = await env.app.inject({ ...first, method: 'GET', url });
    expect(state.json().runs[0]).toMatchObject({ cardVersion: 1, status: 'completed', result: { evidence: [metric] } });
  });
  expect((await env.app.inject({ ...first, method: 'POST', url, payload })).statusCode).toBe(202);
  expect(runner).toHaveBeenCalledTimes(1);
  const list = await env.app.inject({ ...first, method: 'GET', url: '/cards' });
  expect(list.json().cards.find((card: { id: string }) => card.id === cardId)).toMatchObject({ version: 1, notes: '' });
  const download = `${url}/${id}/evidence.xlsx`;
  const workbook = await env.app.inject({ ...first, method: 'GET', url: download });
  expect(workbook.statusCode).toBe(200);
  expect(workbook.rawPayload.subarray(0, 2).toString()).toBe('PK');
  expect(workbook.rawPayload.toString()).toContain('<v>4.5</v>');
  expect((await env.app.inject({ ...outside, method: 'GET', url: download })).statusCode).toBe(404);
});

it('rejects out-of-range references and inline numeric claims', () => {
  expect(() => verifyResearch({ text: 'Faster quotes', evidence: [1] }, [metric])).toThrow('Unknown evidence');
  expect(() => verifyResearch({ text: 'Faster by 24 hours', evidence: [] }, [metric])).toThrow('Unverified figure');
});

it('lets the sample admin edit the company skill with version checks', async () => {
  const url = `/cards/${cardId}/research/company-skill`;
  const payload = { text: 'Measure quote speed from cost-table completion to sending the price.', version: 1 };
  expect((await env.app.inject({ ...outside, method: 'PUT', url, payload })).statusCode).toBe(409);
  const saved = await env.app.inject({ ...first, method: 'PUT', url, payload });
  expect(saved.statusCode).toBe(200);
  expect(saved.json().companySkill).toMatchObject({ text: payload.text, version: 2 });
  expect((await env.app.inject({ ...first, method: 'PUT', url, payload })).statusCode).toBe(409);
  const state = await env.app.inject({ ...first, method: 'GET', url: `/cards/${cardId}/research` });
  expect(state.json().reference.companySkill).toEqual(saved.json().companySkill);
});
