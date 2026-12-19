import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import { createCompany } from '../companies.js';
import { encryptForCompany } from '../crypto/companyKey.js';
import type { Pools } from '../db/pools.js';
import { withCompany } from '../db/withCompany.js';
import { BASE_NAME } from './constants.js';
import { ImportError, insertImportedCards, mapExportCard } from './importBoard.js';

export { BASE_NAME } from './constants.js';
export const FREIGHT_INDUSTRY = 'Supply chain';
export const FREIGHT_SUB_INDUSTRY = 'Freight forwarding';
export const REFERENCE_BODY_LIMIT = 12 * 1024 * 1024;
export const industryGuide = z.object({
  industry: z.string().trim().min(1).max(100),
  subIndustry: z.string().trim().min(1).max(100),
  instructions: z.string().trim().min(1).max(6000),
  businessGuide: z.string().trim().max(40_000).optional(),
}).strict();

const original = z.object({
  name: z.string().min(1).max(200).regex(/^[^/\\\p{Cc}]+\.(html|xlsx|docx|md)$/iu),
  contents: z.base64().min(1).max(8_000_000),
}).strict();
const metric = z.object({
  label: z.string().max(200), value: z.number(), unit: z.string().max(40),
  eligible: z.number().int().nonnegative(), total: z.number().int().positive(),
  file: z.string().max(200), sheet: z.string().max(80), field: z.string().max(200),
  calculation: z.string().max(500), fromDate: z.iso.date().nullable(), throughDate: z.iso.date().nullable(),
}).strict();
export const referencePackage = z.object({
  format: z.literal('vertex-freight-reference-v1'),
  cards: z.array(z.unknown()).min(1).max(500),
  files: z.array(original).min(1).max(40),
  context: z.object({
    board: z.record(z.string(), z.unknown()),
    documents: z.array(z.object({ name: z.string().max(200), text: z.string().max(18000) })).max(40),
    metrics: z.array(metric).max(30),
    workbooks: z.array(z.object({ file: z.string().max(200), sheets: z.array(z.string().max(80)).max(100) })).max(40).default([]),
  }).strict(),
}).strict().superRefine((pack, ctx) => {
  const names = new Set(pack.files.map((file) => file.name));
  if (names.size !== pack.files.length || pack.context.metrics.some((m) => m.eligible > m.total || !names.has(m.file))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid source references' });
  }
});

const freightGuide = [
  'Map the process from inquiry to quote, booking, handoff, shipment tracking, delivery, and follow-up. Identify who owns each handoff and which CRM or operations record proves the transition.',
  'For quote turnaround, keep request received, cost table completed, price sent, first contact attempt, and customer response separate. Compare the same record grain and reporting window. Record missing timestamps and the eligible denominator.',
  'For sales follow-up, examine speed-to-lead, repeat attempts, channel coverage, aging, and drop-off. For quote quality, examine pricing coverage, cost-table completeness, margin, and the difference between issuance and booking.',
  'For each candidate card, explain the bottleneck, its owner, evidence to request, one automation to test, the outcome to measure, and how to validate it.',
].join('\n\n');

export async function importBaseReference(
  pools: Pick<Pools, 'control' | 'consoleControl' | 'data'>,
  clock: Clock,
  key: string,
  pack: z.infer<typeof referencePackage>,
  actorId: string | null,
) {
  const cards = pack.cards.map((card, index) => mapExportCard(card, index));
  const hash = createHash('sha256');
  for (const file of pack.files) hash.update(file.name).update('\0').update(Buffer.from(file.contents, 'base64'));
  const fingerprint = hash.digest('hex');

  const admin = await pools.consoleControl.connect();
  try {
    await admin.query('begin');
    const lock = await admin.query<{ acquired: boolean }>(
      "select pg_try_advisory_xact_lock(hashtextextended('vertex-base-company', 0)) as acquired",
    );
    if (!lock.rows[0]?.acquired) throw new ImportError('Another Base Company import is running. Try again shortly.');
    const selected = await admin.query<{ company_id: string }>('select company_id from base_company');
    let companyId = selected.rows[0]?.company_id;
    if (!companyId) {
      const named = await admin.query<{ id: string; name: string }>(
        'select id, name from companies where lower(name) = lower($1) or name = $2',
        [BASE_NAME, 'Freight Forwarding Sample'],
      );
      const base = named.rows.filter((row) => row.name.toLowerCase() === BASE_NAME.toLowerCase());
      if (base.length > 1) throw new ImportError('Multiple Base Company tenants already exist.');
      companyId = base[0]?.id;
      if (!companyId) {
        for (const candidate of named.rows) {
          const legacy = await withCompany(pools.data, candidate.id, (c) => c.query(
            'select 1 from sample_reference where fingerprint = $1', [fingerprint],
          ));
          if (!legacy.rowCount) continue;
          if (companyId) throw new ImportError('Multiple legacy reference tenants contain this package.');
          companyId = candidate.id;
        }
      }
      companyId ??= (await createCompany(pools.consoleControl, clock, { name: BASE_NAME })).companyId;
    }
    const id = companyId;
    const encrypt = (value: string) => encryptForCompany(value, key, id);
    const imported = await withCompany(pools.data, id, async (client) => {
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
      const prior = await client.query<{ fingerprint: string }>('select fingerprint from sample_reference');
      if (prior.rows[0]?.fingerprint === fingerprint) {
        await client.query('update sample_reference set context_enc = $1', [encrypt(JSON.stringify(pack.context))]);
        return false;
      }
      if (prior.rowCount || (await client.query('select 1 from cards limit 1')).rowCount) {
        throw new ImportError('Base Company already contains different data.');
      }
      await client.query(
        'insert into sample_reference (company_id, industry, sub_industry, fingerprint, context_enc) values ($1, $2, $3, $4, $5)',
        [id, FREIGHT_INDUSTRY, FREIGHT_SUB_INDUSTRY, fingerprint, encrypt(JSON.stringify(pack.context))],
      );
      for (const file of pack.files) {
        await client.query('insert into sample_reference_files values ($1, $2, $3)', [id, file.name, encrypt(file.contents)]);
      }
      await insertImportedCards(client, id, cards, clock.now());
      return true;
    });
    const renamed = await pools.control.query('update companies set name = $1 where id = $2 and name <> $1', [BASE_NAME, id]);
    await admin.query('insert into base_company (company_id) values ($1) on conflict do nothing', [id]);
    await admin.query(
      'insert into base_industry_guides (industry, sub_industry, instructions) values ($1, $2, $3) on conflict do nothing',
      [FREIGHT_INDUSTRY, FREIGHT_SUB_INDUSTRY, freightGuide],
    );
    if (imported || renamed.rowCount || !selected.rowCount) {
      await admin.query(
        `insert into audit_events (company_id, actor_user_id, action, detail, created_at)
         values ($1, $2, 'base_reference_imported', $3, $4)`,
        [id, actorId, JSON.stringify({ cards: cards.length, files: pack.files.length }), clock.now()],
      );
    }
    await admin.query('commit');
    return { id, name: BASE_NAME, imported, cards: cards.length, files: pack.files.length };
  } catch (error) {
    await admin.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    admin.release();
  }
}
