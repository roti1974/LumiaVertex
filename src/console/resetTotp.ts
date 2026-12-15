import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { verifyTotpForUser } from '../auth/totp.js';
import { clearTotp, inTransaction } from '../auth/totpReset.js';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import type { Pool } from '../db/pools.js';
import { realSuperAdminOnly } from './routes.js';

const body = z.object({ totp: z.string().regex(/^\d{6}$/) });
const uuid = z.string().uuid();

/**
 * POST /console/users/:id/reset-totp. Its own plugin, like log in as, because the super admin's TOTP
 * check reads the TOTP secret, which only app_control (`authDb`) may read. The reset itself runs on
 * the console_role pool: column-level UPDATE on the TOTP columns of users, an audit row, and
 * console_revoke_user_sessions() (a SECURITY DEFINER function that can only revoke one user's
 * sessions), all in one transaction. console_role gets no access to sessions or other user columns.
 */
export async function resetTotpRoutes(
  app: FastifyInstance,
  opts: { consoleDb: Pool; authDb: Pool; clock: Clock; config: Config },
): Promise<void> {
  const { consoleDb, authDb, clock, config } = opts;
  app.addHook('preHandler', realSuperAdminOnly);

  app.post('/console/users/:id/reset-totp', async (req, reply) => {
    const id = uuid.safeParse((req.params as { id: string }).id);
    const target = id.success
      ? (await consoleDb.query<{ id: string }>('select id from users where id = $1', [id.data])).rows[0]
      : undefined;
    if (!target) return reply.code(404).send({ error: 'not_found' });
    const saId = req.session!.userId;
    if (target.id === saId) return reply.code(400).send({ error: 'cannot_reset_self' });

    const p = body.safeParse(req.body);
    if (!p.success || !(await verifyTotpForUser(authDb, clock, saId, p.data.totp, config.totpEncKey))) {
      return reply.code(401).send({ error: 'invalid_totp' });
    }

    await inTransaction(consoleDb, async (c) => {
      const cleared = await clearTotp(c, target.id);
      await c.query('select console_revoke_user_sessions($1)', [target.id]);
      await c.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
         values ($1, $2, 'totp_reset', $3, $4)`,
        [cleared?.companyId ?? null, saId, JSON.stringify({ userId: target.id, via: 'console' }), clock.now()],
      );
    });
    return { ok: true };
  });
}
