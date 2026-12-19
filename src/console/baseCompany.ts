import type { FastifyInstance } from 'fastify';
import { BASE_NAME, importBaseReference, industryGuide, referencePackage, REFERENCE_BODY_LIMIT } from '../cards/baseCompany.js';
import { ImportError } from '../cards/importBoard.js';
import type { Clock } from '../clock.js';
import type { Pools } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import { realSuperAdminOnly } from './routes.js';
import { loadIndustryGuides } from '../connections/industryGuides.js';
import { loadIndustryCatalog } from '../connections/industryCatalog.js';

export async function baseCompanyRoutes(app: FastifyInstance, { pools, clock, key }: {
  pools: Pools; clock: Clock; key: string;
}) {
  app.addHook('preHandler', realSuperAdminOnly);
  app.get('/console/base-company', async () => {
    const { rows } = await pools.consoleControl.query<{ company_id: string }>('select company_id from base_company');
    const id = rows[0]?.company_id;
    const summary = id ? await withCompany(pools.data, id, async (c) => ({
      ...(await c.query<{ industry: string; subIndustry: string }>(
        'select industry, sub_industry as "subIndustry" from sample_reference',
      )).rows[0],
      cards: (await c.query<{ count: number }>('select count(*)::int as count from cards')).rows[0]!.count,
      files: (await c.query<{ name: string }>('select name from sample_reference_files order by name')).rows.map((file) => file.name),
    })) : null;
    const [guides, industries] = await Promise.all([
      loadIndustryGuides(pools.consoleControl), loadIndustryCatalog(pools.consoleControl),
    ]);
    return { id: id ?? null, name: BASE_NAME, summary, guides, industries };
  });

  app.post('/console/base-company/import', { bodyLimit: REFERENCE_BODY_LIMIT }, async (req, reply) => {
    const pack = referencePackage.safeParse(req.body);
    if (!pack.success) return reply.code(400).send({ error: 'invalid_reference_package' });
    try {
      return await importBaseReference(pools, clock, key, pack.data, req.session!.userId);
    } catch (error) {
      if (error instanceof ImportError) return reply.code(409).send({ error: 'import_conflict', message: error.message });
      throw error;
    }
  });

  app.put('/console/base-company/guide', async (req, reply) => {
    const parsed = industryGuide.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_guide' });
    const guide = parsed.data;
    await pools.consoleControl.query(
      `with saved as (
         insert into base_industry_guides (industry, sub_industry, instructions, business_guide) values ($1, $2, $3, $6)
         on conflict (industry, sub_industry) do update
         set instructions = excluded.instructions,
             business_guide = coalesce(excluded.business_guide, base_industry_guides.business_guide)
         returning industry, sub_industry
       )
       insert into audit_events (actor_user_id, action, detail, created_at)
       select $4, 'base_industry_guide_saved', jsonb_build_object('industry', industry, 'subIndustry', sub_industry), $5 from saved`,
      [guide.industry, guide.subIndustry, guide.instructions, req.session!.userId, clock.now(), guide.businessGuide ?? null],
    );
    return { ok: true };
  });
}
