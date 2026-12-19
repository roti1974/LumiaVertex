import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { getAiSettingsForCompany } from '../aiSettings.js';
import type { Clock } from '../clock.js';
import { decryptForCompany, encryptForCompany } from '../crypto/companyKey.js';
import type { Config } from '../config.js';
import type { Pool } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import { CARD_COLUMNS, rowToCard } from '../cards/schema.js';
import { draftSkill, freightCompanySkill, relatedText, ResearchLimit, runResearch, sampleMetricsForCard, type Reference, type ResearchResult } from '../cards/research.js';
import { sourcesStillCurrent, type Assessment, type SourceVersion } from '../cards/assessment.js';
import { evidenceWorkbook } from '../cards/researchWorkbook.js';

const id = z.uuid();
const start = z.object({ id, kind: z.enum(['play', 'chat']), question: z.string().trim().max(1500) }).strict()
  .refine((body) => body.kind === 'play' || body.question.length > 0);
type Run = {
  id: string; kind: 'play' | 'chat'; status: string; card_version: number; user_id: string;
  question_enc: string; result_enc: string | null; error: string | null; created_at: Date;
};

function currentResult(value: string): ResearchResult | null {
  const result = JSON.parse(value) as ResearchResult & { sourcePolicy?: number };
  return result.sourcePolicy === 1 ? { text: result.text, evidence: result.evidence } : null;
}

