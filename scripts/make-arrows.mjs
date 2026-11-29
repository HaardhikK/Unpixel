// Asks F13 for single hand-drawn arrows, one request at a time, and keeps every raw answer in test_outputs/arrows/.
// Usage: node scripts/make-arrows.mjs [index ...]   (no index: every request without a saved record)
// The cleaned assets in assets/arrows/ are made from these answers by scripts/arrows-clean.html.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../src/main/config.mjs';
import { draw } from '../src/main/partners/espresso.mjs';

const REQUESTS = [
  'a single thin hand-drawn curved arrow, black pen stroke, plain background',
  'a single thick marker arrow curving to the right',
  'a loose looping hand-drawn arrow',
  'a short straight sketched arrow',
  'a single thin arrow curving downward to the right, ink',
  'a single bold brush stroke arrow pointing right',
  'a hand-drawn wavy arrow pointing right, thin pencil line',
  'a single chunky hand-drawn arrow pointing right, felt tip',
];
const GAP_MS = 1300;
const out = path.join(ROOT, 'test_outputs', 'arrows');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pick = process.argv.slice(2).map(Number).filter((n) => n >= 1 && n <= REQUESTS.length);
const todo = (pick.length ? pick : REQUESTS.map((_, i) => i + 1)).filter((n) => !existsSync(path.join(out, `${n}.json`)));

await mkdir(out, { recursive: true });
let last = 0;
let failedInRow = 0;
for (const n of todo) {
  // Three 502s in a row means F13 is not drawing: stop rather than spend the budget.
  if (failedInRow >= 3) break;
  await sleep(Math.max(0, last + GAP_MS - Date.now()));
  last = Date.now();
  const request = REQUESTS[n - 1];
  const record = { n, request, at: new Date().toISOString() };
  try {
    const { svg, ms, cached } = await draw({ request });
    await writeFile(path.join(out, `${n}.svg`), svg);
    Object.assign(record, { ok: true, ms, cached, bytes: svg.length });
    failedInRow = 0;
  } catch (err) {
    Object.assign(record, { ok: false, status: err.status, code: err.code, message: err.message, ms: Date.now() - last });
    failedInRow = err.status === 502 ? failedInRow + 1 : 0;
  }
  await writeFile(path.join(out, `${n}.json`), JSON.stringify(record, null, 2));
  console.log(n, record.ok ? `ok ${record.ms} ms ${record.bytes} B` : `failed ${record.code} ${record.message}`, '-', request);
}
