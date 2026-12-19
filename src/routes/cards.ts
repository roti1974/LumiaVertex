import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import type { Clock } from '../clock.js';
import type { Session } from '../auth/sessions.js';
import type { Pool } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import {
  CARD_COLUMNS,
  FIELD_COLUMNS,
  FIELD_NAMES,
  cardInput,
  cardPatch,
  rowToCard,
  type FieldName,
} from '../cards/schema.js';
import { copySeedIfNeeded } from '../cards/seed.js';
import { decryptForCompany } from '../crypto/companyKey.js';
import { readReferenceSummary } from '../cards/referenceSummary.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Changes = Record<string, { from: unknown; to: unknown }>;
type CompanySession = Session & { companyId: string };

/** Company cards: list, create, edit with version checks, delete, history. Data access only through withCompany. */
export async function cardRoutes(
  app: FastifyInstance,
  opts: { data: Pool; control: Pool; clock: Clock; connectorKey: string },
): Promise<void> {
  const { data, control, clock, connectorKey } = opts;

  function requireCompany(req: FastifyRequest, reply: FastifyReply): CompanySession | null {
    const s = req.session;
    if (!s?.companyId) {
      reply.code(401).send({ error: 'unauthenticated' });
      return null;
    }
    return s as CompanySession;
  }

  const cardId = (req: FastifyRequest): string | null => {
    const id = (req.params as { id?: string }).id;
    return id && UUID_RE.test(id) ? id : null;
  };

  async function audit(s: CompanySession, action: string, id: string): Promise<void> {
    await control.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values ($1, $2, $3, $4, $5)`,
      [s.companyId, s.userId, action, JSON.stringify({ cardId: id, actingSuperAdminId: s.actingSuperAdminId }), clock.now()],
    );
  }

  async function recordEvent(c: PoolClient, s: CompanySession, id: string, changes: Changes, at: Date): Promise<void> {
    await c.query(
      `insert into card_events (company_id, card_id, user_id, acting_super_admin_id, changes, created_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [s.companyId, id, s.userId, s.actingSuperAdminId, JSON.stringify(changes), at],
    );
  }

  async function listCards(req: FastifyRequest, reply: FastifyReply, includeSummary: boolean) {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    await copySeedIfNeeded(data, control, s.companyId, clock);
    return withCompany(data, s.companyId, async (c) => {
      const { rows } = await c.query(`select ${CARD_COLUMNS} from cards order by lane, position, created_at, id`);
      const cards = rows.map(rowToCard);
      if (!includeSummary) return { cards };
      const source = (await c.query<{ contents_enc: string }>(
        `select contents_enc from sample_reference_files
         where name = 'AI Automation Roadmap.html'`,
      )).rows[0];
      if (!source) return { cards, referenceSummary: null };
      const archive = decryptForCompany(source.contents_enc, connectorKey, s.companyId);
      return { cards, referenceSummary: readReferenceSummary(Buffer.from(archive, 'base64').toString('utf8')) };
    });
  }

  app.get('/cards', (req, reply) => listCards(req, reply, false));
  app.get('/cards/summary', (req, reply) => listCards(req, reply, true));

  app.post('/cards', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const p = cardInput.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const f = p.data;
    const now = clock.now();
    const row = await withCompany(data, s.companyId, async (c) => {
      const cols = FIELD_NAMES.map((n) => FIELD_COLUMNS[n]);
      const r = await c.query(
        `insert into cards (company_id, acting_super_admin_id, created_at, updated_at, updated_by, ${cols.join(', ')})
         values ($1, $2, $3, $3, $4, ${cols.map((_, i) => `$${i + 5}`).join(', ')})
         returning ${CARD_COLUMNS}`,
        [s.companyId, s.actingSuperAdminId, now, s.userId, ...FIELD_NAMES.map((n) => f[n])],
      );
      const created = r.rows[0];
      const changes: Changes = {};
      for (const n of FIELD_NAMES) changes[n] = { from: null, to: f[n] };
      await recordEvent(c, s, created.id, changes, now);
      return created;
    });
    await audit(s, 'card_created', row.id);
    return reply.code(201).send({ card: rowToCard(row) });
  });

  app.patch('/cards/:id', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const id = cardId(req);
    if (!id) return reply.code(404).send({ error: 'not_found' });
    const p = cardPatch.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    const { version, ...fields } = p.data;
    const now = clock.now();
    const result = await withCompany(data, s.companyId, async (c) => {
      const cur = (await c.query(`select ${CARD_COLUMNS} from cards where id = $1 for update`, [id])).rows[0];
      if (!cur) return { kind: 'not_found' as const };
      if (cur.version !== version) return { kind: 'conflict' as const, row: cur };
      const changes: Changes = {};
      for (const n of Object.keys(fields) as FieldName[]) {
        const to = fields[n];
        const from = cur[FIELD_COLUMNS[n]];
        if (to !== undefined && to !== from) changes[n] = { from, to };
      }
      const names = Object.keys(changes) as FieldName[];
      if (names.length === 0) return { kind: 'ok' as const, row: cur };
      const sets = names.map((n, i) => `${FIELD_COLUMNS[n]} = $${i + 4}`);
      const r = await c.query(
        `update cards set ${sets.join(', ')}, version = version + 1, updated_at = $2, updated_by = $3
         where id = $1 returning ${CARD_COLUMNS}`,
        [id, now, s.userId, ...names.map((n) => changes[n]!.to)],
      );
      await recordEvent(c, s, id, changes, now);
      return { kind: 'ok' as const, row: r.rows[0] };
    });
    if (result.kind === 'not_found') return reply.code(404).send({ error: 'not_found' });
    if (result.kind === 'conflict') return reply.code(409).send({ error: 'version_conflict', card: rowToCard(result.row) });
    return { card: rowToCard(result.row) };
  });

  app.delete('/cards/:id', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    if (s.role !== 'company_admin') return reply.code(403).send({ error: 'forbidden' });
    const id = cardId(req);
    if (!id) return reply.code(404).send({ error: 'not_found' });
    const removed = await withCompany(data, s.companyId, async (c) => {
      const r = await c.query('delete from cards where id = $1 returning id', [id]);
      if (!r.rowCount) return false;
      await recordEvent(c, s, id, { deleted: { from: false, to: true } }, clock.now());
      return true;
    });
    if (!removed) return reply.code(404).send({ error: 'not_found' });
    await audit(s, 'card_deleted', id);
    return reply.code(204).send();
  });

  app.get('/cards/:id/history', async (req, reply) => {
    const s = requireCompany(req, reply);
    if (!s) return reply;
    const id = cardId(req);
    if (!id) return reply.code(404).send({ error: 'not_found' });
    const rows = await withCompany(data, s.companyId, async (c) => {
      const exists = await c.query('select 1 from cards where id = $1', [id]);
      if (!exists.rowCount) return null;
      return (
        await c.query(
          `select user_id, acting_super_admin_id, changes, created_at from card_events
           where card_id = $1 order by created_at, seq`,
          [id],
        )
      ).rows;
    });
    if (!rows) return reply.code(404).send({ error: 'not_found' });
    const userIds = [...new Set(rows.map((r) => r.user_id as string | null).filter((x): x is string => !!x))];
    const emails = new Map<string, string>();
    if (userIds.length) {
      // Only this company's users (including its support user) can have edited its cards.
      const u = await control.query<{ id: string; email: string }>(
        'select id, email from users where id = any($1::uuid[]) and company_id = $2',
        [userIds, s.companyId],
      );
      for (const r of u.rows) emails.set(r.id, r.email);
    }
    return {
      events: rows.map((r) => ({
        at: r.created_at,
        userEmail: (r.user_id && emails.get(r.user_id)) ?? null,
        actingSuperAdmin: r.acting_super_admin_id !== null,
        changes: r.changes,
      })),
    };
  });
}
