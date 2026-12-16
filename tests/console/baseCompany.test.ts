import { afterAll, beforeAll, expect, it } from 'vitest';
import { CSRF_HEADER, createSession, SESSION_COOKIE } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { withCompany } from '../../src/db/withCompany.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const packageData = {
  format: 'vertex-freight-reference-v1',
  cards: [{ title: 'Quote turnaround', area: 'Sales' }],
  files: [{ name: 'Quotes.xlsx', contents: Buffer.from('private source').toString('base64') }],
  context: { board: {}, documents: [], metrics: [], workbooks: [{ file: 'Quotes.xlsx', sheets: ['Quotes'] }] },
};

beforeAll(async () => { env = await makeTestEnv(); });
afterAll(async () => { await env?.close(); });

async function auth(userId: string) {
  const { token, session } = await createSession(env.pools.control, env.clock, { userId });
  return { cookies: { [SESSION_COOKIE]: token }, headers: { [CSRF_HEADER]: session.csrfToken } };
}

it('imports one private reference tenant, allows retry, and publishes a separate industry guide', async () => {
  const admin = (await env.pools.control.query<{ id: string }>(
    "insert into users (email, role) values ('base-admin@example.test', 'super_admin') returning id",
  )).rows[0]!;
  const consoleAuth = await auth(admin.id);
  const outsider = await createCompany(env.pools.consoleControl, env.clock, { name: 'Outside' });
  const companyAuth = await auth(outsider.supportUserId);
  const request = { method: 'POST' as const, url: '/console/base-company/import', payload: packageData };
  expect((await env.app.inject({ ...request, ...companyAuth })).statusCode).toBe(404);
  const first = await env.app.inject({ ...request, ...consoleAuth });
  expect(first.statusCode).toBe(200);
  const result = first.json();
  expect(result).toMatchObject({ name: 'Base Company', imported: true, cards: 1, files: 1 });
  expect((await env.app.inject({ ...request, ...consoleAuth })).json()).toEqual({ ...result, imported: false });
  const view = await env.app.inject({ ...consoleAuth, url: '/console/base-company' });
  expect(view.json()).toMatchObject({
    id: result.id,
    summary: { industry: 'Supply chain', subIndustry: 'Freight forwarding', cards: 1, files: ['Quotes.xlsx'] },
    guides: [{ industry: 'Supply chain', subIndustry: 'Freight forwarding' }],
  });
  expect(view.body).not.toContain(packageData.files[0]!.contents);
  expect((await withCompany(env.pools.data, outsider.companyId, (c) => c.query('select * from sample_reference_files'))).rowCount).toBe(0);
  expect((await env.app.inject({ ...companyAuth, url: '/console/base-company' })).statusCode).toBe(404);
});
