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
  };
}

export function roleUrl(cfg: Config, user: string, password: string, db: string): string {
  const auth = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
  return `postgres://${auth}@${cfg.pgHost}:${cfg.pgPort}/${db}`;
}

export function adminUrl(cfg: Config, db: string): string {
  return roleUrl(cfg, cfg.adminUser, cfg.adminPassword, db);
}
