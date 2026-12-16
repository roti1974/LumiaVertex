import { decryptSecret } from './crypto/gcm.js';
import type { Pool } from './db/pools.js';

/**
 * Settings for the agent runner (later phase). Decrypts the platform API key; the only other place that
 * does is src/console/testApiKey.ts, which checks the key server side. Not imported by any route module. `db` must be the app_control pool.
 */
export async function getAiSettingsForCompany(
  db: Pick<Pool, 'query'>,
  companyId: string,
  encKeyB64: string,
): Promise<{ apiKey: string | null; model: string }> {
  const r = await db.query<{ api_key_enc: string | null; model: string }>(
    `select s.api_key_enc, coalesce(c.model, s.default_model) as model
     from ai_settings s left join company_ai_settings c on c.company_id = $1`,
    [companyId],
  );
  const row = r.rows[0]!;
  return { apiKey: row.api_key_enc ? decryptSecret(row.api_key_enc, encKeyB64) : null, model: row.model };
}
