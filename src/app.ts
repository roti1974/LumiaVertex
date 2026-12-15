import Fastify, { type FastifyInstance } from 'fastify';
import type { Clock } from './clock.js';
import type { Config } from './config.js';
import type { Pools } from './db/pools.js';
import { assertMailerAllowed, type Mailer } from './mail/mailer.js';
import { sessionPlugin } from './auth/sessions.js';
import { authRoutes } from './routes/auth.js';
import { loginAsRoutes } from './console/loginAs.js';
import { consoleRoutes } from './console/routes.js';
import { cardRoutes } from './routes/cards.js';
import { companyRoutes } from './routes/company.js';
import { inviteRoutes } from './routes/invites.js';

export interface AppDeps {
  pools: Pools;
  clock: Clock;
  mailer: Mailer;
  config: Config;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  assertMailerAllowed(deps.config, deps.mailer);
  const app = Fastify();
  app.register(sessionPlugin, { db: deps.pools.control, clock: deps.clock });
  app.register(authRoutes, {
    db: deps.pools.control,
    clock: deps.clock,
    mailer: deps.mailer,
    totpKey: deps.config.totpEncKey,
  });
  app.register(inviteRoutes, { db: deps.pools.control, clock: deps.clock, config: deps.config });
  app.register(companyRoutes, {
    db: deps.pools.control,
    clock: deps.clock,
    mailer: deps.mailer,
    config: deps.config,
  });
  app.register(cardRoutes, { data: deps.pools.data, control: deps.pools.control, clock: deps.clock });
  app.register(consoleRoutes, {
    db: deps.pools.consoleControl,
    clock: deps.clock,
    mailer: deps.mailer,
    config: deps.config,
  });
  app.register(loginAsRoutes, { authDb: deps.pools.control, clock: deps.clock, config: deps.config });
  return app;
}
