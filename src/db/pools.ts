import pg from 'pg';
import { roleUrl, type Config } from '../config.js';

export type Pool = pg.Pool;

export interface Pools {
  /** Application access to the control database (role app_control). */
  control: Pool;
  /** Application access to the company data database (role app_data, RLS enforced). */
  data: Pool;
  /** Super admin console access to the control database only (role console_role). */
  consoleControl: Pool;
}

/** There is deliberately no console pool for the data database. */
export function createPools(cfg: Config): Pools {
  const pools: Pools = {
    control: new pg.Pool({
      connectionString: roleUrl(cfg, 'app_control', cfg.appControlPassword, cfg.controlDb),
    }),
    data: new pg.Pool({
      connectionString: roleUrl(cfg, 'app_data', cfg.appDataPassword, cfg.dataDb),
    }),
    consoleControl: new pg.Pool({
      connectionString: roleUrl(cfg, 'console_role', cfg.consoleRolePassword, cfg.controlDb),
    }),
  };
  // An idle client dropped by the server (restart, admin termination) must not crash the process.
  for (const [name, pool] of Object.entries(pools)) {
    pool.on('error', (err: Error) => console.error(`pg pool ${name}: idle client error: ${err.message}`));
  }
  return pools;
}
