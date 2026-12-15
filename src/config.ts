import { z } from 'zod';

export type AppEnv = 'dev' | 'test' | 'production';

/**
 * Development/test defaults. They exist so a fresh checkout and the test suite run with no setup.
 * Outside APP_ENV=dev|test none of them may be used (see assertProductionSecrets).
 */
export const DEV_DEFAULTS = {
  PG_ADMIN_PASSWORD: 'vl_admin_dev',
  APP_DATA_PASSWORD: 'app_data_dev',
  APP_CONTROL_PASSWORD: 'app_control_dev',
  CONSOLE_ROLE_PASSWORD: 'console_role_dev',
  TOTP_ENC_KEY: 'ZGV2LW9ubHktdG90cC1lbmMta2V5LTMyLWJ5dGVzISE=',
  SETTINGS_ENC_KEY: 'ZGV2LW9ubHktc2V0dGluZ3Mta2V5LTMyLWJ5dGVzISE=',
} as const;

/** Secrets the running server needs. The admin password is checked separately (only scripts need it). */
const SERVER_SECRETS = [
  'APP_DATA_PASSWORD',
  'APP_CONTROL_PASSWORD',
  'CONSOLE_ROLE_PASSWORD',
  'TOTP_ENC_KEY',
  'SETTINGS_ENC_KEY',
] as const;

const key32 = (name: string) =>
  z.string().refine((v) => Buffer.from(v, 'base64').length === 32, `${name} must be 32 bytes, base64`);

const schema = z.object({
  APP_ENV: z.enum(['dev', 'test', 'production']).default('dev'),
  PG_HOST: z.string().default('localhost'),
  PG_PORT: z.coerce.number().int().default(5432),
  PG_ADMIN_USER: z.string().default('vl_admin'),
  PG_ADMIN_PASSWORD: z.string().optional(),
  CONTROL_DB: z.string().default('vl_control'),
  DATA_DB: z.string().default('vl_data'),
  APP_DATA_PASSWORD: z.string().optional(),
  APP_CONTROL_PASSWORD: z.string().optional(),
  CONSOLE_ROLE_PASSWORD: z.string().optional(),
  APP_BASE_URL: z.string().default('http://localhost:3000'),
  SUPER_ADMIN_EMAIL: z.string().optional(),
  // AES-256-GCM keys, 32 bytes base64 (openssl rand -base64 32).
  TOTP_ENC_KEY: key32('TOTP_ENC_KEY').optional(),
  SETTINGS_ENC_KEY: key32('SETTINGS_ENC_KEY').optional(),
  // Outgoing mail (Amazon SES v2). Required outside dev/test.
  SES_FROM: z.string().optional(),
  SES_REGION: z.string().optional(),
  AWS_REGION: z.string().optional(),
});

export interface Config {
  appEnv: AppEnv;
  pgHost: string;
  pgPort: number;
  adminUser: string;
  /** Empty string in production when PG_ADMIN_PASSWORD is not set; scripts call assertAdminCredentials. */
  adminPassword: string;
  controlDb: string;
  dataDb: string;
  appDataPassword: string;
  appControlPassword: string;
  consoleRolePassword: string;
  totpEncKey: string;
  settingsEncKey: string;
  appBaseUrl: string;
  superAdminEmail: string | undefined;
  sesFrom: string | undefined;
  sesRegion: string | undefined;
}

export class ConfigError extends Error {}

export const isDevLike = (cfg: Pick<Config, 'appEnv'>): boolean => cfg.appEnv === 'dev' || cfg.appEnv === 'test';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = schema.parse(env);
  const appEnv = e.APP_ENV;
  const devLike = appEnv === 'dev' || appEnv === 'test';

  if (!devLike) {
    // Names only, never values.
    const bad: string[] = SERVER_SECRETS.filter((k) => !e[k] || e[k] === DEV_DEFAULTS[k]);
    if (e.PG_ADMIN_PASSWORD === DEV_DEFAULTS.PG_ADMIN_PASSWORD) bad.unshift('PG_ADMIN_PASSWORD');
    if (bad.length) {
      throw new ConfigError(
        `APP_ENV=${appEnv}: these secrets are missing or still set to a development default: ${bad.join(', ')}`,
      );
    }
    if (!e.SES_FROM?.trim()) throw new ConfigError(`APP_ENV=${appEnv}: SES_FROM must be set`);
    if (!(e.SES_REGION ?? e.AWS_REGION)?.trim()) {
      throw new ConfigError(`APP_ENV=${appEnv}: SES_REGION (or AWS_REGION) must be set`);
    }
  }

  const pick = <K extends keyof typeof DEV_DEFAULTS>(k: K): string => e[k] ?? (devLike ? DEV_DEFAULTS[k] : '');
  return {
    appEnv,
    pgHost: e.PG_HOST,
    pgPort: e.PG_PORT,
    adminUser: e.PG_ADMIN_USER,
    adminPassword: pick('PG_ADMIN_PASSWORD'),
    controlDb: e.CONTROL_DB,
    dataDb: e.DATA_DB,
    appDataPassword: pick('APP_DATA_PASSWORD'),
    appControlPassword: pick('APP_CONTROL_PASSWORD'),
    consoleRolePassword: pick('CONSOLE_ROLE_PASSWORD'),
    totpEncKey: pick('TOTP_ENC_KEY'),
    settingsEncKey: pick('SETTINGS_ENC_KEY'),
    appBaseUrl: e.APP_BASE_URL.replace(/\/+$/, ''),
    superAdminEmail: e.SUPER_ADMIN_EMAIL?.trim() || undefined,
    sesFrom: e.SES_FROM?.trim() || undefined,
    sesRegion: (e.SES_REGION ?? e.AWS_REGION)?.trim() || undefined,
  };
}

/** For scripts that connect as the admin role (migrations, break-glass). The server never needs these. */
export function assertAdminCredentials(cfg: Config): void {
  if (!cfg.adminPassword) throw new ConfigError('PG_ADMIN_PASSWORD must be set');
}

export function roleUrl(cfg: Config, user: string, password: string, db: string): string {
  const auth = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
  return `postgres://${auth}@${cfg.pgHost}:${cfg.pgPort}/${db}`;
}

export function adminUrl(cfg: Config, db: string): string {
  return roleUrl(cfg, cfg.adminUser, cfg.adminPassword, db);
}
