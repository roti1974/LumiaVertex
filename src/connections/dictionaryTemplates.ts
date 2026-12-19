import type { ConnectionKind } from '../connectors/types.js';
import type { Pool } from '../db/pools.js';
import { readFreightMarkdown } from './industryGuides.js';

export interface DictionaryTemplate {
  industry: string;
  subIndustry: string;
  kind: ConnectionKind;
  name: string;
  dictionary: string;
  instructions: string;
}

const [commonInstructions = '', ...providerSections] = readFreightMarkdown('instructions').split(/\r?\n(?=## )/);
const providers = { salesforce: 'Salesforce', hubspot: 'HubSpot', operations: 'Operations MCP' } as const;

export const builtInDictionaryTemplates: DictionaryTemplate[] = (Object.keys(providers) as ConnectionKind[]).map((kind) => ({
  industry: 'Supply chain and logistics',
  subIndustry: 'Freight forwarding',
  kind,
  name: 'Default',
  dictionary: readFreightMarkdown(kind),
  instructions: [commonInstructions.trim(), providerSections.find((section) =>
    section.split(/\r?\n/, 1)[0] === `## ${providers[kind]}`)].filter(Boolean).join('\n\n'),
}));

export async function loadDictionaryTemplates(db: Pick<Pool, 'query'>): Promise<DictionaryTemplate[]> {
  const { rows } = await db.query<DictionaryTemplate>(
    `select industry, sub_industry as "subIndustry", kind, name, dictionary, instructions
     from dictionary_templates order by industry, sub_industry, kind, (name = 'Default') desc, name`,
  );
  const templates = new Map<string, DictionaryTemplate>();
  for (const template of [...builtInDictionaryTemplates, ...rows]) {
    templates.set(JSON.stringify([template.industry, template.subIndustry, template.kind, template.name]), template);
  }
  return [...templates.values()];
}
