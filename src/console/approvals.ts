import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { realSuperAdminOnly } from './routes.js';

const uuid = z.string().uuid();
const decisionBody = z.object({ note: z.string().trim().max(500).optional() }).strict();

/**
 * Operations-system addresses waiting for the super admin (design section 10). Control database only:
 * the console sees the company, the address and who asked, never a credential.
 */
export async function approvalRoutes(app: FastifyInstance, opts: { db: Pool; clock: Clock }): Promise<void> {
  const { db, clock } = opts;
  app.addHook('preHandler', realSuperAdminOnly);

  app.get('/console/approvals', async () => {
    const r = await db.query(
      `select a.id, a.company_id, c.name as company_name, a.address, a.status, a.requested_at, u.email as requested_by,
              a.decided_at, a.note
       from connection_approvals a join companies c on c.id = a.company_id left join users u on u.id = a.requested_by
       order by (a.status = 'pending') desc, a.requested_at desc limit 500`,
    );
    return {
      approvals: r.rows.map((a) => ({
        id: a.id,
        companyId: a.company_id,
        companyName: a.company_name,
        address: a.address,
        status: a.status,
        requestedAt: a.requested_at,
        requestedBy: a.requested_by,
        decidedAt: a.decided_at,
        note: a.note,
      })),
    };
  });

  for (const [verb, status] of [
    ['approve', 'approved'],
    ['reject', 'rejected'],
  ] as const) {
    app.post(`/console/approvals/:id/${verb}`, async (req, reply) => {
      const id = uuid.safeParse((req.params as { id: string }).id);
      const p = decisionBody.safeParse(req.body ?? {});
      if (!id.success) return reply.code(404).send({ error: 'not_found' });
      if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
      const now = clock.now();
      const r = await db.query<{ company_id: string; address: string }>(
        `update connection_approvals set status = $2, decided_by = $3, decided_at = $4, note = $5 where id = $1
         returning company_id, address`,
        [id.data, status, req.session!.userId, now, p.data.note || null],
      );
      const row = r.rows[0];
      if (!row) return reply.code(404).send({ error: 'not_found' });
      await db.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values ($1, $2, $3, $4, $5)`,
        [row.company_id, req.session!.userId, `operations_address_${status}`, JSON.stringify({ address: row.address }), now],
      );
      return { ok: true };
    });
  }
}
