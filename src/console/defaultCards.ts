import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { cardInput } from '../cards/schema.js';
import { realSuperAdminOnly } from './routes.js';

/** Default card fields: every card field except position, which the set's order decides. */
const defaultCardInput = cardInput.omit({ position: true });
const uuid = z.string().uuid();
const orderBody = z.object({ ids: z.array(uuid).max(1000) }).strict();

type Row = { id: string; position: number; fields: Record<string, unknown> };
const out = (r: Row) => ({ ...defaultCardInput.parse(r.fields), id: r.id, position: r.position });

/**
 * Console editor for the cards every new company starts with (design section 11).
 * Real super admin only; `db` is the console_role pool for the control database.
 */
export async function defaultCardRoutes(app: FastifyInstance, opts: { db: Pool; clock: Clock }): Promise<void> {
  const { db, clock } = opts;
  app.addHook('preHandler', realSuperAdminOnly);

  const audit = (req: FastifyRequest, action: string, detail: unknown) =>
    db.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values (null, $1, $2, $3, $4)`,
      [req.session!.userId, action, JSON.stringify(detail), clock.now()],
    );

  const list = async () =>
    (await db.query<Row>('select id, position, fields from default_cards order by position, id')).rows.map(out);

  app.get('/console/default-cards', async () => ({ cards: await list() }));

  app.post('/console/default-cards', async (req, reply) => {
    const p = defaultCardInput.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const r = await db.query<Row>(
      `insert into default_cards (position, fields, updated_at)
       values ((select coalesce(max(position), 0) + 1 from default_cards), $1, $2)
       returning id, position, fields`,
      [JSON.stringify(p.data), clock.now()],
    );
    await audit(req, 'default_card_created', { id: r.rows[0]!.id });
    return reply.code(201).send({ card: out(r.rows[0]!) });
  });

  // Registered before /:id so "order" is never read as an id.
  app.put('/console/default-cards/order', async (req, reply) => {
    const p = orderBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const ids = p.data.ids;
    const client = await db.connect();
    try {
      await client.query('begin');
      const cur = (await client.query<{ id: string }>('select id from default_cards for update')).rows.map((r) => r.id);
      const same = ids.length === cur.length && new Set(ids).size === ids.length && ids.every((id) => cur.includes(id));
      if (!same) {
        await client.query('rollback');
        return reply.code(400).send({ error: 'invalid_request' });
      }
      await client.query(
        `update default_cards d set position = o.pos, updated_at = $2
         from unnest($1::uuid[]) with ordinality as o(id, pos) where d.id = o.id`,
        [ids, clock.now()],
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    await audit(req, 'default_cards_reordered', { ids });
    return { cards: await list() };
  });

  app.put('/console/default-cards/:id', async (req, reply) => {
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const p = defaultCardInput.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const r = await db.query<Row>(
      'update default_cards set fields = $2, updated_at = $3 where id = $1 returning id, position, fields',
      [id.data, JSON.stringify(p.data), clock.now()],
    );
    if (!r.rowCount) return reply.code(404).send({ error: 'not_found' });
    await audit(req, 'default_card_updated', { id: id.data });
    return { card: out(r.rows[0]!) };
  });

  app.delete('/console/default-cards/:id', async (req, reply) => {
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const r = await db.query('delete from default_cards where id = $1', [id.data]);
    if (!r.rowCount) return reply.code(404).send({ error: 'not_found' });
    await audit(req, 'default_card_deleted', { id: id.data });
    return reply.code(204).send();
  });
}
