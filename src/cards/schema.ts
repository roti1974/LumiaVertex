import { z } from 'zod';

export const CARD_STATUSES = ['idea', 'assessing', 'planned', 'in_progress', 'live', 'parked'] as const;
export const CARD_PRIORITIES = ['high', 'medium', 'low'] as const;

/** Every editable card field (API, camelCase) and its database column. */
export const FIELD_COLUMNS = {
  title: 'title',
  what: 'what',
  examples: 'examples',
  evidence: 'evidence',
  sourceProof: 'source_proof',
  kpis: 'kpis',
  impactInputs: 'impact_inputs',
  impactResult: 'impact_result',
  notes: 'notes',
  investigationGuide: 'investigation_guide',
  status: 'status',
  priority: 'priority',
  lane: 'lane',
  stage: 'stage',
  position: 'position',
} as const;

export type FieldName = keyof typeof FIELD_COLUMNS;
export const FIELD_NAMES = Object.keys(FIELD_COLUMNS) as FieldName[];
export const TEXT_FIELD_NAMES = [
  'what',
  'examples',
  'evidence',
  'sourceProof',
  'kpis',
  'impactInputs',
  'impactResult',
  'notes',
  'investigationGuide',
] as const satisfies readonly FieldName[];

const longText = z.string().max(10_000);

const fieldShape = {
  title: z.string().trim().min(1).max(200),
  what: longText,
  examples: longText,
  evidence: longText,
  sourceProof: longText,
  kpis: longText,
  impactInputs: longText,
  impactResult: longText,
  notes: longText,
  investigationGuide: z.string().max(4000),
  status: z.enum(CARD_STATUSES),
  priority: z.enum(CARD_PRIORITIES),
  lane: z.string().trim().min(1).max(80),
  stage: z.string().trim().max(80),
  position: z.number().int().min(-1_000_000).max(1_000_000),
};

export type CardFields = {
  title: string;
  what: string;
  examples: string;
  evidence: string;
  sourceProof: string;
  kpis: string;
  impactInputs: string;
  impactResult: string;
  notes: string;
  investigationGuide: string;
  status: (typeof CARD_STATUSES)[number];
  priority: (typeof CARD_PRIORITIES)[number];
  lane: string;
  stage: string;
  position: number;
};

/** Create body: title and lane required, everything else defaulted. Unknown keys are rejected. */
export const cardInput = z
  .object({
    title: fieldShape.title,
    lane: fieldShape.lane,
    what: fieldShape.what.default(''),
    examples: fieldShape.examples.default(''),
    evidence: fieldShape.evidence.default(''),
    sourceProof: fieldShape.sourceProof.default(''),
    kpis: fieldShape.kpis.default(''),
    impactInputs: fieldShape.impactInputs.default(''),
    impactResult: fieldShape.impactResult.default(''),
    notes: fieldShape.notes.default(''),
    investigationGuide: fieldShape.investigationGuide.default(''),
    status: fieldShape.status.default('idea'),
    priority: fieldShape.priority.default('medium'),
    stage: fieldShape.stage.default(''),
    position: fieldShape.position.default(0),
  })
  .strict();

/** Patch body: any subset of fields plus the version the client last saw. */
export const cardPatch = z
  .object({ ...fieldShape, version: z.number().int().min(1) })
  .partial()
  .required({ version: true })
  .strict();

export type Card = CardFields & {
  id: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string | null;
};

export const CARD_COLUMNS = `id, ${Object.values(FIELD_COLUMNS).join(', ')}, version, created_at, updated_at, updated_by`;

export function rowToCard(row: Record<string, unknown>): Card {
  const out: Record<string, unknown> = {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by ?? null,
  };
  for (const f of FIELD_NAMES) out[f] = row[FIELD_COLUMNS[f]];
  return out as Card;
}
