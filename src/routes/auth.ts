import QRCode from 'qrcode';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { issueEmailCode, rehearseIssueEmailCode, verifyEmailCode, type CodePurpose } from '../auth/emailCode.js';
import {
  LOCKOUT_DURATION_MS,
  LOCKOUT_FAILURES,
  LOCKOUT_WINDOW_MS,
  rateLimitHook,
  type IpLimiter,
} from '../auth/limits.js';
import { recordLoginEvent, type LoginEventKind } from '../auth/loginHistory.js';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../auth/password.js';
import {
  SESSION_COOKIE,
  clearSessionCookie,
  clearReturnSessionCookie,
  getSession,
  RETURN_SESSION_COOKIE,
  createSession,
  revokeSession,
  revokeUserSessions,
  setSessionCookie,
} from '../auth/sessions.js';
import { enableTotpIfUnchanged, storeNewSecret, totpUri, verifyTotpForUser, verifyTotpReturningCipher } from '../auth/totp.js';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { sendInBackground, type Mailer } from '../mail/mailer.js';

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING_ATTEMPTS = 5;

// Verified against when the email is unknown or the account is unusable, so timing matches a real user.
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

const loginBody = z.object({ email: z.string().max(320), password: z.string().min(1).max(1024) });
const verifyBody = z.object({
  pendingId: z.string().min(1).max(200),
  code: z.string().regex(/^\d{6}$/),
});

const confirmBody = z.object({
  pendingId: z.string().min(1).max(200).optional(),
  code: z.string().regex(/^\d{6}$/),
  /** Required when enabling from a session: the code emailed by /auth/totp/setup. */
  emailCode: z.string().regex(/^\d{6}$/).optional(),
});
const setupBody = z.object({ pendingId: z.string().min(1).max(200).optional() }).default({});

const resetStartBody = z.object({ email: z.string().max(320) });
const resetFinishBody = z.object({
  email: z.string().max(320),
  code: z.string().regex(/^\d{6}$/),
  newPassword: z.string().min(1).max(1024),
  totp: z.string().regex(/^\d{6}$/).optional(),
});

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

type UserRow = {
  id: string;
  company_id: string | null;
  email: string;
  role: string;
  status: string;
  password_hash: string | null;
  totp_enabled: boolean;
  failed_attempts: number;
  locked_until: Date | null;
  company_status: string | null;
};

