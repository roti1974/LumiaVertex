import type { Pool } from '../db/pools.js';

export async function loadIndustryCatalog(db: Pick<Pool, 'query'>) {
  const { rows } = await db.query<{ industry: string; subIndustry: string }>(
    `select distinct on (lower(industry), lower(sub_industry)) industry, sub_industry as "subIndustry"
     from (
       select industry, sub_industry, 0 as priority from industry_catalog
       union all select industry, sub_industry, 1 from dictionary_templates
       union all select industry, sub_industry, 1 from base_industry_guides
       union all select industry, sub_industry, 1 from default_card_sets where industry <> ''
     ) catalog order by lower(industry), lower(sub_industry), priority, industry, sub_industry`,
  );
  const industries = new Map<string, { industry: string; subIndustries: string[] }>();
  for (const { industry, subIndustry } of rows) {
    const key = industry.toLowerCase();
    if (!industries.has(key)) industries.set(key, { industry, subIndustries: [] });
    industries.get(key)!.subIndustries.push(subIndustry);
  }
  return [...industries.values()];
}
