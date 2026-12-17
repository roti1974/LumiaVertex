import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordLoginEvent } from '../auth/loginHistory.js';
import { createSession, SESSION_COOKIE, setReturnSessionCookie, setSessionCookie } from '../auth/sessions.js';
import { verifyTotpForUser } from '../auth/totp.js';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import type { Pool } from '../db/pools.js';
import { realSuperAdminOnly } from './routes.js';

export const LOGIN_AS_MINUTES = 60;

const body = z.object({ totp: z.string().regex(/^\d{6}$/).optional() });

/**
 * POST /console/companies/:id/login-as. Registered by app.ts as its own plugin with the same
 * "real super admin session only" guard as the console. `authDb` is the app_control pool for the
 * control database: console_role must not read TOTP secrets or create sessions, so the
 * TOTP check and session creation use the same auth functions as the login routes.
 * The console never receives the data pool.
 */
export async function loginAsRoutes(
  app: FastifyInstance,
  opts: { authDb: Pool; clock: Clock; config: Config },
): Promise<void> {
  const { authDb, clock, config } = opts;
  const uuid = z.string().uuid();
  app.addHook('preHandler', realSuperAdminOnly);

  app.post('/console/companies/:id/login-as', async (req, reply) => {
    const id = uuid.safeParse((req.params as { id: string }).id);
    const company = id.success
      ? (await authDb.query<{ name: string; status: string; support_id: string | null; support_email: string | null }>(
          `select c.name, c.status, s.id as support_id, s.email as support_email
           from companies c
           left join lateral (select u.id, u.email from users u
                              where u.company_id = c.id and u.role = 'support' and u.status = 'active' limit 1) s on true
           where c.id = $1`,
          [id.data],
        )).rows[0]
      : undefined;
    if (!id.success || !company?.support_id) return reply.code(404).send({ error: 'not_found' });

    if (company.status === 'suspended') return reply.code(409).send({ error: 'company_suspended' });

    const returnToken = req.cookies[SESSION_COOKIE];
    if (!returnToken) return reply.code(401).send({ error: 'unauthenticated' });

    const p = body.safeParse(req.body ?? {});
    const saId = req.session!.userId;
    if (!req.session!.totpVerifiedAt) {
      if (!p.success || !p.data.totp || !(await verifyTotpForUser(authDb, clock, saId, p.data.totp, config.totpEncKey))) {
        // A parallel request may have completed the one-time check while this request was validating.
        const current = await authDb.query<{ totp_verified_at: Date | null }>(
          'select totp_verified_at from sessions where id = $1 and revoked_at is null and expires_at > $2',
          [req.session!.id, clock.now()],
        );
        if (!current.rows[0]?.totp_verified_at) return reply.code(401).send({ error: 'invalid_totp' });
      }
      await authDb.query(
        'update sessions set totp_verified_at = coalesce(totp_verified_at, $2) where id = $1',
        [req.session!.id, clock.now()],
      );
    }

    const { token, session } = await createSession(authDb, clock, {
      userId: company.support_id,
      actingSuperAdminId: saId,
      absoluteMinutes: LOGIN_AS_MINUTES,
    });
    await recordLoginEvent(authDb, {
      userId: company.support_id,
      companyId: id.data,
      email: company.support_email ?? '',
      ip: req.ip,
      userAgent: String(req.headers['user-agent'] ?? ''),
      kind: 'login_as_start',
      actingSuperAdminId: saId,
    });
    setReturnSessionCookie(reply, returnToken);
    setSessionCookie(reply, token);
    return { banner: `Acting on behalf of ${company.name}`, csrfToken: session.csrfToken };
  });
}
