import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { createSession } from '../../src/auth/sessions.js';
import { createCompany } from '../../src/companies.js';
import type { MailMessage, Mailer } from '../../src/mail/mailer.js';
import { flushMail, makeTestEnv, type TestEnv } from '../helpers/testApp.js';

let env: TestEnv;
const PW = 'correct horse battery staple';
let ip = 0;
const nextIp = () => `10.4.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

/** A mailer whose send never settles: a route that awaits it would hang. */
class HangingMailer implements Mailer {
  calls: MailMessage[] = [];
  send(msg: MailMessage): Promise<void> {
    this.calls.push(msg);
    return new Promise(() => undefined);
  }
}
class FailingMailer implements Mailer {
  async send(): Promise<void> {
    throw new Error('smtp down');
  }
}

beforeAll(async () => {
  env = await makeTestEnv();
  await env.app.ready();
});
afterAll(async () => {
  await env.close();
});

let companyId: string;
async function mkUser(role = 'member') {
  if (!companyId) companyId = (await createCompany(env.pools.control, env.clock, { name: 'Acme' })).companyId;
  const email = `${randomUUID()}@acme.test`;
  const r = await env.pools.control.query(
    'insert into users (company_id, email, role, password_hash) values ($1,$2,$3,$4) returning id',
    [companyId, email, role, await hashPassword(PW)],
  );
  return { id: r.rows[0].id as string, email };
}
/** Resolves with the response, or rejects if the request takes longer than ms (it awaited the mailer). */
function within<T>(p: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('request hung on mail')), ms))]);
}
const post = (app: FastifyInstance, url: string, payload: unknown, extra: object = {}) =>
  within(app.inject({ method: 'POST', url, remoteAddress: nextIp(), payload: payload as object, ...extra }));

describe('mail is sent without blocking the request', () => {
  let hanging: HangingMailer;
  let app: FastifyInstance;
  beforeAll(async () => {
    hanging = new HangingMailer();
    app = buildApp({ pools: env.pools, clock: env.clock, mailer: hanging, config: env.cfg });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  it('login code', async () => {
    const u = await mkUser();
    const r = await post(app, '/auth/login', { email: u.email, password: PW });
    expect(r.statusCode).toBe(200);
    expect(hanging.calls.some((m) => m.to === u.email)).toBe(true);
  });

  it('reset start', async () => {
    const u = await mkUser();
    expect((await post(app, '/auth/reset/start', { email: u.email })).statusCode).toBe(200);
    expect(hanging.calls.filter((m) => m.to === u.email)).toHaveLength(1);
  });

  it('lockout email', async () => {
    const u = await mkUser();
    for (let i = 0; i < 10; i++) {
      expect((await post(app, '/auth/login', { email: u.email, password: 'wrong password here' })).statusCode).toBe(200);
    }
    expect(hanging.calls.some((m) => m.to === u.email && /locked/i.test(m.subject))).toBe(true);
  });

  it('company invite', async () => {
    const admin = await mkUser('company_admin');
    const { token, session } = await createSession(env.pools.control, env.clock, { userId: admin.id });
    const to = `${randomUUID()}@acme.test`;
    const r = await post(app, '/company/users/invite', { email: to, role: 'member' }, {
      cookies: { vl_session: token },
      headers: { 'x-csrf-token': session.csrfToken },
    });
    expect(r.statusCode).toBe(201);
    expect(hanging.calls.some((m) => m.to === to)).toBe(true);
  });
});

describe('mail failures', () => {
  it('a failing mailer does not fail the request, and the log never holds the code', async () => {
    const failing = new FailingMailer();
    const app = buildApp({ pools: env.pools, clock: env.clock, mailer: failing, config: env.cfg });
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
    try {
      const u = await mkUser();
      expect((await post(app, '/auth/login', { email: u.email, password: PW })).statusCode).toBe(200);
      expect((await post(app, '/auth/reset/start', { email: u.email })).statusCode).toBe(200);
      await flushMail(failing);
    } finally {
      console.error = orig;
      await app.close();
    }
    expect(logged.length).toBe(2);
    for (const l of logged) {
      expect(l).toContain('smtp down');
      expect(l).not.toMatch(/\b\d{6}\b/);
    }
  });

  it('the capturing mailer still receives the mail after a flush', async () => {
    const u = await mkUser();
    await post(env.app, '/auth/reset/start', { email: u.email });
    await flushMail(env.mailer);
    const m = env.mailer.sent.filter((x) => x.to === u.email);
    expect(m).toHaveLength(1);
    expect(m[0]!.text).toMatch(/\b\d{6}\b/);
  });
});
