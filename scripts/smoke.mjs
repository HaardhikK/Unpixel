// End-to-end contract check: one typed question through the real pipeline (live models), every event the
// overlay would receive recorded and checked. Also a geometry check that needs no network.
// Usage: npm run smoke [-- "question"]
import { ask } from '../src/main/pipeline/ask.mjs';
import { sameDrawing } from '../src/main/pipeline/check.mjs';
import { MISSING } from '../src/main/config.mjs';
import { createTrace } from '../src/main/trace.mjs';
import { readFileSync } from 'node:fs';

const failures = [];
const expect = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// Geometry: the same drawing with labels added passes; a different drawing with the same part ids fails.
const part = (id, d) => `<g data-component-id="${id}"><path d="${d}"/></g>`;
const plain = `<svg viewBox="0 0 100 100">${part('1', 'M10 10 L40 10 L40 40 Z')}${part('2', 'M50 50 c10 0 20 10 20 20')}</svg>`;
const labelled = plain.replace('</svg>', '<g><path d="M0 0 L99 99"/><text x="5" y="5">fan</text></g></svg>');
const other = `<svg viewBox="0 0 100 100">${part('1', 'M10 10 L40 10 L40 70 Z')}${part('2', 'M5 50 c10 0 20 10 20 20')}</svg>`;
expect(sameDrawing(plain, labelled), 'geometry: plain and labelled copy of one drawing match');
expect(!sameDrawing(plain, other), 'geometry: two different drawings do not match');

if (MISSING.length) {
  console.log(`skipping the live run: missing settings ${MISSING.join(', ')}`);
} else {
  // `--frame file.jpg` and `--title text` stand in for the screen.
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
  const flagged = new Set([arg('--frame'), arg('--title')].filter(Boolean));
  const question = process.argv.slice(2).find((a) => !a.startsWith('--') && !flagged.has(a)) || 'How does a bicycle gear work?';
  const frame = arg('--frame') ? readFileSync(arg('--frame')) : null;
  const events = [];
  let resolveDone;
  const speechDone = new Promise((resolve) => (resolveDone = resolve));
  const started = Date.now();
  const emit = (name, payload) => {
    events.push({ name, payload, at: Date.now() });
    if (name === 'progress') console.log(`  ${((Date.now() - started) / 1000).toFixed(1)} s progress "${payload.text}" (${payload.step})`);
    if (name === 'audio-end') setTimeout(resolveDone, 200);
  };
  const trace = createTrace('smoke');
  const { record } = await ask({ text: question, frame, title: arg('--title'), trace, speechDone }, emit);
  const names = events.map((e) => e.name);
  const first = (n) => names.indexOf(n);
  const script = events.find((e) => e.name === 'script')?.payload;
  const secs = (n) => (first(n) < 0 ? '-' : `${((events[first(n)].at - started) / 1000).toFixed(1)} s`);
  console.log(`question "${question}": ${events.length} events in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log(`TIMING first beats (script) ${secs('script')}, first answer audio ${secs('audio')}, first progress audio ${secs('progress-audio')}`);
  for (const r of trace.rows) console.log(`  trace ${r.step} ${r.model} ${r.ms} ms ${r.status} ${String(r.detail).slice(0, 110)}`);

  expect(events[0]?.name === 'state' && events[0].payload.state === 'thinking', 'starts with state thinking');
  expect(!!script, 'a script is sent');
  expect(typeof script?.script?.partial === 'boolean', 'the partial flag is inside the script object');
  expect(names.filter((n) => n === 'script').length === 1, 'exactly one script event');
  expect(names.filter((n) => n === 'script-end').length === 1, 'exactly one script-end event');
  expect(first('script') < first('script-end'), 'script comes before script-end');
  const beatsEvents = events.filter((e) => e.name === 'beats');
  expect(beatsEvents.every((e) => names.indexOf('script') < events.indexOf(e) && events.indexOf(e) < first('script-end')), 'beats come between script and script-end');

  const all = [...(script?.script?.beats ?? [])];
  for (const e of beatsEvents) {
    expect(e.payload.from === all.length, `beats continue at index ${all.length}`);
    all.push(...e.payload.beats);
  }
  const assets = new Set((script?.script?.assets ?? []).map((a) => a.id));
  const used = new Set(all.map((b) => b.show?.asset).filter(Boolean));
  expect([...used].every((id) => assets.has(id)), 'no beat names an asset the script does not list');
  const settled = new Set(events.filter((e) => e.name === 'asset' && ['ready', 'failed'].includes(e.payload.status)).map((e) => e.payload.id));
  expect([...used].every((id) => settled.has(id)), 'every picture a beat uses arrives ready or failed');
  const times = events.filter((e) => e.name === 'beat').sort((a, b) => a.payload.index - b.payload.index).map((e) => e.payload.at);
  expect(times.length > 0 && times.every((t, i) => i === 0 || t >= times[i - 1]), 'beat times rise with the beat index');
  const last = events.filter((e) => e.name === 'state').at(-1);
  expect(last?.payload.state === 'idle', 'ends in state idle');
  expect(!!record?.script?.beats?.length, 'a note record is returned');
}

console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
