import { buildApp } from './app.js';
import { systemClock } from './clock.js';
import { loadConfig } from './config.js';
import { createPools } from './db/pools.js';
import { ConsoleMailer } from './mail/mailer.js';

const config = loadConfig();
const app = buildApp({ pools: createPools(config), clock: systemClock, mailer: new ConsoleMailer(), config });
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });
