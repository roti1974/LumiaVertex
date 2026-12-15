import Fastify, { type FastifyInstance } from 'fastify';
import type { Clock } from './clock.js';
import type { Config } from './config.js';
import type { Pools } from './db/pools.js';
import type { Mailer } from './mail/mailer.js';
import { sessionPlugin } from './auth/sessions.js';
import { authRoutes } from './routes/auth.js';

export interface AppDeps {
  pools: Pools;
  clock: Clock;
  mailer: Mailer;
  config: Config;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify();
  app.register(sessionPlugin, { db: deps.pools.control, clock: deps.clock });
  app.register(authRoutes, {
    db: deps.pools.control,
    clock: deps.clock,
    mailer: deps.mailer,
    totpKey: deps.config.totpEncKey,
  });
  return app;
}
