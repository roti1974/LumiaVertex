import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { importBaseReference, referencePackage, REFERENCE_BODY_LIMIT } from '../src/cards/baseCompany.js';
import { systemClock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { createPools } from '../src/db/pools.js';

const { positionals, values } = parseArgs({
  allowPositionals: true, options: { package: { type: 'string' } },
});
const [folder] = positionals;
if (!folder || positionals.length !== 1) {
  throw new Error('Usage: npm run import-freight-reference -- <reference-folder> [--package <private-output.json>]');
}
const extraction = spawnSync(process.env.VERTEX_PYTHON ?? 'python', [
  fileURLToPath(new URL('./read-freight-reference.py', import.meta.url)), folder,
], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
if (extraction.status !== 0) throw new Error('Reference extraction failed. Check the folder and Python openpyxl.', {
  cause: extraction.stderr || extraction.error,
});
const input = JSON.parse(extraction.stdout) as { cards: unknown[]; files: string[]; context: unknown };
const files = await Promise.all(input.files.map(async (name) => ({
  name, contents: (await readFile(join(folder, name))).toString('base64'),
})));
const reference = referencePackage.parse({ ...input, format: 'vertex-freight-reference-v1', files });
if (values.package) {
  const payload = JSON.stringify(reference);
  if (Buffer.byteLength(payload) > REFERENCE_BODY_LIMIT) throw new Error('The reference package exceeds the upload limit.');
  await writeFile(values.package, payload, { flag: 'wx', mode: 0o600 });
  console.log(`Prepared ${reference.cards.length} cards and ${reference.files.length} files for Base Company.`);
} else {
  const config = loadConfig();
  const pools = createPools(config);
  try {
    const result = await importBaseReference(pools, systemClock, config.connectorEncKey, reference, null);
    console.log(`${result.imported ? 'Imported' : 'Already present:'} ${result.cards} cards and ${result.files} source files in ${result.name}.`);
  } finally {
    await Promise.all(Object.values(pools).map((pool) => pool.end()));
  }
}
