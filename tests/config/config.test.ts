import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { systemClock } from '../../src/clock.js';
import { ConfigError, DEV_DEFAULTS, loadConfig } from '../../src/config.js';
import type { Pools } from '../../src/db/pools.js';
import { ConsoleMailer, SesMailer, createMailer, type SesSender } from '../../src/mail/mailer.js';
import { ensureRoles } from '../../scripts/migrate.js';
import { CapturingMailer } from '../helpers/testApp.js';

const k = (c: string) => Buffer.alloc(32, c).toString('base64');
const PROD = {
  APP_ENV: 'production',
  PG_ADMIN_PASSWORD: 'real-admin-pw',
  APP_DATA_PASSWORD: 'real-data-pw',
  APP_CONTROL_PASSWORD: 'real-control-pw',
  CONSOLE_ROLE_PASSWORD: 'real-console-pw',
  TOTP_ENC_KEY: k('t'),
  SETTINGS_ENC_KEY: k('s'),
  CONNECTOR_ENC_KEY: k('c'),
  SES_FROM: 'no-reply@example.test',
  SES_REGION: 'eu-west-1',
};
const SECRETS = [
  'APP_DATA_PASSWORD',
  'APP_CONTROL_PASSWORD',
  'CONSOLE_ROLE_PASSWORD',
  'TOTP_ENC_KEY',
  'SETTINGS_ENC_KEY',
  'CONNECTOR_ENC_KEY',
] as const;

describe('config: APP_ENV', () => {
  it('refuses to start when APP_ENV is unset or empty, naming the variable', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow('APP_ENV');
    expect(() => loadConfig({ APP_ENV: '' })).toThrow('APP_ENV');
    // A production-looking config that merely omits APP_ENV must not fall back to dev keys.
    const { APP_ENV: _omit, ...noEnv } = PROD;
    expect(() => loadConfig(noEnv)).toThrow('APP_ENV');
  });

  it('uses the dev defaults under APP_ENV=dev', () => {
    const c = loadConfig({ APP_ENV: 'dev' });
    expect(c.appEnv).toBe('dev');
    expect(c.totpEncKey).toBe(DEV_DEFAULTS.TOTP_ENC_KEY);
    expect(c.appControlPassword).toBe(DEV_DEFAULTS.APP_CONTROL_PASSWORD);
    expect(loadConfig({ APP_ENV: 'test' }).appEnv).toBe('test');
  });

  it('rejects an unknown APP_ENV', () => {
    expect(() => loadConfig({ APP_ENV: 'staging' })).toThrow(ConfigError);
    expect(() => loadConfig({ APP_ENV: 'staging' })).toThrow('APP_ENV');
  });

  it('production with dev-default secrets still throws', () => {
    const devSecrets = { ...PROD, ...Object.fromEntries(SECRETS.map((n) => [n, DEV_DEFAULTS[n]])) };
    expect(() => loadConfig(devSecrets)).toThrow(ConfigError);
  });

  it('accepts a complete production config', () => {
    const c = loadConfig(PROD);
    expect(c.appEnv).toBe('production');
    expect(c.appControlPassword).toBe('real-control-pw');
    expect(c.sesFrom).toBe('no-reply@example.test');
  });

  for (const name of SECRETS) {
    it(`production refuses a missing ${name}`, () => {
      const env: Record<string, string> = { ...PROD };
      delete env[name];
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(name);
    });
    it(`production refuses ${name} left at its dev default`, () => {
      expect(() => loadConfig({ ...PROD, [name]: DEV_DEFAULTS[name] })).toThrow(name);
    });
  }

  it('production refuses the dev admin password but does not require one for the server', () => {
    expect(() => loadConfig({ ...PROD, PG_ADMIN_PASSWORD: DEV_DEFAULTS.PG_ADMIN_PASSWORD })).toThrow('PG_ADMIN_PASSWORD');
    const env: Record<string, string> = { ...PROD };
    delete env.PG_ADMIN_PASSWORD;
    expect(loadConfig(env).adminPassword).toBe('');
  });

  it('the error names the secret but never its value', () => {
    try {
      loadConfig({ ...PROD, APP_CONTROL_PASSWORD: DEV_DEFAULTS.APP_CONTROL_PASSWORD });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain(DEV_DEFAULTS.APP_CONTROL_PASSWORD);
    }
  });

  it('production refuses to start without SES_FROM or a region', () => {
    const noFrom: Record<string, string> = { ...PROD };
    delete noFrom.SES_FROM;
    expect(() => loadConfig(noFrom)).toThrow('SES_FROM');
    const noRegion: Record<string, string> = { ...PROD };
    delete noRegion.SES_REGION;
    expect(() => loadConfig(noRegion)).toThrow('SES_REGION');
    expect(loadConfig({ ...noRegion, AWS_REGION: 'us-east-1' }).sesRegion).toBe('us-east-1');
  });
});

