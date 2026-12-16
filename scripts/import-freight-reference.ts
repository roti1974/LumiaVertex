import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { insertImportedCards, mapExportCard } from '../src/cards/importBoard.js';
import { systemClock } from '../src/clock.js';
import { createCompany } from '../src/companies.js';
import { loadConfig } from '../src/config.js';
import { encryptForCompany } from '../src/crypto/companyKey.js';
import { createPools } from '../src/db/pools.js';
import { withCompany } from '../src/db/withCompany.js';

const folder = process.argv[2];
if (!folder) throw new Error('Usage: tsx scripts/import-freight-reference.ts <reference-folder>');
// This dedicated tenant is the only destination supported by this importer.
const companyName = 'Freight Forwarding Sample';
const extraction = spawnSync(process.env.VERTEX_PYTHON ?? 'python', [
  fileURLToPath(new URL('./read-freight-reference.py', import.meta.url)), folder,
], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
if (extraction.status !== 0) throw new Error('Reference extraction failed. Check the folder and Python openpyxl.', {
  cause: extraction.stderr || extraction.error,
});
const input = JSON.parse(extraction.stdout) as { cards: unknown[]; files: string[]; context: unknown };
const cards = input.cards.map((card, index) => mapExportCard(card, index));
const files = await Promise.all(input.files.map(async (name) => ({ name, contents: await readFile(join(folder, name)) })));
const hash = createHash('sha256');
for (const file of files) hash.update(file.name).update('\0').update(file.contents);
const fingerprint = hash.digest('hex');
const config = loadConfig();
const pools = createPools(config);
try {
  const existing = await pools.control.query<{ id: string }>('select id from companies where name = $1', [companyName]);
  if (existing.rows.length > 1) throw new Error('More than one sample company exists. Resolve the duplicate before importing.');
  const companyId = existing.rows[0]?.id ?? (await createCompany(pools.consoleControl, systemClock, { name: companyName })).companyId;
  const encrypt = (value: string) => encryptForCompany(value, config.connectorEncKey, companyId);
  const inserted = await withCompany(pools.data, companyId, async (client) => {
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [companyId]);
    const prior = await client.query<{ fingerprint: string }>('select fingerprint from sample_reference');
    if (prior.rows[0]?.fingerprint === fingerprint) return false;
    if (prior.rowCount || (await client.query('select 1 from cards limit 1')).rowCount) {
      throw new Error('The sample company already has different content. The importer leaves it intact.');
    }
    await client.query(
      'insert into sample_reference (company_id, industry, sub_industry, fingerprint, context_enc) values ($1, $2, $3, $4, $5)',
      [companyId, 'Supply chain', 'Freight forwarding', fingerprint, encrypt(JSON.stringify(input.context))],
    );
    for (const file of files) {
      await client.query('insert into sample_reference_files values ($1, $2, $3)', [
        companyId, file.name, encrypt(file.contents.toString('base64')),
      ]);
    }
    await insertImportedCards(client, companyId, cards, systemClock.now());
    return true;
  });
  console.log(`${inserted ? 'Imported' : 'Already imported'} ${cards.length} cards and ${files.length} source files for ${companyName}.`);
} finally {
  await Promise.all(Object.values(pools).map((pool) => pool.end()));
}
