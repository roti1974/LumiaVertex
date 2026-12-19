import { readFileSync } from 'node:fs';
import type { Pool } from '../db/pools.js';

export type IndustryTag = { industry: string; subIndustry: string };
type IndustryGuide = IndustryTag & { businessGuide: string; instructions: string };
type SavedGuide = Omit<IndustryGuide, 'businessGuide'> & { businessGuide: string | null };

export function readFreightMarkdown(file: string): string {
  return readFileSync(new URL(`../../docs/dictionaries/freight-forwarding/${file}.md`, import.meta.url), 'utf8').trim();
}

const instructions = readFreightMarkdown('instructions');
const businessGuide = readFreightMarkdown('business-guide');
const defaults: IndustryGuide[] = ['Supply chain', 'Supply chain and logistics'].map((industry) => ({
  industry, subIndustry: 'Freight forwarding', businessGuide, instructions,
}));

const tagKey = ({ industry, subIndustry }: IndustryTag) => JSON.stringify([industry.toLowerCase(), subIndustry.toLowerCase()]);

export async function loadIndustryGuides(db: Pick<Pool, 'query'>, tags?: IndustryTag[]): Promise<IndustryGuide[]> {
  if (tags?.length === 0) return [];
  const wanted = tags && new Set(tags.map(tagKey));
  const { rows } = await db.query<SavedGuide>(
    `select industry, sub_industry as "subIndustry", business_guide as "businessGuide", instructions
     from base_industry_guides g
     where $1::jsonb is null or exists (
       select 1 from jsonb_to_recordset($1::jsonb) as t(industry text, "subIndustry" text)
       where lower(t.industry) = lower(g.industry) and lower(t."subIndustry") = lower(g.sub_industry)
     ) order by industry, sub_industry`, [tags ? JSON.stringify(tags) : null],
  );
  const guides = new Map(defaults.filter((entry) => !wanted || wanted.has(tagKey(entry))).map((entry) => [tagKey(entry), entry]));
  for (const row of rows) {
    const key = tagKey(row);
    guides.set(key, { ...row, businessGuide: row.businessGuide ?? guides.get(key)?.businessGuide ?? '' });
  }
  return [...guides.values()];
}
