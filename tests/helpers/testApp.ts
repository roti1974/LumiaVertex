import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { migrate } from '../../scripts/migrate.js';
import { buildApp, type AppDeps } from '../../src/app.js';
import { adminUrl, loadConfig, type Config } from '../../src/config.js';
import type { Clock } from '../../src/clock.js';
import { createPools, type Pools } from '../../src/db/pools.js';
import { flushBackgroundMail, type MailMessage, type Mailer } from '../../src/mail/mailer.js';

/** Routes send mail in the background; await this before asserting on mail that a request sent. */
export const flushMail = (mailer: Mailer): Promise<void> => flushBackgroundMail(mailer);

export class FakeClock implements Clock {
  private ms: number;
  constructor(start: Date = new Date('2026-01-01T00:00:00Z')) {
    this.ms = start.getTime();
  }
  now(): Date {
    return new Date(this.ms);
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}

export class CapturingMailer implements Mailer {
  sent: MailMessage[] = [];
  async send(msg: MailMessage): Promise<void> {
    this.sent.push(msg);
  }
}

export interface TestEnv {
  cfg: Config;
  pools: Pools;
  clock: FakeClock;
  mailer: CapturingMailer;
  app: FastifyInstance;
  close(): Promise<void>;
}

const adminConnection =
  process.env.TEST_PG_ADMIN_URL ?? 'postgres://vl_admin:vl_admin_dev@localhost:5432/postgres';

/** Creates a uniquely named control/data database pair, migrates both, and drops them in close(). */
export async function makeTestEnv(options: Pick<AppDeps, 'researchRunner'> = {}): Promise<TestEnv> {
  const base = loadConfig();
  const u = new URL(adminConnection);
  const suffix = `${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  const cfg: Config = {
    ...base,
    pgHost: u.hostname,
    pgPort: Number(u.port || 5432),
    adminUser: decodeURIComponent(u.username),
    adminPassword: decodeURIComponent(u.password),
    controlDb: `vl_test_${suffix}_control`,
    dataDb: `vl_test_${suffix}_data`,
  };

  const root = new pg.Client({ connectionString: adminConnection });
  await root.connect();
  try {
    await root.query(`create database "${cfg.controlDb}"`);
    await root.query(`create database "${cfg.dataDb}"`);
  } finally {
    await root.end();
  }

  for (const [dir, db] of [
    ['control', cfg.controlDb],
    ['data', cfg.dataDb],
  ] as const) {
    const admin = new pg.Pool({ connectionString: adminUrl(cfg, db) });
    try {
      await migrate(admin, dir, cfg);
    } finally {
      await admin.end();
    }
  }

  const pools = createPools(cfg);
  const clock = new FakeClock();
  const mailer = new CapturingMailer();
  const app = buildApp({ pools, clock, mailer, config: cfg, ...options });
  return {
    cfg,
    pools,
    clock,
    mailer,
    app,
    async close() {
      await app.close();
      await Promise.all([pools.control.end(), pools.data.end(), pools.consoleControl.end()]);
      const r = new pg.Client({ connectionString: adminConnection });
      await r.connect();
      try {
        await r.query(`drop database if exists "${cfg.controlDb}" with (force)`);
        await r.query(`drop database if exists "${cfg.dataDb}" with (force)`);
      } finally {
        await r.end();
      }
    },
  };
}
