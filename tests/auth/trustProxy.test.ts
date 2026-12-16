import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
beforeAll(async () => {
  env = await makeTestEnv();
});
afterAll(async () => {
  await env.close();
});

/** Logs in with an unknown email from a proxy address and returns the IP recorded in login history. */
async function recordedIp(app = env.app): Promise<string> {
  const email = `${randomUUID()}@nowhere.test`;
  const r = await app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: '10.0.0.5',
    headers: { 'x-forwarded-for': '203.0.113.9' },
    payload: { email, password: 'whatever whatever' },
  });
  expect(r.statusCode).toBe(200);
  return (await env.pools.control.query('select ip from login_events where email = $1', [email])).rows[0].ip;
}

describe('TRUST_PROXY', () => {
  it('parses off, hop counts and CIDR lists, and never accepts true', () => {
    expect(loadConfig({ APP_ENV: 'test' }).trustProxy).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', TRUST_PROXY: '' }).trustProxy).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', TRUST_PROXY: '0' }).trustProxy).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', TRUST_PROXY: '1' }).trustProxy).toBe(1);
    expect(loadConfig({ APP_ENV: 'test', TRUST_PROXY: '10.0.0.0/8, 192.168.1.1' }).trustProxy).toEqual(['10.0.0.0/8', '192.168.1.1']);
    for (const bad of ['true', 'TRUE', 'yes', '-1', '1.5', '10.0.0.0/33', 'not-an-ip', '10.0.0.0/8,']) {
      expect(() => loadConfig({ APP_ENV: 'test', TRUST_PROXY: bad }), bad).toThrow();
    }
  });

  it('ignores X-Forwarded-For by default', async () => {
    expect(await recordedIp()).toBe('10.0.0.5');
  });

  it('honours X-Forwarded-For with a hop count of 1', async () => {
    const app = buildApp({ pools: env.pools, clock: env.clock, mailer: env.mailer, config: { ...env.cfg, trustProxy: 1 } });
    try {
      expect(await recordedIp(app)).toBe('203.0.113.9');
    } finally {
      await app.close();
    }
  });

  it('honours X-Forwarded-For only from a listed proxy address', async () => {
    const listed = buildApp({ pools: env.pools, clock: env.clock, mailer: env.mailer, config: { ...env.cfg, trustProxy: ['10.0.0.0/24'] } });
    const other = buildApp({ pools: env.pools, clock: env.clock, mailer: env.mailer, config: { ...env.cfg, trustProxy: ['192.0.2.0/24'] } });
    try {
      expect(await recordedIp(listed)).toBe('203.0.113.9');
      expect(await recordedIp(other)).toBe('10.0.0.5');
    } finally {
      await Promise.all([listed.close(), other.close()]);
    }
  });
});