describe('mailer selection', () => {
  const pools = {} as Pools; // buildApp only registers plugins; nothing connects until a request.

  it('dev/test get the console mailer, production gets SES', () => {
    expect(createMailer(loadConfig({ APP_ENV: 'dev' }))).toBeInstanceOf(ConsoleMailer);
    expect(createMailer(loadConfig(PROD))).toBeInstanceOf(SesMailer);
  });

  it('buildApp refuses ConsoleMailer in production', () => {
    expect(() => buildApp({ pools, clock: systemClock, mailer: new ConsoleMailer(), config: loadConfig(PROD) })).toThrow(
      ConfigError,
    );
  });

  it('buildApp accepts a real mailer in production and the console mailer in dev', async () => {
    const prod = buildApp({ pools, clock: systemClock, mailer: new CapturingMailer(), config: loadConfig(PROD) });
    const dev = buildApp({ pools, clock: systemClock, mailer: new ConsoleMailer(), config: loadConfig({ APP_ENV: 'dev' }) });
    await Promise.all([prod.close(), dev.close()]);
  });

  it('SesMailer sends a plain text message through the SES v2 client (fake, no network)', async () => {
    const sent: unknown[] = [];
    const client: SesSender = { send: async (cmd) => void sent.push(cmd.input) };
    await new SesMailer('no-reply@example.test', { client }).send({ to: 'a@b.test', subject: 'Hi', text: 'Body' });
    expect(sent).toEqual([
      {
        FromEmailAddress: 'no-reply@example.test',
        Destination: { ToAddresses: ['a@b.test'] },
        Content: { Simple: { Subject: { Data: 'Hi', Charset: 'UTF-8' }, Body: { Text: { Data: 'Body', Charset: 'UTF-8' } } } },
      },
    ]);
  });

  it('SesMailer propagates send failures', async () => {
    const client: SesSender = { send: async () => { throw new Error('ses down'); } };
    await expect(new SesMailer('x@y.test', { client }).send({ to: 'a@b.test', subject: 's', text: 't' })).rejects.toThrow('ses down');
  });
});

describe('migrate: role passwords', () => {
  /** Records role DDL; `existing` gives the pg_roles attributes reported for every role (null = missing). */
  function fakeClient(existing: null | { rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }) {
    const ddl: string[] = [];
    return {
      ddl,
      async query(sql: string, params?: unknown[]) {
        if (sql.startsWith('select quote_literal')) return { rows: [{ l: `'${params![0]}'` }], rowCount: 1 };
        if (sql.startsWith('select rolsuper')) return existing ? { rows: [existing], rowCount: 1 } : { rows: [], rowCount: 0 };
        ddl.push(sql);
        return { rows: [], rowCount: 0 };
      },
    };
  }
  const pw = { appDataPassword: 'd', appControlPassword: 'c', consoleRolePassword: 'r' };
  const ok = { rolsuper: false, rolbypassrls: false, rolcanlogin: true };

  it('creates missing roles with their passwords', async () => {
    const c = fakeClient(null);
    await ensureRoles(c as never, pw);
    expect(c.ddl).toEqual([
      "create role app_data login nosuperuser nobypassrls password 'd'",
      "create role app_control login nosuperuser nobypassrls password 'c'",
      "create role console_role login nosuperuser nobypassrls password 'r'",
    ]);
  });

  it('leaves an existing, correctly configured role untouched (works for a non-superuser admin)', async () => {
    const c = fakeClient(ok);
    await ensureRoles(c as never, pw);
    expect(c.ddl).toEqual([]);
  });

  it('corrects wrong attributes on an existing role without touching its password', async () => {
    const c = fakeClient({ rolsuper: false, rolbypassrls: true, rolcanlogin: true });
    await ensureRoles(c as never, pw);
    expect(c.ddl).toHaveLength(3);
    for (const s of c.ddl) {
      expect(s).toMatch(/^alter role \w+ login nosuperuser nobypassrls$/);
      expect(s).not.toContain('password');
    }
  });

  it('sets existing role passwords only when asked', async () => {
    const c = fakeClient(ok);
    await ensureRoles(c as never, pw, { setExistingPasswords: true });
    expect(c.ddl).toEqual([
      "alter role app_data password 'd'",
      "alter role app_control password 'c'",
      "alter role console_role password 'r'",
    ]);
  });
});
