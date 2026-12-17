import type { Pool } from '../db/pools.js';

export const GENERAL_DEFAULT_SET = '00000000-0000-4000-8000-000000000001';

export async function listDefaultSets(db: Pool) {
  return (await db.query<{ id: string; industry: string; subIndustry: string }>(
    'select id, industry, sub_industry as "subIndustry" from default_card_sets order by industry, sub_industry',
  )).rows;
}
