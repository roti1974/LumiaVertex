import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getAiSettingsForCompany } from '../aiSettings.js';
import { draftSkill } from '../cards/research.js';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';
import { realSuperAdminOnly } from './routes.js';

const key = z.enum(['card_coach', 'stage_investigator']);
const fields = z.object({ instructions: z.string().trim().min(1).max(4000) }).strict();
const update = fields.extend({ version: z.number().int().positive() });

export async function skillRoutes(app: FastifyInstance, { db, control, clock, settingsKey }: {
  db: Pool; control: Pool; clock: Clock; settingsKey: string;
}) {
  app.addHook('preHandler', realSuperAdminOnly);
  let lastDraftAt = -Infinity;
  app.get('/console/skills', async () => ({
    skills: (await db.query('select key, instructions, version from platform_skills order by key')).rows,
  }));
  app.put<{ Params: { key: string } }>('/console/skills/:key', async (req, reply) => {
    const skill = key.safeParse(req.params.key);
    const body = update.safeParse(req.body);
    if (!skill.success || !body.success) return reply.code(400).send({ error: 'invalid_request' });
    const { rows } = await db.query(
      `with changed as (
         update platform_skills set instructions = $1, version = version + 1
         where key = $2 and version = $3 returning key, version
       ), recorded as (
         insert into audit_events (actor_user_id, action, detail, created_at)
         select $4, 'platform_skill_changed', jsonb_build_object('skill', key, 'version', version), $5 from changed
       ) select * from changed`,
      [body.data.instructions, skill.data, body.data.version, req.session!.userId, clock.now()],
    );
    if (!rows[0]) return reply.code(409).send({ error: 'skill_changed' });
    return rows[0];
  });
  app.post<{ Params: { key: string } }>('/console/skills/:key/draft', async (req, reply) => {
    const skill = key.safeParse(req.params.key);
    const body = fields.safeParse(req.body);
    if (!skill.success || !body.success) return reply.code(400).send({ error: 'invalid_request' });
    const now = clock.now().getTime();
    if (now - lastDraftAt < 10_000) return reply.code(429).send({ error: 'try_again' });
    const settings = await getAiSettingsForCompany(control, null, settingsKey);
    if (!settings.apiKey) return reply.code(409).send({ error: 'ai_not_configured' });
    if (now - lastDraftAt < 10_000) return reply.code(429).send({ error: 'try_again' });
    lastDraftAt = now;
    try {
      return { draft: await draftSkill({ apiKey: settings.apiKey, model: settings.model }, {
        scope: skill.data, current: body.data.instructions,
      }) };
    } catch {
      return reply.code(502).send({ error: 'draft_failed' });
    }
  });
}
