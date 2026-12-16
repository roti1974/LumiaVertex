export type ConnectionKind = 'hubspot' | 'salesforce' | 'operations';
export const KINDS: readonly ConnectionKind[] = ['hubspot', 'salesforce', 'operations'];

export interface ToolInfo {
  name: string;
  description: string;
  /** Looks like it changes data: shown, never allowed. */
  writeLike: boolean;
}

export interface ProfileField {
  name: string;
  label: string;
  type: string;
  /** Share of sampled records with a value (0..1); null when not sampled. */
  fill: number | null;
  /** Allowed values of a pick list or stage field (at most 50). */
  values?: string[];
  /** Long free text (notes, descriptions, email bodies): cannot be masked reliably. */
  freeText: boolean;
}

export interface ProfileObject {
  name: string;
  label: string;
  /** Total records, when the system reports it. */
  count: number | null;
  /** How many recent records the fill rates are based on. */
  sampled: number;
  fields: ProfileField[];
  pipelines?: Array<{ name: string; stages: string[] }>;
}

/** Aggregates only: never a record, never a field value other than pick-list options. */
export interface SystemProfile {
  objects: ProfileObject[];
  tools?: ToolInfo[];
}

export interface TestResult {
  accountLabel: string;
}

/** Fill rate of each field over sample records, then the records are dropped. */
export function fillRates(records: Array<Record<string, unknown>>, fields: string[]): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const f of fields) {
    if (!records.length) {
      out.set(f, null);
      continue;
    }
    const filled = records.filter((r) => {
      const v = r[f];
      return v !== null && v !== undefined && v !== '';
    }).length;
    out.set(f, Math.round((filled / records.length) * 1000) / 1000);
  }
  return out;
}
