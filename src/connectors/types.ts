export type ConnectionKind = 'hubspot' | 'salesforce' | 'operations';
export const KINDS: readonly ConnectionKind[] = ['hubspot', 'salesforce', 'operations'];

export interface ToolInfo {
  name: string;
  description: string;
  /** A tool that may change data and requires explicit support and permission. */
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
  references?: string[];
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
  relationships?: Array<{ fromObject: string; toObject: string; typeId: number; label: string | null }>;
}

export interface TestResult {
  accountLabel: string;
}

export interface ProfileSample {
  size: number;
  includeRelationships?: boolean;
  includeObject?(object: string): boolean;
  canRead(object: string, field: Pick<ProfileField, 'name' | 'type' | 'freeText'>): boolean;
  capture(object: string, fields: string[], records: Array<Record<string, unknown>>): void;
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
