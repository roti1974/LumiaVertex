import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

function expectHeaders(h: Record<string, unknown>) {
  expect(h['content-security-policy']).toBe(CSP);
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('no-referrer');
}

describe('static front end', () => {
  it('serves the app shell at /', async () => {
    const r = await env.app.inject({ method: 'GET', url: '/' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/html/);
    expect(r.body).toContain('<title>VertexLumia</title>');
    expect(r.body).toContain('<script type="module" src="/js/router.js"></script>');
    expect(r.body).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(r.body).not.toMatch(/\sstyle=/i);
    expectHeaders(r.headers);
  });

  it('serves the app shell for invitation links', async () => {
    const r = await env.app.inject({ method: 'GET', url: '/invite/some-token' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<title>VertexLumia</title>');
    expectHeaders(r.headers);
  });

  it('serves the stylesheet', async () => {
    const r = await env.app.inject({ method: 'GET', url: '/css/app.css' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/css/);
    expectHeaders(r.headers);
  });

  it('sends the headers on 404s and API responses', async () => {
    const nf = await env.app.inject({ method: 'GET', url: '/no-such-thing' });
    expect(nf.statusCode).toBe(404);
    expectHeaders(nf.headers);
    const api = await env.app.inject({ method: 'POST', url: '/auth/login', payload: {} });
    expect(api.headers['content-type']).toMatch(/json/);
    expectHeaders(api.headers);
  });
});
