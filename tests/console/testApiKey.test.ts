import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { CSRF_HEADER, SESSION_COOKIE, createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import { classifyError, type KeyChecker } from '../../src/console/testApiKey.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
let app: FastifyInstance;
const KEY = 'sk-ant-test-SECRETVALUE-1234';
let behaviour: (key: string, model: string) => Promise<void> = async () => {};
const seen: Array<{ key: string; model: string }> = [];
const checker: KeyChecker = {
  async check(key, model) {
    seen.push({ key, model });
    await behaviour(key, model);
  },
};

type Who = { cookies: Record<string, string>; headers: Record<string, string> };
async function as(userId: string, acting?: string): Promise<Who> {
  const { token, session } = await createSession(env.pools.control, env.clock, { userId, actingSuperAdminId: acting });
  return { cookies: { [SESSION_COOKIE]: token }, headers: { [CSRF_HEADER]: session.csrfToken } };
}
const mkUser = async (companyId: string | null, role: string) =>
  (await env.pools.control.query('insert into users (company_id, email, role) values ($1,$2,$3) returning id', [companyId, `${role}-${randomUUID()}@x.test`, role]))
    .rows[0].id as string;
const call = (who: Who, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, cookies: who.cookies, headers: who.headers });

let sa: Who;
let saId: string;

// The SDK's error classes, built the way the SDK builds them from an HTTP answer.
const apiError = (status: number, message: string) =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, new Headers());

beforeAll(async () => {
  env = await makeTestEnv();
  app = buildApp({ pools: env.pools, clock: env.clock, mailer: env.mailer, config: env.cfg, keyChecker: checker });
  await app.ready();
  saId = await mkUser(null, 'super_admin');
  sa = await as(saId);
});
afterAll(async () => {
  await app.close();
  await env.close();
});
beforeEach(() => {
  behaviour = async () => {};
  seen.length = 0;
  env.clock.advance(61_000); // fresh rate-limit window per test
});

describe('POST /console/ai-settings/test-key', () => {
  it('says so when no key is saved, without calling Anthropic', async () => {
    const r = await call(sa, 'POST', '/console/ai-settings/test-key', {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: false, reason: 'no_key' });
    expect(seen).toHaveLength(0);
  });

  it('tests the saved key with the default model, or the model given, and never returns the key', async () => {
    expect((await call(sa, 'PUT', '/console/ai-settings/api-key', { apiKey: KEY })).statusCode).toBe(200);
    await call(sa, 'PUT', '/console/ai-settings/default-model', { model: 'claude-opus-5-5' });
    const ok = await call(sa, 'POST', '/console/ai-settings/test-key', {});
    expect(ok.json()).toEqual({ ok: true, model: 'claude-opus-5-5' });
    expect(seen[0]).toEqual({ key: KEY, model: 'claude-opus-5-5' });
    expect(ok.body).not.toContain('SECRETVALUE');

    await call(sa, 'POST', '/console/ai-settings/test-key', { model: 'claude-haiku-5-5' });
    expect(seen[1]!.model).toBe('claude-haiku-5-5');

    const au = await env.pools.control.query("select detail from audit_events where action = 'ai_api_key_tested' order by created_at");
    expect(au.rows.at(-1)!.detail).toEqual({ model: 'claude-haiku-5-5', ok: true, reason: null });
    expect(JSON.stringify(au.rows)).not.toContain('SECRETVALUE');
  });

  it('reports a failure with a fixed message, not Anthropic’s text', async () => {
    behaviour = async () => {
      throw apiError(401, `invalid x-api-key ${KEY}`);
    };
    const r = await call(sa, 'POST', '/console/ai-settings/test-key', {});
    expect(r.json()).toMatchObject({ ok: false, reason: 'invalid_key' });
    expect(r.body).not.toContain('SECRETVALUE');
    expect(r.body).not.toContain('x-api-key');
  });

  it('rejects a malformed model name', async () => {
    expect((await call(sa, 'POST', '/console/ai-settings/test-key', { model: 'Bad Model!' })).statusCode).toBe(400);
  });

  it('is hidden from company users and acting sessions', async () => {
    const { companyId, supportUserId } = await createCompany(env.pools.control, env.clock, { name: 'Acme' });
    const admin = await as(await mkUser(companyId, 'company_admin'));
    const acting = await as(supportUserId, saId);
    for (const who of [admin, acting]) expect((await call(who, 'POST', '/console/ai-settings/test-key', {})).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/console/ai-settings/test-key', payload: {} })).statusCode).toBe(404);
  });

  it('limits tests to 10 a minute', async () => {
    for (let i = 0; i < 10; i++) expect((await call(sa, 'POST', '/console/ai-settings/test-key', {})).statusCode).toBe(200);
    expect((await call(sa, 'POST', '/console/ai-settings/test-key', {})).statusCode).toBe(429);
  });
});

describe('classifyError', () => {
  it('maps each Anthropic failure to a clear reason', () => {
    expect(classifyError(apiError(401, 'invalid x-api-key'))).toMatchObject({ reason: 'invalid_key' });
    expect(classifyError(apiError(403, 'forbidden'))).toMatchObject({ reason: 'permission_denied' });
    expect(classifyError(apiError(404, 'model: nope'))).toMatchObject({ reason: 'unknown_model' });
    expect(classifyError(apiError(400, 'Your credit balance is too low to access the Anthropic API.'))).toMatchObject({ reason: 'no_credit' });
    expect(classifyError(apiError(400, 'max_tokens: bad'))).toMatchObject({ reason: 'bad_request' });
    expect(classifyError(apiError(429, 'rate limited'))).toMatchObject({ reason: 'rate_limited' });
    expect(classifyError(apiError(529, 'Overloaded'))).toMatchObject({ reason: 'anthropic_unavailable' });
    expect(classifyError(apiError(500, 'boom'))).toMatchObject({ reason: 'anthropic_unavailable' });
    expect(classifyError(new Anthropic.APIConnectionError({ message: 'Connection error.' }))).toMatchObject({ reason: 'network_error' });
    expect(classifyError(new Error('weird'))).toMatchObject({ reason: 'unexpected' });
  });
});
