import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';

const createBody = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(10_000).optional(),
});

/** Phase-0 placeholder: proves company isolation end to end. Data access only through withCompany. */
export async function cardRoutes(
  app: FastifyInstance,
  opts: { data: Pool; control: Pool; clock: Clock },
): Promise<void> {
  const { data, control, clock } = opts;

  app.get('/cards', async (req, reply) => {
    const s = req.session;
    if (!s?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    const rows = await withCompany(data, s.companyId, async (c) =>
      (await c.query('select id, title, body, created_at from cards order by created_at, id')).rows,
    );
    return {
      cards: rows.map((r) => ({ id: r.id, title: r.title, body: r.body, createdAt: r.created_at })),
    };
  });

  app.post('/cards', async (req, reply) => {
    const s = req.session;
    if (!s?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    const p = createBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const companyId = s.companyId;
    const id = await withCompany(data, companyId, async (c) =>
      (
        await c.query(
          `insert into cards (company_id, title, body, acting_super_admin_id) values ($1, $2, $3, $4) returning id`,
          [companyId, p.data.title, p.data.body ?? null, s.actingSuperAdminId],
        )
      ).rows[0].id as string,
    );
    await control.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values ($1, $2, 'card_created', $3, $4)`,
      [companyId, s.userId, JSON.stringify({ cardId: id, actingSuperAdminId: s.actingSuperAdminId }), clock.now()],
    );
    return reply.code(201).send({ id });
  });
}
