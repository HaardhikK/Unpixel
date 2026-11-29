// Offline check of the pipeline trace that ClickHouse and the notes keep (no network, no keys used): one explanation
// with a picture and its layers, and one picture-only answer about the YouTube video in front, run through the real
// ask/answer/layers/youtube/store code with recorded partner replies. Checks the steps written, their fields, that
// late layer steps are appended once (also after a repeated save), that no detail carries picture data, and that
// the note saves its beats exactly as they were sent. Run: node scripts/trace-test.mjs
import './fixtures/keys.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const TMP = mkdtempSync(path.join(os.tmpdir(), 'unpixel-trace-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The network: an image edit, embeddings and a ClickHouse server are answered here; anything else is a failure.
const unexpected = [];
const ch = { events: [], sessions: [], pictures: [] };
let PNG = null;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const ok = (body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
  if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname.endsWith(':generateContent')) {
    return ok({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }] } }] });
  }
  if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname.endsWith(':embedContent')) return ok({ embedding: { values: Array(768).fill(0.01) } });
  if (url.hostname === 'clickhouse.test') {
    const insert = url.searchParams.get('query')?.match(/^INSERT INTO unpixel\.(\w+)/)?.[1];
    if (insert) {
      ch[insert].push(...String(init.body).split('\n').map((l) => JSON.parse(l)));
      return ok('');
    }
    return ok(/SELECT version\(\)/.test(String(init.body)) ? '{"v":"25.8.1.1"}\n' : '');
  }
  unexpected.push(url.origin);
  throw new Error('network is off in this test');
};

const stub = (code) => 'data:text/javascript,' + encodeURIComponent(code);
const S = 'globalThis.__stub';
const STUBS = {
  '/main/config.mjs': stub(`export const ROOT = ${JSON.stringify(TMP)}; export const DEV = false; export const OFFLINE = false;
export const keys = { gemini: 'test', tavily: 'test', espresso: 'test', gradium: 'test' };
export const espresso = { baseUrl: '', model: 'espresso-test' }; export const voice = { id: 'v' };
export const clickhouse = {}; export const qontext = {}; export const MISSING = []; export const OPTIONAL_MISSING = []; export const HOTKEYS = {}; export const CAPTURE = {};`),
  '/partners/gemini.mjs': stub(`export const mimeOf = (b) => (b?.[0] === 0x89 ? 'image/png' : b?.[0] === 0xff ? 'image/jpeg' : null);
export const imagePart = (b) => ({ inlineData: { mimeType: mimeOf(b) ?? 'image/jpeg', data: '' } });
export const decide = (...a) => ${S}.decide(...a);
export async function* streamJson(o) { const s = JSON.stringify(await ${S}.json(o)); for (let i = 0; i < s.length; i += 160) yield s.slice(i, i + 160); }
export const generateJson = (o) => ${S}.json(o);
export const generateImage = async () => { throw new Error('offline'); };`),
  '/partners/tavily.mjs': stub(`export const research = async () => []; export const findImages = async () => []; export const findVideos = (...a) => ${S}.findVideos(...a);`),
  '/partners/espresso.mjs': stub(`export const draw = (a) => ${S}.draw(a);`),
  '/partners/gradium.mjs': stub(`export const SAMPLE_RATE = 24000; export const MAX_SPEAK_CHARS = 1400; export const speak = (o) => ${S}.speak(o); export const listen = () => { throw new Error('offline'); };`),
  '/pipeline/reference.mjs': stub(`export const findReference = async () => ({ image: Buffer.from([0x89, 0x50, 0x4e, 0x47]), source: 'recorded' });`),
  '/main/crop.mjs': stub(`export const cropFrame = async () => null;`),
};
register(stub(`const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  const r = await next(spec, ctx);
  const hit = Object.keys(STUBS).find((k) => r.url.endsWith(k));
  return hit ? { url: STUBS[hit], shortCircuit: true } : r;
}`));

const { encodePngRgb } = await import('../src/main/pipeline/layers.mjs');
// A dark block on white: the exterior, and (same silhouette) every layer F13 draws, so the cutaway lines up.
PNG = (() => {
  const width = 64, height = 64, data = Buffer.alloc(width * height * 3, 255);
  for (let y = 16; y < 48; y++) for (let x = 12; x < 52; x++) data.fill(40, (y * width + x) * 3, (y * width + x) * 3 + 3);
  return encodePngRgb({ width, height, data });
})();
const FRAME = readFileSync(new URL('./fixtures/frame.jpg', import.meta.url));

