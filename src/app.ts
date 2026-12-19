import Fastify, { type FastifyInstance } from 'fastify';
import type { Clock } from './clock.js';
import type { Config, TrustProxy } from './config.js';
import type { Pools } from './db/pools.js';
import { assertMailerAllowed, type Mailer } from './mail/mailer.js';
import { AUTH_RATE_LIMIT, createIpLimiter } from './auth/limits.js';
import { sessionPlugin } from './auth/sessions.js';
import { authRoutes } from './routes/auth.js';
import { loginAsRoutes } from './console/loginAs.js';
import { consoleRoutes } from './console/routes.js';
import { defaultCardRoutes } from './console/defaultCards.js';
import { dictionaryRoutes } from './console/dictionaries.js';
import { testApiKeyRoutes, type KeyChecker } from './console/testApiKey.js';
import { resetTotpRoutes } from './console/resetTotp.js';
import { approvalRoutes } from './console/approvals.js';
import { skillRoutes } from './console/skills.js';
import { baseCompanyRoutes } from './console/baseCompany.js';
import { registerStatic } from './http/static.js';
import { meRoutes } from './routes/me.js';
import { cardRoutes } from './routes/cards.js';
import { companyRoutes } from './routes/company.js';
import { inviteRoutes } from './routes/invites.js';
import { connectionRoutes } from './routes/connections.js';
import { researchRoutes } from './routes/research.js';
import type { runResearch } from './cards/research.js';
import type { FetchLike } from './connectors/http.js';

export interface AppDeps {
  pools: Pools;
  clock: Clock;
  mailer: Mailer;
  config: Config;
  /** Tests replace the Anthropic call that checks an API key. */
  keyChecker?: KeyChecker;
  /** Tests replace calls to HubSpot, Salesforce and operations servers. */
  fetch?: FetchLike;
  researchRunner?: typeof runResearch;
}

/**
 * Never `true`: only the configured hop count or proxy addresses may set req.ip from X-Forwarded-For.
 * Fastify 5 ignores a bare number (fail closed), so a hop count becomes an explicit function that trusts
 * the nearest `n` hops. Use a hop count only when the app is reachable solely through the proxy;
 * a list of proxy addresses is safer.
 */
function trustProxyOption(tp: TrustProxy): false | string[] | ((addr: string, hop: number) => boolean) {
  if (typeof tp === 'number') return (_addr, hop) => hop < tp;
  return tp;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  assertMailerAllowed(deps.config, deps.mailer);
  const app = Fastify({ trustProxy: trustProxyOption(deps.config.trustProxy) });
  // One per-IP limiter for the unauthenticated auth endpoints (keys include the route).
  const limiter = createIpLimiter(deps.clock, AUTH_RATE_LIMIT.max, AUTH_RATE_LIMIT.windowMs);
  registerStatic(app);
  app.register(sessionPlugin, { db: deps.pools.control, clock: deps.clock });
  app.register(authRoutes, {
    db: deps.pools.control,
    clock: deps.clock,
    mailer: deps.mailer,
    totpKey: deps.config.totpEncKey,
    limiter,
  });
  app.register(inviteRoutes, { db: deps.pools.control, clock: deps.clock, config: deps.config, limiter });
  app.register(companyRoutes, {
    db: deps.pools.control,
    clock: deps.clock,
    mailer: deps.mailer,
    config: deps.config,
  });
  app.register(meRoutes, { control: deps.pools.control });
  app.register(cardRoutes, { data: deps.pools.data, control: deps.pools.control, clock: deps.clock, connectorKey: deps.config.connectorEncKey });
  app.register(researchRoutes, {
    data: deps.pools.data, control: deps.pools.control, clock: deps.clock, config: deps.config, runner: deps.researchRunner,
  });
  app.register(connectionRoutes, {
    data: deps.pools.data,
    control: deps.pools.control,
    clock: deps.clock,
    config: deps.config,
    fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
  });
  app.register(consoleRoutes, {
    db: deps.pools.consoleControl,
    clock: deps.clock,
    mailer: deps.mailer,
    config: deps.config,
  });
  app.register(defaultCardRoutes, { db: deps.pools.consoleControl, clock: deps.clock });
  app.register(dictionaryRoutes, { db: deps.pools.consoleControl, data: deps.pools.data, clock: deps.clock });
  app.register(approvalRoutes, { db: deps.pools.consoleControl, clock: deps.clock });
  app.register(baseCompanyRoutes, { pools: deps.pools, clock: deps.clock, key: deps.config.connectorEncKey });
  app.register(skillRoutes, {
    db: deps.pools.consoleControl, control: deps.pools.control, clock: deps.clock, settingsKey: deps.config.settingsEncKey,
  });
  // Separate from consoleRoutes on purpose: it decrypts the API key (server side only) to test it.
  app.register(testApiKeyRoutes, {
    control: deps.pools.control,
    clock: deps.clock,
    settingsEncKey: deps.config.settingsEncKey,
    checker: deps.keyChecker,
  });
  app.register(loginAsRoutes, { authDb: deps.pools.control, clock: deps.clock, config: deps.config });
  app.register(resetTotpRoutes, {
    consoleDb: deps.pools.consoleControl,
    authDb: deps.pools.control,
    clock: deps.clock,
    config: deps.config,
  });
  return app;
}
