import type { PoolClient } from 'pg';
import type { ConnectionKind, SystemProfile } from '../connectors/types.js';
import type { SourceMetric } from './research.js';

export type SourceVersion = { kind: ConnectionKind; id: string; updatedAt: string };
type Source = SourceVersion & { profile: SystemProfile };
type Card = { title: string; investigation_guide: string };
export type Assessment = {
  status: 'data_found' | 'no_matching_data' | 'needs_mapping' | 'not_relevant';
  reason: string;
  evidence: SourceMetric[];
  skill_draft: string;
};

// Only explicit requirements can establish a match. Unmapped cards remain visible for review.
const requirements = new Map([
  ['quote turnaround', [/\b(?:quote|price)\b.*\b(?:request|received|created)\b/i, /\b(?:quote|price)\b.*\b(?:sent|issued|submitted)\b/i]],
  ['proactive shipment status updates', [/\bshipment\b.*\b(?:status|milestone)\b/i]],
  ['invoice matching', [/\binvoice\b.*\b(?:number|reference)\b/i, /\b(?:booking|shipment|purchase order)\b.*\b(?:number|reference)\b/i]],
  ['predict and prevent extra charges', [/\b(?:demurrage|detention|storage|extra charge)\b.*\b(?:amount|fee|cost)\b/i]],
]);

export function assessCard(card: Card, sources: Source[], at: Date): Assessment {
  const needed = requirements.get(card.title.trim().toLowerCase());
  if (!needed) return { status: 'needs_mapping', reason: 'No reviewed field requirements are available for this card.', evidence: [], skill_draft: '' };
  for (const source of sources) {
    for (const object of source.profile.objects) {
      const matched = needed.map((rule) => object.fields.find((field) => (field.fill ?? 0) > 0
        && rule.test(`${field.label} ${field.name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')}`)));
      if (matched.some((field) => !field) || new Set(matched.map((field) => field?.name)).size !== needed.length) continue;
      const evidence = matched.map((field): SourceMetric => {
        const eligible = Math.round(field!.fill! * object.sampled);
        return { label: `Sample rows with ${field!.label || field!.name}`, value: eligible, eligible, total: object.sampled,
          unit: 'rows', file: source.kind, sheet: object.name, field: field!.name, sourceKind: 'connected_sample',
          calculation: 'Count of sampled rows with a nonempty value', fromDate: null, throughDate: at.toISOString().slice(0, 10) };
      });
      const details = `${source.kind} · ${object.name} · ${evidence.map(({ field }) => field).join(', ')}`;
      return { status: 'data_found', reason: 'Matching populated fields were found in a bounded sample. Confirm the business meaning before using the mapping.', evidence,
        skill_draft: [card.investigation_guide, `Candidate company mapping: ${details}.`, 'Confirm the event definitions and record grain. Report sample coverage and missing fields. Measure an outcome only after verifying the required records and dates.'].filter(Boolean).join('\n\n').slice(0, 4000) };
    }
  }
  const sampled = sources.some((source) => source.profile.objects.some((object) => object.sampled > 0));
  return { status: sampled ? 'no_matching_data' : 'needs_mapping', evidence: [], skill_draft: '', reason: sampled
    ? 'The permitted samples did not contain all matching populated fields on the same object. Review custom fields or check another source.'
    : 'No readable records were sampled. Check the connection, read permissions and field settings.' };
}

export async function currentSources(client: PoolClient): Promise<SourceVersion[]> {
  return (await client.query<SourceVersion>(`select kind, id, updated_at::text as "updatedAt" from connections
    where last_test_ok = true order by kind`)).rows;
}

export async function sourcesStillCurrent(client: PoolClient, saved: SourceVersion[]) {
  // Each connection change, including mask edits, advances its updated_at or invalidates assessments explicitly.
  const current = await currentSources(client);
  return saved.length > 0 && saved.every((source) => current.some((row) => row.id === source.id && row.updatedAt === source.updatedAt));
}
