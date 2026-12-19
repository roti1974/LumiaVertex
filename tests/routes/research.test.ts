import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CSRF_HEADER, createSession, SESSION_COOKIE } from '../../src/auth/sessions.js';
import { runResearch, verifyResearch, type SourceMetric } from '../../src/cards/research.js';
import { createCompany } from '../../src/companies.js';
import { encryptForCompany } from '../../src/crypto/companyKey.js';
import { encryptSecret } from '../../src/crypto/gcm.js';
import { withCompany } from '../../src/db/withCompany.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

const metric: SourceMetric = {
  label: 'Median quote turnaround', value: 4.5, unit: 'hours', eligible: 3, total: 4,
  file: 'Quotes.xlsx', sheet: 'Opportunities', field: 'Hours cost table → price sent',
  calculation: 'Median of observed durations', fromDate: '2026-05-01', throughDate: '2026-05-08',
};
const answers = [
  ['Summarize quote turnaround for me', 'This card examines how long it takes to send a quote.', []],
  ['What historical quote timing did the file show?', 'The timing comes from the historical workbook sample.', [0]],
  ['Has Sh reduced quote delays?', 'The supplied sample cannot establish an outcome for Sh.', []],
] as const;
const provider = vi.hoisted(() => ({ countTokens: vi.fn(), create: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = provider; } }));
const runner = vi.fn<typeof runResearch>(async (_options, input) => {
  const question = (input.context as { question: string }).question;
  const answer = answers.find(([prompt]) => prompt === question);
  return verifyResearch(answer ? { text: answer[1], evidence: answer[2] }
    : { text: 'Verify the quote handoff.', evidence: [0] }, input.metrics);
});
let env: TestEnv;
type Auth = { cookies: Record<string, string>; headers: Record<string, string> };
let first: Auth, outside: Auth, cardId: string;

async function company(name: string, reference: boolean) {
  const { companyId, supportUserId } = await createCompany(env.pools.consoleControl, env.clock, { name });
  if (reference) {
    await env.pools.consoleControl.query('insert into base_company (company_id) values ($1)', [companyId]);
    const context = encryptForCompany(JSON.stringify({ board: {}, documents: [
      { name: 'Quote guide.md', text: 'Quote turnaround measures the time from receipt to sending the quote.' },
    ], metrics: [metric] }), env.cfg.connectorEncKey, companyId);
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
  first = await company('Base Company', true);
  outside = await company('Sh', false);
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

it.each(answers)('passes Base Company question %s with sample context', async (question, answer, references) => {
  const url = `/cards/${cardId}/research`;
  const id = randomUUID();
  const start = await env.app.inject({ ...first, method: 'POST', url, payload: { id, kind: 'chat', question } });
  expect(start.statusCode).toBe(202);
  await vi.waitFor(async () => {
    const state = await env.app.inject({ ...first, method: 'GET', url });
    const run = state.json().runs.find((entry: { id: string }) => entry.id === id);
    expect(run).toMatchObject({ question, status: 'completed', result: { text: answer, evidence: references.map(() => metric) } });
  });
  expect(runner.mock.lastCall?.[1]).toMatchObject({ context: { question, card: { title: 'Quote turnaround' } }, metrics: [metric] });
  expect(runner.mock.lastCall?.[1]).toMatchObject({ context: { guidance: [{ name: 'Quote guide.md' }] } });
});

it.each([
  ['valid evidence', 'end_turn', '{"intent":"evidence","evidence":[0,0]}', 'completed'],
  ['unknown evidence', 'end_turn', '{"intent":"evidence","evidence":[8]}', 'failed'],
  ['invented figure', 'end_turn', '{"intent":"evidence","text":"Sh saved 20 hours.","evidence":[]}', 'failed'],
  ['invented qualitative finding', 'end_turn', '{"intent":"evidence","text":"Sh has reduced quote delays.","evidence":[]}', 'failed'],
  ['truncated output', 'max_tokens', '{"intent":"evidence","evidence":[0]}', 'failed'],
  ['invalid JSON', 'end_turn', 'Here is some prose', 'failed'],
])('processes provider output with %s', async (_label, stop_reason, text, status) => {
  runner.mockImplementationOnce(runResearch);
  provider.countTokens.mockResolvedValueOnce({ input_tokens: 50 });
  provider.create.mockResolvedValueOnce({ stop_reason, content: [{ type: 'text', text }], usage: { input_tokens: 50, output_tokens: 20 } });
  const url = `/cards/${cardId}/research`;
  const id = randomUUID();
  const question = 'What can the historical quote data tell me?';
  const start = await env.app.inject({ ...first, method: 'POST', url, payload: { id, kind: 'chat', question } });
  expect(start.statusCode).toBe(202);
  await vi.waitFor(async () => {
    const response = await env.app.inject({ ...first, method: 'GET', url });
    const run = response.json().runs.find((entry: { id: string }) => entry.id === id);
    expect(run).toMatchObject(status === 'completed'
      ? { status, result: { text: expect.stringContaining('historical sample measurements'), evidence: [metric] } }
      : { status, result: null, error: 'research_failed' });
  });
  const request = provider.create.mock.lastCall?.[0];
  expect(JSON.parse(request.messages[0].content)).toMatchObject({ context: {
    question, card: { title: 'Quote turnaround' }, guidance: [{ name: 'Quote guide.md' }],
  }, metrics: [metric] });
  expect(request.system).toContain('historical sample evidence as live company results');
  expect(request.messages[0].content).not.toContain('test-key');
});

it.each(['', '   ', 'x'.repeat(1501)])('rejects an invalid Chat question of length %s before calling AI', async (question) => {
  const count = runner.mock.calls.length;
  const response = await env.app.inject({ ...first, method: 'POST', url: `/cards/${cardId}/research`,
    payload: { id: randomUUID(), kind: 'chat', question } });
  expect(response.statusCode).toBe(400);
  expect(runner.mock.calls).toHaveLength(count);
});

it('blocks Play and Chat on a Sh card without a verified connection', async () => {
  const card = await env.app.inject({ ...outside, method: 'POST', url: '/cards', payload: { title: 'Quote turnaround', lane: 'Quote' } });
  expect(card.statusCode).toBe(201);
  const url = `/cards/${card.json().card.id}/research`;
  const count = runner.mock.calls.length;
  for (const kind of ['play', 'chat']) {
    const start = await env.app.inject({ ...outside, method: 'POST', url,
      payload: { id: randomUUID(), kind, question: kind === 'chat' ? 'What evidence do we have?' : '' } });
    expect(start.statusCode).toBe(409);
    expect(start.json()).toEqual({ error: 'system_connection_required' });
  }
  expect(runner.mock.calls).toHaveLength(count);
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
