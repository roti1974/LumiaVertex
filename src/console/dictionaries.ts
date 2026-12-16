import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import { loadDictionaryTemplates } from '../connections/dictionaryTemplates.js';
import { KINDS, type ConnectionKind, type SystemProfile } from '../connectors/types.js';
import type { Pool } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import { realSuperAdminOnly } from './routes.js';

const text = z.string().trim().min(1).max(40_000);
const body = z.object({
  industry: z.string().trim().min(1).max(100),
  subIndustry: z.string().trim().min(1).max(100),
  dictionary: text,
  instructions: text,
}).strict();
const templateBody = body.extend({ kind: z.enum(KINDS) });
const companyParams = z.object({ id: z.string().uuid() });
const connectionParams = companyParams.extend({ connectionId: z.string().uuid() });

export async function dictionaryRoutes(app: FastifyInstance, { db, data, clock }: { db: Pool; data: Pool; clock: Clock }) {
  app.addHook('preHandler', realSuperAdminOnly);

  app.get('/console/dictionary-templates', async () => ({ templates: await loadDictionaryTemplates(db) }));

  app.put('/console/dictionary-templates', async (req, reply) => {
    const parsed = templateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const { industry, subIndustry, kind, dictionary, instructions } = parsed.data;
    await db.query(
      `insert into dictionary_templates (industry, sub_industry, kind, dictionary, instructions)
       values ($1, $2, $3, $4, $5) on conflict (industry, sub_industry, kind)
       do update set dictionary = excluded.dictionary, instructions = excluded.instructions`,
      [industry, subIndustry, kind, dictionary, instructions],
    );
    return { ok: true };
  });

  app.get('/console/companies/:id/connection-dictionaries', async (req, reply) => {
    const parsed = companyParams.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: 'not_found' });
    return withCompany(data, parsed.data.id, async (client) => {
      const { rows } = await client.query<{
        id: string; kind: ConnectionKind; accountLabel: string | null;
        profile: SystemProfile | null; builtAt: Date | null;
        industry: string | null; subIndustry: string | null; dictionary: string | null;
        instructions: string | null; reviewedAt: Date | null; draft: string | null; draftInstructions: string | null; draftedAt: Date | null;
        companyInstructions: string | null;
      }>(
        `select c.id, c.kind, c.account_label as "accountLabel", p.profile, p.built_at as "builtAt",
                coalesce(d.industry, s.industry) as industry, coalesce(d.sub_industry, s.sub_industry) as "subIndustry",
                d.dictionary, d.instructions, d.reviewed_at as "reviewedAt", d.draft, d.draft_instructions as "draftInstructions", d.drafted_at as "draftedAt",
                s.instructions as "companyInstructions"
         from connections c
         left join system_profiles p on p.company_id = c.company_id and p.kind = c.kind
         left join connection_dictionaries d on d.company_id = c.company_id and d.connection_id = c.id
         left join connection_dictionary_settings s on s.company_id = c.company_id and s.connection_id = c.id
         order by c.kind`,
      );
      const { rows: [mapping] } = await client.query(
        `select draft, drafted_at as "draftedAt", approved, reviewed_at as "reviewedAt",
                (run_id is not null) as generating, last_error_at as "lastErrorAt" from cross_system_mappings`,
      );
      return { connections: rows, mapping: mapping ?? null };
    });
  });

  app.put('/console/companies/:id/cross-system-mapping', async (req, reply) => {
    const params = companyParams.safeParse(req.params);
    const parsed = z.object({ markdown: text }).strict().safeParse(req.body);
    if (!params.success) return reply.code(404).send({ error: 'not_found' });
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const reviewedAt = clock.now();
    const saved = await withCompany(data, params.data.id, (client) => client.query(
      `update cross_system_mappings set approved = $1, reviewed_at = $2, reviewed_by = $3
       where drafted_at is not null`, [parsed.data.markdown, reviewedAt, req.session!.userId],
    ));
    if (!saved.rowCount) return reply.code(409).send({ error: 'mapping_draft_required' });
    return { reviewedAt };
  });

  app.put('/console/companies/:id/connection-dictionaries/:connectionId', async (req, reply) => {
    const params = connectionParams.safeParse(req.params);
    const parsed = body.safeParse(req.body);
    if (!params.success) return reply.code(404).send({ error: 'not_found' });
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const { id, connectionId } = params.data;
    const { industry, subIndustry, dictionary, instructions } = parsed.data;
    const reviewedAt = clock.now();
    const saved = await withCompany(data, id, (client) => client.query(
      `insert into connection_dictionaries (company_id, connection_id, industry, sub_industry, dictionary, instructions, reviewed_by, reviewed_at)
       select company_id, id, $2, $3, $4, $5, $6, $7 from connections where id = $1
       on conflict (company_id, connection_id) do update
       set industry = excluded.industry, sub_industry = excluded.sub_industry, dictionary = excluded.dictionary,
           instructions = excluded.instructions, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at`,
      [connectionId, industry, subIndustry, dictionary, instructions, req.session!.userId, reviewedAt],
    ));
    if (!saved.rowCount) return reply.code(404).send({ error: 'not_found' });
    return { reviewedAt };
  });
}
