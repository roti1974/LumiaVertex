import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';

export type Session = {
  id: string;
  userId: string;
  companyId: string | null;
  role: 'super_admin' | 'company_admin' | 'member';
  actingSuperAdminId: string | null;
  totpVerifiedAt: Date | null;
  csrfToken: string;
  expiresAt: Date;
};

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
}

export const SESSION_COOKIE = 'vl_session';
export const RETURN_SESSION_COOKIE = 'vl_return_session';
export const CSRF_HEADER = 'x-csrf-token';
const IDLE_MINUTES = 30;
const ABSOLUTE_MINUTES = 12 * 60;
const MINUTE_MS = 60_000;

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

const SESSION_COLUMNS = `s.id, s.user_id, s.csrf_token, s.expires_at, s.login_as_by, s.totp_verified_at,
  coalesce(s.acting_company_id, u.company_id) as company_id, u.role`;

type Row = {
  id: string;
  user_id: string;
  csrf_token: string;
  expires_at: Date;
  login_as_by: string | null;
  totp_verified_at: Date | null;
  company_id: string | null;
  role: 'super_admin' | 'company_admin' | 'member' | 'support';
};

function toSession(r: Row): Session {
  return {
    id: r.id,
    userId: r.user_id,
    companyId: r.company_id,
    role: r.role === 'support' ? 'company_admin' : r.role,
    actingSuperAdminId: r.login_as_by,
    totpVerifiedAt: r.totp_verified_at,
    csrfToken: r.csrf_token,
    expiresAt: r.expires_at,
  };
}

export async function createSession(
  db: Pool,
  clock: Clock,
  p: {
    userId: string;
    actingSuperAdminId?: string;
    actingCompanyId?: string;
    absoluteMinutes?: number;
    totpVerifiedAt?: Date;
  },
): Promise<{ token: string; session: Session }> {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  const now = clock.now();
  const absolute = new Date(now.getTime() + (p.absoluteMinutes ?? ABSOLUTE_MINUTES) * MINUTE_MS);
  const idle = new Date(Math.min(now.getTime() + IDLE_MINUTES * MINUTE_MS, absolute.getTime()));
  const r = await db.query<Row>(
    `with s as (
       insert into sessions (user_id, token_hash, csrf_token, acting_company_id, login_as_by,
                             created_at, last_seen_at, expires_at, absolute_expires_at, totp_verified_at)
       values ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9) returning *
     )
     select ${SESSION_COLUMNS} from s join users u on u.id = s.user_id`,
    [p.userId, hashToken(token), csrf, p.actingCompanyId ?? null, p.actingSuperAdminId ?? null, now, idle, absolute, p.totpVerifiedAt ?? null],
  );
  return { token, session: toSession(r.rows[0]!) };
}

/** Validates the token and, in the same statement, slides the idle expiry. */
export async function getSession(db: Pool, clock: Clock, token: string): Promise<Session | null> {
  if (!token) return null;
  const now = clock.now();
  const r = await db.query<Row>(
    `with s as (
       update sessions s set
         last_seen_at = $2,
         expires_at = least($2::timestamptz + make_interval(mins => $3), s.absolute_expires_at)
       from users u
       where s.token_hash = $1 and u.id = s.user_id
         and s.revoked_at is null
         and s.expires_at > $2 and s.absolute_expires_at > $2
         and u.status = 'active'
         and not exists (
           select 1 from companies c
           where c.id = coalesce(s.acting_company_id, u.company_id) and c.status = 'suspended')
       returning s.*
     )
     select ${SESSION_COLUMNS} from s join users u on u.id = s.user_id`,
    [hashToken(token), now, IDLE_MINUTES],
  );
  return r.rows[0] ? toSession(r.rows[0]) : null;
}

/** While a company-support session is active, keep its matching super-admin return session alive. */
async function touchSuperAdminReturnSession(db: Pool, clock: Clock, token: string, userId: string): Promise<void> {
  const now = clock.now();
  await db.query(
    `update sessions s set
       last_seen_at = $3,
       expires_at = least($3::timestamptz + make_interval(mins => $4), s.absolute_expires_at)
     from users u
     where s.token_hash = $1 and s.user_id = $2 and u.id = s.user_id and u.role = 'super_admin'
       and s.login_as_by is null and s.revoked_at is null and s.expires_at > $3 and s.absolute_expires_at > $3
       and u.status = 'active'`,
    [hashToken(token), userId, now, IDLE_MINUTES],
  );
}

export async function revokeUserSessions(db: Pick<Pool, 'query'>, userId: string): Promise<void> {
  await db.query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [userId]);
}

export async function revokeSession(db: Pool, token: string): Promise<void> {
  await db.query('update sessions set revoked_at = now() where token_hash = $1 and revoked_at is null', [
    hashToken(token),
  ]);
}

const secureCookies = () => process.env.APP_ENV === 'production';

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, secure: secureCookies(), sameSite: 'strict', path: '/' });
}

/** Keeps the real super-admin session available while the primary cookie acts as company support. */
export function setReturnSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(RETURN_SESSION_COOKIE, token, { httpOnly: true, secure: secureCookies(), sameSite: 'strict', path: '/' });
}

export function clearReturnSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(RETURN_SESSION_COOKIE, { httpOnly: true, secure: secureCookies(), sameSite: 'strict', path: '/' });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: secureCookies(), sameSite: 'strict', path: '/' });
}

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function csrfMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || expected === '' || given === '') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Registers cookie parsing, sets `request.session` (null when absent or invalid) and
 * enforces the CSRF header on state-changing requests that carry a session.
 * Not encapsulated: the decoration and hooks apply to the whole app.
 */
async function sessionPluginImpl(app: FastifyInstance, opts: { db: Pool; clock: Clock }): Promise<void> {
  await app.register(cookie);
  app.decorateRequest('session', null);
  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    request.session = token ? await getSession(opts.db, opts.clock, token) : null;
    if (request.session?.actingSuperAdminId) {
      const returnToken = request.cookies[RETURN_SESSION_COOKIE];
      if (returnToken) await touchSuperAdminReturnSession(opts.db, opts.clock, returnToken, request.session.actingSuperAdminId);
    }
    if (request.session && STATE_CHANGING.has(request.method)) {
      if (!csrfMatches(request.session.csrfToken, request.headers[CSRF_HEADER])) {
        return reply.code(403).send({ error: 'csrf' });
      }
    }
  });
}

(sessionPluginImpl as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
export const sessionPlugin = sessionPluginImpl;

