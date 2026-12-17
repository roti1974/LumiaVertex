import type { FastifyInstance } from 'fastify';
import type { Pool } from '../db/pools.js';

/**
 * GET /me: who the current session is, for the front end shell. Also returns the session's CSRF token so a
 * reloaded page (which keeps the token only in memory) can make changes again; only same-origin script can read it.
 */
export async function meRoutes(app: FastifyInstance, opts: { control: Pool }): Promise<void> {
  const { control } = opts;

  app.get('/me', async (req, reply) => {
    const s = req.session;
    if (!s) return reply.code(401).send({ error: 'unauthenticated' });
    const r = await control.query<{
      email: string;
      totp_enabled: boolean;
      company_name: string | null;
      acting_email: string | null;
    }>(
      `select u.email, u.totp_enabled,
              (select c.name from companies c where c.id = $2) as company_name,
              (select a.email from users a where a.id = $3) as acting_email
       from users u where u.id = $1`,
      [s.userId, s.companyId, s.actingSuperAdminId],
    );
    const row = r.rows[0];
    if (!row) return reply.code(401).send({ error: 'unauthenticated' });
    return {
      email: row.email,
      role: s.role,
      companyId: s.companyId,
      companyName: row.company_name,
      acting: s.actingSuperAdminId && row.acting_email ? { superAdminEmail: row.acting_email } : null,
      totpEnabled: row.totp_enabled,
      totpVerified: s.role === 'super_admin' && !!s.totpVerifiedAt,
      csrfToken: s.csrfToken,
    };
  });
}
