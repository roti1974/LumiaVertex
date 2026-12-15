import { z } from 'zod';

const schema = z.object({
  PG_HOST: z.string().default('localhost'),
  PG_PORT: z.coerce.number().int().default(5432),
  PG_ADMIN_USER: z.string().default('vl_admin'),
  PG_ADMIN_PASSWORD: z.string().default('vl_admin_dev'),
  CONTROL_DB: z.string().default('vl_control'),
  DATA_DB: z.string().default('vl_data'),
  APP_DATA_PASSWORD: z.string().default('app_data_dev'),
  APP_CONTROL_PASSWORD: z.string().default('app_control_dev'),
  CONSOLE_ROLE_PASSWORD: z.string().default('console_role_dev'),
  APP_BASE_URL: z.string().default('http://localhost:3000'),
  SUPER_ADMIN_EMAIL: z.string().optional(),
  // 32 bytes, base64. The default is for dev and tests only; set a real key everywhere else.
  TOTP_ENC_KEY: z
    .string()
    .default('ZGV2LW9ubHktdG90cC1lbmMta2V5LTMyLWJ5dGVzISE=')
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'TOTP_ENC_KEY must be 32 bytes, base64'),
  // AES-256-GCM key for the platform AI API key. Dev/test default only.
  SETTINGS_ENC_KEY: z
    .string()
    .default('ZGV2LW9ubHktc2V0dGluZ3Mta2V5LTMyLWJ5dGVzISE=')
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'SETTINGS_ENC_KEY must be 32 bytes, base64'),
});

export interface Config {
  pgHost: string;
  pgPort: number;
  adminUser: string;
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
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = schema.parse(env);
  return {
    pgHost: e.PG_HOST,
    pgPort: e.PG_PORT,
    adminUser: e.PG_ADMIN_USER,
    adminPassword: e.PG_ADMIN_PASSWORD,
    controlDb: e.CONTROL_DB,
    dataDb: e.DATA_DB,
    appDataPassword: e.APP_DATA_PASSWORD,
    appControlPassword: e.APP_CONTROL_PASSWORD,
    consoleRolePassword: e.CONSOLE_ROLE_PASSWORD,
    totpEncKey: e.TOTP_ENC_KEY,
    settingsEncKey: e.SETTINGS_ENC_KEY,
    appBaseUrl: e.APP_BASE_URL.replace(/\/+$/, ''),
    superAdminEmail: e.SUPER_ADMIN_EMAIL?.trim() || undefined,
  };
}

export function roleUrl(cfg: Config, user: string, password: string, db: string): string {
  const auth = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
  return `postgres://${auth}@${cfg.pgHost}:${cfg.pgPort}/${db}`;
}

export function adminUrl(cfg: Config, db: string): string {
  return roleUrl(cfg, cfg.adminUser, cfg.adminPassword, db);
}