const ROCKET_PARTS = ['first stage engines', 'first stage fuel tank', 'interstage', 'second stage engine', 'payload', 'payload fairing', 'landing legs'];
const ROCKET_PLAN = {
  topic: 'How a rocket works', cards: [{ id: 'c1', label: 'rocket' }],
  assets: [{ id: 'a1', request: 'a two-stage orbital rocket, full side view', labels: true, photo: false, kind: 'drawing', screen: false }],
  beats: [
    { say: 'A rocket flies by throwing hot gas down very fast.', show: { type: 'title', card: 'c1', text: 'How a rocket works' } },
    { say: 'Here is a two-stage rocket, from the ground up.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
    { say: 'At the bottom, the engines burn fuel and push the rocket up.', show: { type: 'reveal', asset: 'a1', match: 'engines' } },
    { say: 'Above them, the first stage tank feeds those engines.', show: { type: 'reveal', asset: 'a1', match: 'fuel tank' } },
    { say: 'The interstage joins the two stages and lets them separate.', show: { type: 'reveal', asset: 'a1', match: 'interstage' } },
    { say: 'At the top, the payload rides inside the fairing.', show: { type: 'reveal', asset: 'a1', match: 'fairing' } },
    { say: 'Together, each stage lifts the next until the payload reaches orbit.', show: null },
  ],
  followups: ['a', 'b', 'c'], sources: [],
};

// Recorded replies. `slowLabels`: the labelled drawing (its part names) lands only after speech has started.
const scene = { intent: 'explain', slowLabels: 0 };
const svg = (labels) => `<svg viewBox="0 0 100 100">${ROCKET_PARTS.map((n, i) => `<g data-component-id="${i + 1}">${labels ? `<!-- ${n} -->` : ''}<path d="M${i * 10} ${i * 5} L${i * 10 + 8} ${i * 5 + 30}"/></g>`).join('')}</svg>`;
globalThis.__stub = {
  decide: async (_input, questions) => {
    const out = {};
    for (const k of Object.keys(questions)) {
      if (k === 'intent') out[k] = { choice: scene.intent, confidence: 0.9 };
      else if (k === 'form') out[k] = { choice: 'object', confidence: 0.9 };
      else if (k === 'difficulty') out[k] = { choice: 'easy', confidence: 0.9 };
      else if (k === 'screen') out[k] = { noul: 0.1 };
      else if (k === 'opened') out[k] = { noul: 0.1 };
      else out[k] = { noul: 0.9, confidence: 0.9 };
    }
    return out;
  },
  json: async (o) => {
    const p = o.schema.properties;
    if (p.beats) return structuredClone(ROCKET_PLAN);
    if (p.keyPoints) return { topic: 'How a V8 engine works', mainObject: 'V8 car engine', summary: 'A V8 engine, taken apart.', keyPoints: ['Cylinders'] };
    if (p.fromScreen) return { subject: 'V8 car engine', kind: 'drawing', request: 'V8 car engine, three-quarter cutaway', fromScreen: false, inside: true };
    if (p.figure) return { subject: '', figure: { present: false, kind: 'none', what: '', box: { x0: 0, y0: 0, x1: 1, y1: 1 }, whole: true, labels: [] } };
    if (p.drawing) return { drawing: false, request: '' };
    if (p.page) return { page: 0 };
    return {};
  },
  findVideos: async () => [{ url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'How a V8 Engine Works - YouTube' }],
  draw: async (a) => {
    await sleep(a.labels && !a.photo ? scene.slowLabels || 5 : 5);
    return { svg: svg(a.labels), ...(a.photo && { png: PNG }), ms: 5, cached: false };
  },
  speak: () => {
    const s = new EventEmitter();
    let text = '';
    s.say = (t) => (text += t);
    s.done = new Promise((resolve) => {
      s.end = () => {
        if (!text) return resolve();
        let k = 0;
        const tick = () => (k++ >= 5 ? resolve() : (s.emit('audio', Buffer.alloc(3840)), setTimeout(tick, 10)));
        setTimeout(tick, 20);
      };
    });
    Object.defineProperty(s, 'chars', { get: () => text.length });
    return s;
  },
};

const { ask } = await import('../src/main/pipeline/ask.mjs');
const { findVideo } = await import('../src/main/pipeline/youtube.mjs');
const { paperFrame, videoSource } = await import('../src/main/source.mjs');
const { createStore } = await import('../src/main/store/index.mjs');
const { createTrace } = await import('../src/main/trace.mjs');
const { rowKey } = await import('../src/main/store/note.mjs');
const { MODELS } = await import('../src/main/models.mjs');

const store = createStore({ dir: path.join(TMP, 'notes'), clickhouse: { url: 'http://clickhouse.test:8123', password: 'test' }, geminiKey: 'test' });

// One question as main.mjs runs it: recall alongside, the answer through ask(), the note saved at the end, saved
// again with the layers, then the steps that came late appended.
async function question({ text, title = '', frame = null, sourcePart = null, trace, recall = true }) {
  const events = [];
  let heard;
  const speechDone = new Promise((r) => (heard = r));
  // Copied as the bridge to the overlay copies it: what was sent is what the overlay played.
  const emit = (name, payload) => {
    events.push({ name, payload: structuredClone(payload) });
    if (name === 'audio-end') setTimeout(heard, 10);
  };
  const memory = recall ? store.recall(text, { trace }) : Promise.resolve([]);
  const { record, traceRows } = await ask({ text, title, frame, sourcePart, memory, trace, speechDone }, emit);
  assert.ok(record, `"${text}" answered`);
  const first = store.save(record, traceRows);
  const layers = Promise.resolve(record.layersDone).then(() => record.assets.some((a) => a.layers) && store.save(record, []));
  await Promise.allSettled([first, layers, record.lateDone, memory]);
  await store.appendEvents(record.id, traceRows);
  await store.flush();
  return { record, events, traceRows };
}

const BASE64 = /data:image|;base64|iVBORw0KGgo|\/9j\/4|[A-Za-z0-9+/=]{120,}/;
const checkRows = (rows, what) => {
  for (const r of rows) {
    assert.ok(typeof r.step === 'string' && r.step, `${what}: step named`);
    assert.ok(typeof r.partner === 'string' && r.partner, `${what}: ${r.step} has a partner`);
    assert.ok(typeof r.model === 'string' && (r.model || r.partner === 'local'), `${what}: ${r.step} (${r.partner}) has a model`);
    assert.ok(Number.isInteger(r.ms) && r.ms >= 0, `${what}: ${r.step} ms ${r.ms}`);
    assert.ok(['ok', 'error', 'aborted'].includes(r.status), `${what}: ${r.step} status ${r.status}`);
    assert.ok(Buffer.byteLength(String(r.detail ?? '')) <= 2048, `${what}: ${r.step} detail under 2 KB`);
    assert.ok(!BASE64.test(String(r.detail ?? '')), `${what}: ${r.step} detail carries no picture data: ${r.detail}`);
  }
};
const chRows = (id) => ch.events.filter((e) => e.session_id === id);
const names = (rows) => [...new Set(rows.map((r) => r.step))].sort();
const missing = (rows, wanted) => wanted.filter((w) => !rows.some((r) => r.step === w));
const find = (rows, step) => rows.find((r) => r.step === step);

// 1. An explanation with a drawing and its X-ray / take-apart layers.
let explainId;
{
  scene.intent = 'explain';
  scene.slowLabels = 4200;
  const trace = createTrace(randomUUID());
  const { record, events } = await question({ text: 'explain how a rocket works', trace });
  explainId = record.id;
  const note = await store.get(record.id);
  const rows = note.trace;
  const wanted = ['embed query', 'recall', 'route', 'research', 'plan', 'first beats', 'vet', 'reference', 'asset a1', 'check a1', 'labelled a1', 'label check a1',
    'speech start', 'script', 'speak', 'progress lines', 'layers', 'layer interior', 'layer exploded',
    'layer edit interior', 'layer draw interior', 'layer align interior', 'layer verify interior', 'layer edit exploded', 'layer draw exploded', 'layer verify exploded', 'embed note'];
  assert.deepEqual(missing(rows, wanted), [], `explanation: every step written (have: ${names(rows).join(', ')})`);
  checkRows(rows, 'explanation');
  assert.equal(find(rows, 'layer edit interior').model, MODELS.image, 'image edit by the image model');
  assert.equal(find(rows, 'layer draw interior').model, 'espresso-test', 'F13 redraw with the configured model');
  assert.equal(JSON.parse(find(rows, 'layer align interior').detail).iou, 1, 'alignment IoU kept');
  assert.equal(find(rows, 'embed query').model, MODELS.embedding, 'query embedding model');
  assert.equal(find(rows, 'recall').partner, 'clickhouse', 'recall by ClickHouse');
  assert.equal(find(rows, 'asset a1').model, 'espresso-test', 'F13 picture with the configured model');
  const layerRows = rows.filter((r) => r.step.startsWith('layer'));
  assert.equal(new Set(layerRows.map(rowKey)).size, layerRows.length, 'each layer step kept once');
  assert.equal(new Set(rows.map(rowKey)).size, rows.length, 'no step twice in the note');
  assert.deepEqual(names(chRows(record.id)), names(rows), 'ClickHouse got the same steps as the note');
  assert.equal(chRows(record.id).length, rows.length, 'ClickHouse got each step once');
  assert.ok(note.pictures[0].layers?.interior && note.pictures[0].layers?.exploded, 'the layers themselves are saved with the note');

  // Saved exactly as played: a reveal sent before the part names came in keeps the words it was sent with.
  const sentBeats = events.filter((e) => e.name === 'script' || e.name === 'beats').flatMap((e) => (e.name === 'script' ? e.payload.script.beats : e.payload.beats));
  assert.deepEqual(record.script.beats, sentBeats, 'the record keeps the beats as sent');
  assert.deepEqual(note.script.beats.map(({ at, ...b }) => b), sentBeats, 'the note keeps the beats as sent');
  assert.ok(sentBeats.some((b) => b.show?.type === 'reveal' && b.show.match === 'engines'), 'a reveal went out before the part names (so a later fix would have changed it)');

  // Saved again (with the whole trace, and without), late steps appended again: nothing doubles.
  const before = { note: rows.filter((r) => r.step !== 'embed note').length, ch: chRows(record.id).filter((r) => r.step !== 'embed note').length };
  await store.save(record, trace.rows);
  await store.save(record, []);
  await store.appendEvents(record.id, trace.rows);
  await store.flush();
  const again = (await store.get(record.id)).trace;
  assert.equal(again.filter((r) => r.step !== 'embed note').length, before.note, 'a repeated save adds no step to the note');
  assert.equal(chRows(record.id).filter((r) => r.step !== 'embed note').length, before.ch, 'a repeated save inserts no step into ClickHouse again');
  assert.equal(chRows(record.id).length, again.length, 'note and ClickHouse still agree');
  console.log(`ok   explanation: ${rows.length} steps written once, layers appended late, beats saved as sent`);
}

// 2. "A 3D model of it" with a YouTube video in front: title search, video description, picture only.
{
  scene.intent = 'draw';
  scene.slowLabels = 0;
  const trace = createTrace(randomUUID());
  const found = await findVideo({ windowTitle: 'How a V8 Engine Works - YouTube - Google Chrome', signal: new AbortController().signal, trace });
  assert.ok(found?.url === 'https://www.youtube.com/watch?v=abcdefghijk', 'video found by its title');
  const source = videoSource(found);
  const { record } = await question({ text: 'make me a 3D model of it', title: found.title, frame: FRAME, sourcePart: source.part, trace, recall: false });
  assert.equal(record.kind, 'picture', 'a picture-only answer');
  const rows = (await store.get(record.id)).trace;
  const wanted = ['video search', 'video', 'route', 'refers to', 'draw plan', 'asset a1', 'speech start', 'script', 'speak', 'progress lines', 'layers', 'embed note'];
  assert.deepEqual(missing(rows, wanted), [], `picture only: every step written (have: ${names(rows).join(', ')})`);
  checkRows(rows, 'picture only');
  const search = find(rows, 'video search');
  assert.ok(search.partner === 'tavily' && JSON.parse(search.detail).video === 'abcdefghijk', 'the title search names the video it found');
  assert.equal(find(rows, 'video').model, MODELS.flash, 'the video read by the fast model');
  assert.deepEqual(names(chRows(record.id)), names(rows), 'ClickHouse got the same steps');
  assert.equal(chRows(record.id).length, rows.length, 'ClickHouse got each step once');
  console.log(`ok   picture only on a YouTube title: ${rows.length} steps written once`);
}

// 3. A PDF page pick is traced (the render needs a real file, so only the pick is checked here).
{
  const rows = [];
  const trace = (...r) => rows.push(r);
  const out = await paperFrame({ file: path.join(TMP, 'missing.pdf'), part: { inlineData: { mimeType: 'application/pdf', data: '' } } }, 'q', new AbortController().signal, trace);
  assert.equal(out, null, 'no page chosen, no frame');
  const pick = rows.find((r) => r[0] === 'paper page');
  if (process.platform === 'win32' || pick) {
    assert.ok(pick && pick[1] === 'gemini' && pick[2] === MODELS.vision && pick[4] === 'ok' && JSON.parse(pick[5]).page === null, `page pick traced: ${JSON.stringify(rows)}`);
  }
  console.log('ok   PDF page pick traced');
}

assert.deepEqual(unexpected, [], 'no other network call');
assert.ok(ch.sessions.some((s) => s.id === explainId && s.embedding.length === 768), 'the session row carries its embedding');
rmSync(TMP, { recursive: true, force: true });
console.log('trace ok');
process.exit(0);
