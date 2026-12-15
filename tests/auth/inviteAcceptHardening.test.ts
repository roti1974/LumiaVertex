import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as password from '../../src/auth/password.js';
import { createCompany } from '../../src/companies.js';
import { createInvite } from '../../src/routes/invites.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

// Wrap hashPassword so the tests can see whether accept spent an argon2 hash.
const counter = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../src/auth/password.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/auth/password.js')>();
  return {
    ...orig,
    hashPassword: async (pw: string) => {
      counter.calls++;
      return orig.hashPassword(pw);
    },
  };
});

let env: TestEnv;
const PW = 'correct horse battery staple';

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});
beforeEach(() => {
  counter.calls = 0;
});

const accept = (token: string, pw = PW, ip = '10.9.0.1') =>
  env.app.inject({ method: 'POST', url: '/invites/accept', remoteAddress: ip, payload: { token, password: pw } });

describe('invite accept hardening', () => {
  it('pins argon2id parameters', async () => {
    const h = await password.hashPassword(PW);
    expect(h).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  });

  it('an unknown token is 410 without hashing the password', async () => {
    const r = await accept('no-such-token', PW, '10.9.1.1');
    expect(r.statusCode).toBe(410);
    expect(counter.calls).toBe(0);
  });

  it('an unknown token is 410 even with a weak password (token checked first)', async () => {
    expect((await accept('no-such-token', 'short', '10.9.1.2')).statusCode).toBe(410);
    expect(counter.calls).toBe(0);
  });

  it('an expired or used token is 410 without hashing', async () => {
    const { companyId } = await createCompany(env.pools.control, env.clock, { name: 'Acme' });
    const { link } = await createInvite(env.pools.control, env.clock, {
      companyId, email: 'used@acme.test', role: 'member', invitedBy: null, baseUrl: env.cfg.appBaseUrl,
    });
    const token = link.split('/invite/')[1]!;
    expect((await accept(token, PW, '10.9.2.1')).statusCode).toBe(200);
    expect(counter.calls).toBe(1);
    counter.calls = 0;
    expect((await accept(token, PW, '10.9.2.2')).statusCode).toBe(410);
    expect(counter.calls).toBe(0);

    const { link: l2 } = await createInvite(env.pools.control, env.clock, {
      companyId, email: 'late@acme.test', role: 'member', invitedBy: null, baseUrl: env.cfg.appBaseUrl,
    });
    env.clock.advance(73 * 3_600_000);
    expect((await accept(l2.split('/invite/')[1]!, PW, '10.9.2.3')).statusCode).toBe(410);
    expect(counter.calls).toBe(0);
  });

  it('is rate limited per IP: the 21st request in a minute is 429', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await accept(`bogus-${i}`, PW, '10.9.3.1')).statusCode);
    expect(codes.slice(0, 20).every((c) => c === 410)).toBe(true);
    expect(codes[20]).toBe(429);
    expect((await accept('bogus', PW, '10.9.3.2')).statusCode).toBe(410); // another IP is unaffected
    env.clock.advance(61_000);
    expect((await accept('bogus', PW, '10.9.3.1')).statusCode).toBe(410);
  });
});
