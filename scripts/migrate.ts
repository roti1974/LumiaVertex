import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { adminUrl, loadConfig, type Config } from '../src/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type MigrationDir = 'control' | 'data';

type RolePasswords = Pick<Config, 'appDataPassword' | 'appControlPassword' | 'consoleRolePassword'>;

/**
 * Roles are cluster-wide, so they are created idempotently here (with the
 * password from config) before any migration that grants to them runs.
 */
export async function ensureRoles(client: pg.PoolClient, pw: RolePasswords): Promise<void> {
  const roles: Array<[string, string]> = [
    ['app_data', pw.appDataPassword],
    ['app_control', pw.appControlPassword],
    ['console_role', pw.consoleRolePassword],
  ];
  // Role DDL is cluster-wide but advisory locks are per database, and each caller
  // migrates its own database, so a lock cannot serialise it. Instead retry the
  // transient errors raised when parallel callers race on pg_authid.
  for (const [name, password] of roles) {
    const literal = (await client.query('select quote_literal($1) as l', [password])).rows[0].l;
    for (let attempt = 0; ; attempt++) {
      try {
        const exists = await client.query('select 1 from pg_roles where rolname = $1', [name]);
        const verb = exists.rowCount ? 'alter' : 'create';
        await client.query(`${verb} role ${name} login nosuperuser nobypassrls password ${literal}`);
        break;
      } catch (err) {
        const code = (err as { code?: string }).code;
        // 42710 duplicate_object, 23505 unique_violation, XX000 "tuple concurrently updated"
        const transient = code === '42710' || code === '23505' || code === 'XX000';
        if (!transient || attempt >= 20) throw err;
        await new Promise((r) => setTimeout(r, 25 + Math.random() * 75));
      }
    }
  }
}

/**
 * Applies db/<dir>/*.sql in filename order, each in its own transaction,
 * recording applied names in schema_migrations. `pool` must connect as the
 * admin/migration role to the target database.
 */
export async function migrate(
  pool: pg.Pool,
  dir: MigrationDir,
  passwords: RolePasswords = loadConfig(),
): Promise<void> {
  const client = await pool.connect();
  try {
    await ensureRoles(client, passwords);
    await client.query(
      `create table if not exists schema_migrations (
         name text primary key,
         applied_at timestamptz not null default now()
       )`,
    );
    const folder = path.join(root, 'db', dir);
    const files = (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const done = await client.query('select 1 from schema_migrations where name = $1', [file]);
      if (done.rowCount) continue;
      const sql = await readFile(path.join(folder, file), 'utf8');
      try {
        await client.query('begin');
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw new Error(`migration ${dir}/${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  for (const [dir, db] of [
    ['control', cfg.controlDb],
    ['data', cfg.dataDb],
  ] as const) {
    const pool = new pg.Pool({ connectionString: adminUrl(cfg, db) });
    try {
      await migrate(pool, dir, cfg);
      console.log(`migrated ${dir} (${db})`);
    } finally {
      await pool.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
