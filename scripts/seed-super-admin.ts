import { systemClock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { createPools } from '../src/db/pools.js';
import { seedSuperAdmin } from '../src/seedSuperAdmin.js';

const config = loadConfig();
const pools = createPools(config);
try {
  const link = await seedSuperAdmin({ db: pools.control, clock: systemClock, config });
  console.log(link ? `Super admin invitation (shown once): ${link}` : 'A super admin or pending invitation already exists; nothing to do.');
} finally {
  await Promise.all([pools.control.end(), pools.data.end(), pools.consoleControl.end()]);
}
