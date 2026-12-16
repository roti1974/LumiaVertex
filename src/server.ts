import { buildApp } from './app.js';
import { systemClock } from './clock.js';
import { loadConfig } from './config.js';
import { createPools } from './db/pools.js';
import { createMailer } from './mail/mailer.js';

// Both throw outside APP_ENV=dev|test when a secret is missing or still a dev default, or mail is not configured.
const config = loadConfig();
const mailer = createMailer(config);
const app = buildApp({ pools: createPools(config), clock: systemClock, mailer, config });
// Listen on localhost unless HOST says otherwise; a reverse proxy (or an SSH tunnel) fronts the app.
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' });