export async function researchRoutes(app: FastifyInstance, opts: {
  data: Pool; control: Pool; config: Config; clock: Clock; runner?: typeof runResearch;
}) {
  const { data, control, config, clock } = opts;
  const active = new Map<string, { controller: AbortController; task: Promise<void> }>();
  const encrypt = (company: string, value: string) => encryptForCompany(value, config.connectorEncKey, company);
  const decrypt = (company: string, value: string) => decryptForCompany(value, config.connectorEncKey, company);
  const prefix = '/cards/:cardId/research';
  const runPath = prefix + '/:runId';
  type Industry = { industry: string; subIndustry: string };
  async function industryGuides(client: PoolClient, ownSource?: Industry) {
    const tags = ownSource ? [ownSource] : (await client.query<Industry>(
      'select distinct industry, sub_industry as "subIndustry" from connection_dictionary_settings order by 1, 2',
    )).rows;
    if (!tags.length) return [];
    return (await control.query<Industry & { instructions: string }>(
      `select g.industry, g.sub_industry as "subIndustry", g.instructions
       from base_industry_guides g
       where exists (
         select 1 from jsonb_to_recordset($1::jsonb) as t(industry text, "subIndustry" text)
         where lower(t.industry) = lower(g.industry) and lower(t."subIndustry") = lower(g.sub_industry)
       ) order by 1, 2 limit 4`, [JSON.stringify(tags)],
    )).rows;
  }
  const companyIndustry = async (company: string): Promise<Industry | undefined> => {
    const { rows } = await control.query<{ industry: string | null; subIndustry: string | null }>(
      'select industry, sub_industry as "subIndustry" from companies where id = $1', [company],
    );
    const row = rows[0];
    return row?.industry && row.subIndustry ? { industry: row.industry, subIndustry: row.subIndustry } : undefined;
  };
  type SavedAssessment = Assessment & { sources: SourceVersion[]; card_version: number; assessed_at: Date;
    industry: string; sub_industry: string; approved_skill: string | null };
  async function readiness(client: PoolClient, company: string, cardId: string, tag?: Industry) {
    const cards = await client.query<{ version: number }>(
      'select version from cards where id = $1', [cardId],
    );
    if (!cards.rowCount) return { ready: false, reason: 'not_found' as const };
    const base = await control.query('select 1 from base_company where company_id = $1', [company]);
    if (base.rowCount && (await client.query('select 1 from sample_reference')).rowCount) {
      return { ready: true, reason: null } as const;
    }
    const systems = (await client.query<{ kind: string; address: string | null; id: string }>(
      `select c.kind, c.address, c.id from connections c
       where c.last_test_ok = true and
         ((c.kind in ('hubspot', 'salesforce') and c.secret_enc is not null)
           or (c.kind = 'operations' and c.address is not null))`,
    )).rows;
    let connected = systems;
    const operations = systems.find((system) => system.kind === 'operations');
    if (operations) {
      const approved = await control.query(
        "select 1 from connection_approvals where company_id = $1 and address = $2 and status = 'approved'",
        [company, operations.address],
      );
      if (!approved.rowCount) connected = systems.filter((system) => system.kind !== 'operations');
    }
    if (!connected.length) return { ready: false, reason: 'system_connection_required' as const };
    const assessment = (await client.query<SavedAssessment>('select * from card_source_assessments where card_id = $1', [cardId])).rows[0];
    if (!assessment || cards.rows[0]!.version !== assessment.card_version || tag?.industry !== assessment.industry
      || tag?.subIndustry !== assessment.sub_industry) return { ready: false, reason: 'assessment_required' as const };
    if (assessment.status === 'not_relevant') return { assessment, ready: false, reason: 'assessment_not_relevant' as const };
    if (!assessment.sources.every((source) => connected.some((row) => row.id === source.id))
      || !await sourcesStillCurrent(client, assessment.sources)) return { ready: false, reason: 'assessment_required' as const };
    if (assessment.status !== 'data_found') return { assessment, ready: false, reason: 'assessment_missing_data' as const };
    if (!assessment.approved_skill || !assessment.evidence.length) return { assessment, ready: false, reason: 'assessment_review_required' as const };
    return { assessment, ready: true, reason: null } as const;
  }
  const expired = async (company: string, cardId: string) => withCompany(data, company, (c) => c.query(
    `update card_research_runs set status = 'failed', error = 'interrupted', finished_at = now()
     where card_id = $1 and status = 'running' and created_at < now() - interval '3 minutes'`, [cardId],
  ));
  app.addHook('onClose', async () => {
    for (const { controller } of active.values()) controller.abort();
    await Promise.allSettled([...active.values()].map(({ task }) => task));
  });

  app.get<{ Params: { cardId: string } }>(prefix, async (req, reply) => {
    const company = req.session?.companyId;
    if (!company) return reply.code(401).send({ error: 'unauthenticated' });
    const { cardId } = req.params;
    if (!id.safeParse(cardId).success) return reply.code(404).send({ error: 'not_found' });
    const companyTag = await companyIndustry(company);
    await expired(company, cardId);
    const found = await withCompany(data, company, async (c) => {
      if (!(await c.query('select 1 from cards where id = $1', [cardId])).rowCount) return null;
      const source = (await c.query('select industry, sub_industry as "subIndustry", skill_enc, skill_version from sample_reference')).rows[0];
      const sources = source && req.session?.role === 'company_admin' ? (await c.query<{ name: string }>(
        'select name from sample_reference_files order by name',
      )).rows.map(({ name }) => name) : [];
      const { rows } = await c.query<Run>(
        'select * from card_research_runs where card_id = $1 order by created_at desc, id desc limit 30', [cardId],
      );
      return { source, sources, rows, guide: source ? null : (await industryGuides(c, companyTag))[0],
        readiness: await readiness(c, company, cardId, companyTag) };
    });
    if (!found) return reply.code(404).send({ error: 'not_found' });
    return {
      reference: found.source ? {
        industry: found.source.industry, subIndustry: found.source.subIndustry, sample: true,
        files: found.sources,
        companySkill: req.session?.role === 'company_admin' ? {
          version: found.source.skill_version,
          text: found.source.skill_enc ? decrypt(company, found.source.skill_enc) : freightCompanySkill,
        } : null,
      } : found.guide ? {
        industry: found.guide.industry, subIndustry: found.guide.subIndustry, sample: false, files: [], companySkill: null,
      } : null,
      readiness: { ready: found.readiness.ready, reason: found.readiness.reason },
      assessment: found.readiness.assessment ? {
        status: found.readiness.assessment.status, reason: found.readiness.assessment.reason,
        assessedAt: found.readiness.assessment.assessed_at, evidence: found.readiness.assessment.evidence,
        skill: found.readiness.assessment.approved_skill,
        draft: req.session?.role === 'company_admin' ? found.readiness.assessment.skill_draft : null,
        canReview: req.session?.role === 'company_admin',
      } : null,
      runs: found.rows.map((row) => ({
        id: row.id, kind: row.kind, status: row.status, cardVersion: row.card_version,
        canCancel: row.user_id === req.session?.userId, at: row.created_at,
        question: decrypt(company, row.question_enc), error: row.error,
        result: row.result_enc ? currentResult(decrypt(company, row.result_enc)) : null,
      })),
    };
  });

  app.put<{ Params: { cardId: string } }>(prefix + '/assessment', async (req, reply) => {
    const session = req.session;
    if (!session?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    if (session.role !== 'company_admin') return reply.code(403).send({ error: 'forbidden' });
    const { cardId } = req.params;
    const body = z.object({ action: z.enum(['approve', 'not_relevant', 'reopen']), text: z.string().trim().min(1).max(4000),
      assessedAt: z.iso.datetime() }).strict().safeParse(req.body);
    if (!body.success || !id.safeParse(cardId).success) return reply.code(400).send({ error: 'invalid_request' });
    const company = session.companyId;
    const tag = await companyIndustry(company);
    const { action, text, assessedAt } = body.data;
    const updated = await withCompany(data, company, async (c) => {
      await c.query('select id from cards where id = $1 for update', [cardId]);
      const gate = await readiness(c, company, cardId, tag);
      const a = gate.assessment;
      if (!a || a.assessed_at.toISOString() !== assessedAt || (action === 'approve' && a.status !== 'data_found')) return false;
      if (action === 'reopen') {
        return Boolean((await c.query("delete from card_source_assessments where card_id = $1 and status = 'not_relevant'", [cardId])).rowCount);
      }
      const result = await c.query(`update card_source_assessments set
        status = case when $2 = 'not_relevant' then 'not_relevant' else status end,
        reason = case when $2 = 'not_relevant' then $3 else reason end,
        approved_skill = case when $2 = 'approve' then $3 else null end, reviewed_by = $4
        where card_id = $1`, [cardId, action, text, session.userId]);
      return Boolean(result.rowCount);
    });
    if (!updated) return reply.code(409).send({ error: 'assessment_changed' });
    return { ok: true };
  });

  app.put<{ Params: { cardId: string } }>(prefix + '/company-skill', async (req, reply) => {
    const session = req.session;
    if (!session?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    if (session.role !== 'company_admin') return reply.code(403).send({ error: 'forbidden' });
    const { cardId } = req.params;
    const parsed = z.object({ text: z.string().trim().min(1).max(4000), version: z.number().int().positive() }).strict().safeParse(req.body);
    if (!parsed.success || !id.safeParse(cardId).success) return reply.code(400).send({ error: 'invalid_request' });
    const company = session.companyId;
    const { text, version } = parsed.data;
    const { rows } = await withCompany(data, company, (c) => c.query<{ skill_version: number }>(
      `update sample_reference set skill_enc = $1, skill_version = skill_version + 1
       where skill_version = $2 and exists (select 1 from cards where id = $3) returning skill_version`,
      [encrypt(company, text), version, cardId],
    ));
    if (!rows[0]) return reply.code(409).send({ error: 'skill_changed' });
    await control.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
       values ($1, $2, 'company_skill_changed', $3, $4)`,
      [company, session.userId, JSON.stringify({ version: rows[0].skill_version, actingSuperAdminId: session.actingSuperAdminId }), clock.now()],
    );
    return { companySkill: { text, version: rows[0].skill_version } };
  });

  app.post<{ Params: { cardId: string } }>(prefix + '/skill-draft', async (req, reply) => {
    const session = req.session;
    if (!session?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    const company = session.companyId;
    const { cardId } = req.params;
    const body = z.object({ scope: z.enum(['card', 'company']), current: z.string().max(4000) }).strict().safeParse(req.body);
    if (!body.success || !id.safeParse(cardId).success) return reply.code(400).send({ error: 'invalid_request' });
    if (body.data.scope === 'company' && session.role !== 'company_admin') return reply.code(403).send({ error: 'forbidden' });
    const found = await withCompany(data, company, async (c) => {
      const card = (await c.query('select title, lane, stage, what, kpis from cards where id = $1', [cardId])).rows[0];
      const reference = (await c.query('select industry, sub_industry from sample_reference')).rows[0];
      return card && reference ? { card, reference } : null;
    });
    if (!found) return reply.code(404).send({ error: 'not_found' });
    const settings = await getAiSettingsForCompany(control, company, config.settingsEncKey);
    if (!settings.apiKey) return reply.code(409).send({ error: 'ai_not_configured' });
    try {
      return { draft: await draftSkill({
        apiKey: settings.apiKey, model: settings.model,
        billing: { control, companyId: company, day: clock.now().toISOString().slice(0, 10) },
      }, {
        ...body.data, context: body.data.scope === 'company' ? found.reference : found,
      }) };
    } catch (error) {
      return reply.code(error instanceof ResearchLimit ? 409 : 502).send({
        error: error instanceof ResearchLimit ? 'usage_limit' : 'draft_failed',
      });
    }
  });

  app.get<{ Params: { cardId: string; name: string } }>(prefix + '/source/:name', async (req, reply) => {
    const session = req.session;
    if (!session?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    if (session.role !== 'company_admin') return reply.code(403).send({ error: 'forbidden' });
    const { cardId, name } = req.params;
    if (!id.safeParse(cardId).success || name.length > 255) return reply.code(404).send({ error: 'not_found' });
    const { rows } = await withCompany(data, session.companyId, (c) => c.query<{ contents_enc: string }>(
      'select contents_enc from sample_reference_files where name = $1 and exists (select 1 from cards where id = $2)',
      [name, cardId],
    ));
    if (!rows[0]) return reply.code(404).send({ error: 'not_found' });
    const fileName = encodeURIComponent(name).replace(/['()!*]/g, (char) => '%' + char.charCodeAt(0).toString(16));
    return reply.header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .header('X-Content-Type-Options', 'nosniff').type('application/octet-stream')
      .send(Buffer.from(decrypt(session.companyId, rows[0].contents_enc), 'base64'));
  });

  app.post<{ Params: { cardId: string } }>(prefix, async (req, reply) => {
    const session = req.session;
    const company = session?.companyId;
    if (!company || !session) return reply.code(401).send({ error: 'unauthenticated' });
    const { cardId } = req.params;
    const parsed = start.safeParse(req.body);
    if (!id.safeParse(cardId).success || !parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    const body = parsed.data;
    const companyTag = await companyIndustry(company);
    const settings = await getAiSettingsForCompany(control, company, config.settingsEncKey);
    if (!settings.apiKey) return reply.code(409).send({ error: 'ai_not_configured' });
    await expired(company, cardId);
    const claimed = await withCompany(data, company, async (c) => {
      const row = (await c.query(`select ${CARD_COLUMNS} from cards where id = $1 for update`, [cardId])).rows[0];
      if (!row) return { error: 'not_found' } as const;
      const previous = (await c.query<Run>('select * from card_research_runs where id = $1 and card_id = $2', [body.id, cardId])).rows[0];
      if (previous) return { existing: previous.user_id === session.userId ? previous.status : null } as const;
      const gate = await readiness(c, company, cardId, companyTag);
      if (!gate.ready) return { error: gate.reason } as const;
      const reference = !gate.assessment ? (await c.query<Industry & { context_enc: string; skill_enc: string | null }>(
        'select industry, sub_industry as "subIndustry", context_enc, skill_enc from sample_reference',
      )).rows[0] : undefined;
      const guides = await industryGuides(c, reference ?? companyTag);
      const card = rowToCard(row);
      const related = (await c.query<{ title: string; what: string; examples: string }>(
        `select title, left(what, 450) as what, left(examples, 350) as examples
         from cards where id <> $1
         order by (lane = $2) desc, (stage = $3 and stage <> '') desc, position, id limit 8`,
        [cardId, card.lane, card.stage],
      )).rows;
      const history = (await c.query<Run>(
        `select question_enc, result_enc from card_research_runs
         where card_id = $1 and kind = 'chat' and status = 'completed' order by created_at desc limit 5`, [cardId],
      )).rows.reverse();
      const inserted = await c.query(
        `insert into card_research_runs (id, company_id, card_id, card_version, user_id, kind, status, question_enc)
         values ($1, $2, $3, $4, $5, $6, 'running', $7) on conflict do nothing`,
        [body.id, company, cardId, card.version, session.userId, body.kind, encrypt(company, body.question)],
      );
      if (!inserted.rowCount) return { error: 'run_in_progress' } as const;
      return { card, reference, guides, related, history, assessment: gate.assessment };
    });
    if ('error' in claimed) return reply.code(claimed.error === 'not_found' ? 404 : 409).send({ error: claimed.error });
    if ('existing' in claimed) {
      if (claimed.existing === null) return reply.code(409).send({ error: 'run_in_progress' });
      return reply.code(202).send({ id: body.id, status: claimed.existing });
    }
    const apiKey = settings.apiKey;
    const controller = new AbortController();
    const activeId = company + ':' + body.id;
    const finish = (status: string, result: ResearchResult | null, error: string | null) => withCompany(data, company, (c) => c.query(
      `update card_research_runs set status = $2, result_enc = $3, error = $4, finished_at = now()
       where id = $1 and status = 'running'`,
      [body.id, status, result ? encrypt(company, JSON.stringify({ ...result, sourcePolicy: 1 })) : null, error],
    ));
    const task = (async () => {
      try {
        const reference: Reference = claimed.reference
          ? JSON.parse(decrypt(company, claimed.reference.context_enc)) as Reference
          : { board: {}, documents: [], metrics: [] };
        const card = Object.fromEntries(Object.entries(claimed.card).map(([key, value]) => [
          key, typeof value === 'string' ? value.slice(0, 1600) : value,
        ]));
        const result = await (opts.runner ?? runResearch)({
          apiKey, model: settings.model, control, companyId: company,
          day: clock.now().toISOString().slice(0, 10), signal: controller.signal,
        }, {
          kind: body.kind, metrics: claimed.assessment?.evidence ?? sampleMetricsForCard(claimed.card.title, reference.metrics),
          coachSkill: (await control.query<{ instructions: string }>(
            "select instructions from platform_skills where key = 'card_coach'",
          )).rows[0]!.instructions,
          context: {
            card, question: body.question, relatedCards: claimed.related,
            companySkill: claimed.reference?.skill_enc ? decrypt(company, claimed.reference.skill_enc)
              : claimed.reference ? freightCompanySkill : '',
            industryGuides: claimed.guides,
            cardSkill: claimed.assessment?.approved_skill || claimed.card.investigationGuide || [
              `Investigate "${claimed.card.title}" in the ${claimed.card.stage || claimed.card.lane} workflow.`,
              'Use the card description and examples to understand the issue. Check its KPI, existing evidence, and proof fields before proposing what to investigate next.',
            ].join('\n'),
            roadmap: JSON.stringify(reference.board).slice(0, 4500),
            guidance: relatedText(`${claimed.card.title} ${claimed.card.lane} ${body.question}`, reference.documents),
            sourceWorkbooks: reference.workbooks,
            history: body.kind === 'chat' ? claimed.history.flatMap((turn) => {
              const previous = currentResult(decrypt(company, turn.result_enc!));
              return previous ? [{
              question: decrypt(company, turn.question_enc),
              answer: previous.text,
              }] : [];
            }) : [],
          },
        });
        await finish('completed', result, null);
      } catch (error) {
        await finish('failed', null, error instanceof ResearchLimit ? 'usage_limit' : 'research_failed');
      }
    })().catch(() => {
      req.log.error({ runId: body.id }, 'Failed to update card research run');
    }).finally(() => { active.delete(activeId); });
    active.set(activeId, { controller, task });
    return reply.code(202).send({ id: body.id, status: 'running' });
  });

  app.delete<{ Params: { cardId: string; runId: string } }>(runPath, async (req, reply) => {
    const session = req.session;
    if (!session?.companyId) return reply.code(401).send({ error: 'unauthenticated' });
    const { cardId, runId } = req.params;
    if (![cardId, runId].every((value) => id.safeParse(value).success)) return reply.code(404).send({ error: 'not_found' });
    const result = await withCompany(data, session.companyId, (c) => c.query(
      `update card_research_runs set status = 'cancelled', finished_at = now()
       where id = $1 and card_id = $2 and user_id = $3 and status = 'running'`, [runId, cardId, session.userId],
    ));
    if (!result.rowCount) return reply.code(404).send({ error: 'not_found' });
    active.get(session.companyId + ':' + runId)?.controller.abort();
    return reply.code(204).send();
  });

  app.get<{ Params: { cardId: string; runId: string } }>(runPath + '/evidence.xlsx', async (req, reply) => {
    const company = req.session?.companyId;
    if (!company) return reply.code(401).send({ error: 'unauthenticated' });
    const { cardId, runId } = req.params;
    if (![cardId, runId].every((value) => id.safeParse(value).success)) return reply.code(404).send({ error: 'not_found' });
    const { rows } = await withCompany(data, company, (c) => c.query<{ result_enc: string }>(
      `select result_enc from card_research_runs where id = $1 and card_id = $2 and status = 'completed'`, [runId, cardId],
    ));
    const result = rows[0] && currentResult(decrypt(company, rows[0].result_enc));
    if (!result?.evidence.length) return reply.code(404).send({ error: 'not_found' });
    return reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="card-evidence.xlsx"')
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(evidenceWorkbook(result.evidence));
  });
}