export async function authRoutes(
  app: FastifyInstance,
  opts: { db: Pool; clock: Clock; mailer: Mailer; totpKey: string; limiter: IpLimiter },
): Promise<void> {
  const { db, clock, mailer, totpKey, limiter } = opts;

  const ctx = (req: FastifyRequest) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });
  const event = (
    req: FastifyRequest,
    kind: LoginEventKind,
    u: { id: string; company_id: string | null } | null,
    email: string,
  ) => recordLoginEvent(db, { userId: u?.id ?? null, companyId: u?.company_id ?? null, email, kind, ...ctx(req) });

  app.addHook(
    'onRequest',
    rateLimitHook(limiter, [
      '/auth/login',
      '/auth/verify',
      '/auth/totp/setup',
      '/auth/totp/confirm',
      '/auth/reset/start',
      '/auth/reset/finish',
    ]),
  );

  /** The one email a user gets when a daily cap pauses one of their emailed-code flows. */
  const lockNotice = (email: string, purpose: CodePurpose) => () =>
    sendInBackground(mailer, {
      to: email,
      subject:
        purpose === 'reset'
          ? 'Password reset paused on your VertexLumia account'
          : purpose === 'totp_enroll'
            ? 'Authenticator setup paused on your VertexLumia account'
            : 'Emailed codes paused on your VertexLumia account',
      text:
        'There have been too many emailed codes or wrong codes on your VertexLumia account in the last 24 hours, ' +
        `so ${purpose === 'reset' ? 'password reset' : purpose === 'totp_enroll' ? 'authenticator setup' : 'emailed codes'} ` +
        'for your account is paused for up to 24 hours. ' +
        'If this was not you, contact your administrator.',
    });

  async function createPending(userId: string | null, step: 'code' | 'totp' | 'totp_setup'): Promise<string> {
    const id = randomBytes(32).toString('base64url');
    const now = clock.now();
    await db.query(
      'insert into pending_logins (token_hash, user_id, step, expires_at, created_at) values ($1, $2, $3, $4, $5)',
      [hashToken(id), userId, step, new Date(now.getTime() + PENDING_TTL_MS), now],
    );
    return id;
  }

  /** Records a password failure; on the 10th in the window locks the account and emails the user. */
  async function registerFailure(req: FastifyRequest, u: UserRow): Promise<void> {
    const now = clock.now();
    const r = await db.query(
      `update users set
         failed_attempts = case when failed_window_start is null or failed_window_start <= $2
                                then 1 else failed_attempts + 1 end,
         failed_window_start = case when failed_window_start is null or failed_window_start <= $2
                                    then $3 else failed_window_start end
       where id = $1 returning failed_attempts`,
      [u.id, new Date(now.getTime() - LOCKOUT_WINDOW_MS), now],
    );
    await event(req, 'password_fail', u, u.email);
    if (r.rows[0].failed_attempts === LOCKOUT_FAILURES) {
      await db.query('update users set locked_until = $2 where id = $1', [
        u.id,
        new Date(now.getTime() + LOCKOUT_DURATION_MS),
      ]);
      await event(req, 'locked', u, u.email);
      sendInBackground(mailer, {
        to: u.email,
        subject: 'Your VertexLumia account is temporarily locked',
        text:
          'There were 10 failed sign-in attempts on your VertexLumia account. ' +
          'It is locked for 15 minutes. If this was not you, contact your administrator.',
      });
    }
  }

  /**
   * Atomically spends one attempt on a live pending login of one of the given steps (so concurrent
   * guesses cannot exceed the cap). Returns null when missing, expired, used, wrong step or exhausted.
   */
  async function reservePending(
    tokenHash: string,
    now: Date,
    steps: string[],
  ): Promise<{ id: string; userId: string; step: 'code' | 'totp' | 'totp_setup' } | null> {
    const r = await db.query<{ id: string; user_id: string; step: 'code' | 'totp' | 'totp_setup' }>(
      `update pending_logins set attempts = attempts + 1
       where token_hash = $1 and used_at is null and expires_at > $2 and attempts < $3
         and user_id is not null and step = any($4)
       returning id, user_id, step`,
      [tokenHash, now, MAX_PENDING_ATTEMPTS, steps],
    );
    const row = r.rows[0];
    return row ? { id: row.id, userId: row.user_id, step: row.step } : null;
  }

  app.post('/auth/login', async (req, reply) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const email = parsed.data.email.trim().toLowerCase();
    const now = clock.now();

    const found = await db.query<UserRow>(
      `select u.id, u.company_id, u.email, u.role, u.status, u.password_hash, u.totp_enabled,
              u.failed_attempts, u.locked_until, c.status as company_status
       from users u left join companies c on c.id = u.company_id
       where lower(u.email) = $1`,
      [email],
    );
    const u = found.rows[0];
    const usable =
      !!u && u.status === 'active' && u.company_status !== 'suspended' && !!u.password_hash;
    const locked = !!u?.locked_until && new Date(u.locked_until).getTime() > now.getTime();

    // Always one argon2 verification, real or dummy, so timing does not reveal the account.
    const passwordOk = await verifyPassword(usable ? u!.password_hash! : DUMMY_HASH, parsed.data.password);

    if (!usable || locked || !passwordOk) {
      if (usable && !locked) await registerFailure(req, u!);
      else if (u) await event(req, 'password_fail', u, u.email);
      else await event(req, 'password_fail', null, email);
      return { step: 'code', pendingId: await createPending(null, 'code') };
    }

    await db.query('update users set failed_attempts = 0, failed_window_start = null where id = $1', [u!.id]);
    await event(req, 'password_ok', u!, u!.email);

    if (u!.role === 'super_admin' && !u!.totp_enabled) {
      // Restricted state: the pending only works with /auth/totp/setup and /auth/totp/confirm.
      return { step: 'totp_setup', pendingId: await createPending(u!.id, 'totp_setup') };
    }
    if (u!.totp_enabled) {
      return { step: 'totp', pendingId: await createPending(u!.id, 'totp') };
    }
    const issued = await issueEmailCode(db, clock, u!.id, 'login', lockNotice(u!.email, 'login'));
    if ('code' in issued) {
      sendInBackground(mailer, {
        to: u!.email,
        subject: 'Your VertexLumia sign-in code',
        text: `Your VertexLumia sign-in code is ${issued.code}. It is valid for 10 minutes.`,
      });
    }
    return { step: 'code', pendingId: await createPending(u!.id, 'code') };
  });

  app.post('/auth/verify', async (req, reply) => {
    const parsed = verifyBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const fail = () => reply.code(401).send({ error: 'invalid_credentials' });
    const now = clock.now();
    const tokenHash = hashToken(parsed.data.pendingId);

    const pending = await reservePending(tokenHash, now, ['code', 'totp']);
    if (!pending) return fail();

    const ur = await db.query<UserRow>(
      `select u.id, u.company_id, u.email, u.role, u.status, u.password_hash, u.totp_enabled,
              u.failed_attempts, u.locked_until, c.status as company_status
       from users u left join companies c on c.id = u.company_id where u.id = $1`,
      [pending.userId],
    );
    const u = ur.rows[0];
    if (!u || u.status !== 'active' || u.company_status === 'suspended') return fail();

    const ok =
      pending.step === 'totp'
        ? await verifyTotpForUser(db, clock, u.id, parsed.data.code, totpKey)
        : (await verifyEmailCode(db, clock, u.id, 'login', parsed.data.code, lockNotice(u.email, 'login'))) === 'ok';
    if (!ok) {
      await event(req, 'code_fail', u, u.email);
      return fail();
    }

    const claimed = await db.query(
      'update pending_logins set used_at = $2 where id = $1 and used_at is null returning id',
      [pending.id, now],
    );
    if (!claimed.rowCount) return fail();

    const { token, session } = await createSession(db, clock, {
      userId: u.id, ...(pending.step === 'totp' ? { totpVerifiedAt: now } : {}),
    });
    await db.query('update users set last_login_at = $2 where id = $1', [u.id, now]);
    await event(req, 'code_ok', u, u.email);
    setSessionCookie(reply, token);
    return { csrfToken: session.csrfToken };
  });

  const userForTotp = async (userId: string) =>
    (
      await db.query<UserRow>(
        `select u.id, u.company_id, u.email, u.role, u.status, u.password_hash, u.totp_enabled,
                u.failed_attempts, u.locked_until, c.status as company_status
         from users u left join companies c on c.id = u.company_id where u.id = $1`,
        [userId],
      )
    ).rows[0];

  app.post('/auth/totp/setup', async (req, reply) => {
    const parsed = setupBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    let userId: string;
    if (req.session) {
      if (req.session.actingSuperAdminId) return reply.code(403).send({ error: 'forbidden' });
      userId = req.session.userId;
    } else if (parsed.data.pendingId) {
      const p = await db.query<{ user_id: string }>(
        `select user_id from pending_logins
         where token_hash = $1 and step = 'totp_setup' and used_at is null and expires_at > $2
           and attempts < $3 and user_id is not null`,
        [hashToken(parsed.data.pendingId), clock.now(), MAX_PENDING_ATTEMPTS],
      );
      if (!p.rows[0]) return reply.code(401).send({ error: 'unauthenticated' });
      userId = p.rows[0].user_id;
    } else {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const u = await userForTotp(userId);
    if (!u || u.status !== 'active' || u.company_status === 'suspended') {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    if (u.totp_enabled) return reply.code(409).send({ error: 'totp_already_enabled' });
    let enrolCode: string | null = null;
    if (req.session) {
      // A session alone is not enough to add an authenticator: confirm also needs this emailed code.
      const issued = await issueEmailCode(db, clock, u.id, 'totp_enroll', lockNotice(u.email, 'totp_enroll'));
      if (!('code' in issued)) return reply.code(429).send({ error: 'too_many_codes' });
      enrolCode = issued.code;
    }
    const secret = await storeNewSecret(db, u.id, totpKey);
    if (!secret) return reply.code(409).send({ error: 'totp_already_enabled' });
    if (enrolCode) {
      sendInBackground(mailer, {
        to: u.email,
        subject: 'Your VertexLumia authenticator setup code',
        text:
          `Your code to add an authenticator app to your VertexLumia account is ${enrolCode}. ` +
          'It is valid for 10 minutes. If you did not ask for this, contact your administrator.',
      });
    }
    const uri = totpUri(secret, u.email);
    // Rendered on the server so the page needs no QR library; an SVG of rectangles only.
    const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1 });
    return { uri, qrSvg };
  });

  app.post('/auth/totp/confirm', async (req, reply) => {
    const parsed = confirmBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const fail = () => reply.code(401).send({ error: 'invalid_credentials' });
    const now = clock.now();

    let userId: string;
    let pendingRowId: string | null = null;
    if (req.session) {
      if (req.session.actingSuperAdminId) return reply.code(403).send({ error: 'forbidden' });
      if (!parsed.data.emailCode) return reply.code(400).send({ error: 'email_code_required' });
      userId = req.session.userId;
    } else if (parsed.data.pendingId) {
      const pending = await reservePending(hashToken(parsed.data.pendingId), now, ['totp_setup']);
      if (!pending) return fail();
      userId = pending.userId;
      pendingRowId = pending.id;
    } else {
      return reply.code(401).send({ error: 'unauthenticated' });
    }

    const u = await userForTotp(userId);
    if (!u || u.status !== 'active' || u.company_status === 'suspended') return fail();
    if (u.totp_enabled) return reply.code(409).send({ error: 'totp_already_enabled' });
    const verifiedCipher = await verifyTotpReturningCipher(db, clock, u.id, parsed.data.code, totpKey);
    if (!verifiedCipher) {
      await event(req, 'code_fail', u, u.email);
      return fail();
    }
    if (!pendingRowId) {
      const emailed = await verifyEmailCode(
        db, clock, u.id, 'totp_enroll', parsed.data.emailCode!, lockNotice(u.email, 'totp_enroll'),
      );
      if (emailed !== 'ok') {
        await event(req, 'code_fail', u, u.email);
        return fail();
      }
    }
    if (!(await enableTotpIfUnchanged(db, u.id, verifiedCipher))) {
      return reply.code(409).send({ error: 'totp_already_enabled' });
    }
    await db.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values ($1, $2, 'totp_enabled', $3, $4)`,
      [u.company_id, u.id, JSON.stringify({ via: pendingRowId ? 'first_sign_in' : 'session' }), now],
    );
    req.log.info({ userId: u.id, via: pendingRowId ? 'first_sign_in' : 'session' }, 'totp enabled');

    if (pendingRowId) {
      const claimed = await db.query(
        'update pending_logins set used_at = $2 where id = $1 and used_at is null returning id',
        [pendingRowId, now],
      );
      if (!claimed.rowCount) return fail();
    }
    if (!pendingRowId) return { ok: true };

    const { token, session } = await createSession(db, clock, { userId: u.id, totpVerifiedAt: now });
    await db.query('update users set last_login_at = $2 where id = $1', [u.id, now]);
    await event(req, 'code_ok', u, u.email);
    setSessionCookie(reply, token);
    return { csrfToken: session.csrfToken };
  });

  const RESET_USER_SQL = `select u.id, u.company_id, u.email, u.role, u.status, u.password_hash, u.totp_enabled,
              u.failed_attempts, u.locked_until, c.status as company_status
       from users u left join companies c on c.id = u.company_id
       where lower(u.email) = $1`;

  // Always 200 with the same body, so account existence is not revealed.
  app.post('/auth/reset/start', async (req, reply) => {
    const parsed = resetStartBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const email = parsed.data.email.trim().toLowerCase();
    const u = (await db.query<UserRow>(RESET_USER_SQL, [email])).rows[0];
    if (u && u.status === 'active' && u.company_status !== 'suspended' && u.password_hash) {
      const issued = await issueEmailCode(db, clock, u.id, 'reset', lockNotice(u.email, 'reset'));
      if ('code' in issued) {
        sendInBackground(mailer, {
          to: u.email,
          subject: 'Your VertexLumia password reset code',
          text: `Your VertexLumia password reset code is ${issued.code}. It is valid for 10 minutes. If you did not ask for this, ignore this email.`,
        });
      }
    } else {
      await rehearseIssueEmailCode(db, clock, 'reset');
    }
    return { ok: true };
  });

  app.post('/auth/reset/finish', async (req, reply) => {
    const parsed = resetFinishBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const policy = checkPasswordPolicy(parsed.data.newPassword);
    if (!policy.ok) return reply.code(400).send({ error: 'weak_password', reason: policy.reason });
    const fail = () => reply.code(401).send({ error: 'invalid_credentials' });
    const email = parsed.data.email.trim().toLowerCase();

    const u = (await db.query<UserRow>(RESET_USER_SQL, [email])).rows[0];
    if (!u || u.status !== 'active' || u.company_status === 'suspended' || !u.password_hash) return fail();

    // Emailed code first: TOTP is only checked after a good code, so strangers cannot burn the TOTP failure cap.
    if ((await verifyEmailCode(db, clock, u.id, 'reset', parsed.data.code, lockNotice(u.email, 'reset'))) !== 'ok') {
      return fail();
    }
    if (u.role === 'super_admin' || u.totp_enabled) {
      if (!parsed.data.totp) return fail();
      if (!(await verifyTotpForUser(db, clock, u.id, parsed.data.totp, totpKey))) return fail();
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query(
        'update users set password_hash = $2, failed_attempts = 0, failed_window_start = null, locked_until = null where id = $1',
        [u.id, newHash],
      );
      await revokeUserSessions(client, u.id);
      await client.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
         values ($1, $2, 'password_reset', null, $3)`,
        [u.company_id, u.id, clock.now()],
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    await event(req, 'password_reset', u, u.email);
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    if (req.session == null) return reply.code(401).send({ error: 'unauthenticated' });
    const token = req.cookies[SESSION_COOKIE];
    const acting = req.session.actingSuperAdminId;
    const returnToken = acting ? req.cookies[RETURN_SESSION_COOKIE] : undefined;
    const returnSession = returnToken ? await getSession(db, clock, returnToken) : null;
    const canReturn = !!acting && returnSession?.role === 'super_admin' &&
      returnSession.userId === acting && returnSession.actingSuperAdminId === null;
    if (token) await revokeSession(db, token);
    const u = await db.query<{ email: string; company_id: string | null }>(
      'select email, company_id from users where id = $1',
      [req.session.userId],
    );
    await recordLoginEvent(db, {
      userId: req.session.userId,
      companyId: u.rows[0]?.company_id ?? null,
      email: u.rows[0]?.email ?? '',
      kind: acting ? 'login_as_end' : 'logout',
      actingSuperAdminId: acting ?? undefined,
      ...ctx(req),
    });
    if (canReturn && returnToken) {
      setSessionCookie(reply, returnToken);
      clearReturnSessionCookie(reply);
      return { ok: true, returnedToSuperAdmin: true };
    }
    clearSessionCookie(reply);
    clearReturnSessionCookie(reply);
    return { ok: true, returnedToSuperAdmin: false };
  });
}

