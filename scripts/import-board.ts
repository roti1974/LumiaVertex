/**
 * One-off: imports an exported board (JSON) as a company's cards.
 *
 *   npm run import-board -- --company "VertexLumia" --file /path/export.json [--replace] [--rename Old=New]
 *
 * Uses the application database roles, so the write goes through the company's row-level security.
 * The export file holds company content: keep it out of the repository and delete it after importing.
 */
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { systemClock } from '../src/clock.js';
import { ImportError, importBoard } from '../src/cards/importBoard.js';
import { loadConfig } from '../src/config.js';
import { createPools } from '../src/db/pools.js';

const { values } = parseArgs({
  options: {
    company: { type: 'string' },
    file: { type: 'string' },
    replace: { type: 'boolean', default: false },
    rename: { type: 'string' },
  },
});
if (!values.company || !values.file) {
  console.error('usage: npm run import-board -- --company "<name>" --file <export.json> [--replace] [--rename Old=New]');
  process.exit(2);
}
let replaceText: [string, string] | undefined;
if (values.rename) {
  const [from, to] = values.rename.split('=');
  if (!from || to === undefined) {
    console.error('--rename must look like Old=New');
    process.exit(2);
  }
  replaceText = [from, to];
}

const parsed = JSON.parse(await readFile(values.file, 'utf8')) as { cards?: unknown };
const cards = Array.isArray(parsed) ? parsed : parsed.cards;
const pools = createPools(loadConfig());
try {
  const r = await importBoard(pools.data, pools.control, systemClock, {
    companyName: values.company,
    cards: cards as unknown[],
    replace: values.replace,
    replaceText,
  });
  console.log(`Imported ${r.imported} cards into "${values.company}".`);
} catch (e) {
  if (e instanceof ImportError) {
    console.error(`Nothing imported: ${e.message}`);
    process.exitCode = 1;
  } else throw e;
} finally {
  await Promise.all([pools.data.end(), pools.control.end(), pools.consoleControl.end()]);
}
