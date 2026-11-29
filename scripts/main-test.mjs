// Offline check of main.mjs with Electron and every collaborator replaced by a recording stand-in (no window, no
// network, no keys used): late work of a finished answer is stopped by the next question and by Clear, Esc
// interrupts without clearing, the typing box never leaves the overlay clickable, the screenshot is taken before
// "thinking", detection of an open PDF or video never holds the question up, the note is saved at the answer's end
// and again with its layers; the overlay's notebook button and the backdrop under the face. Run: node scripts/main-test.mjs
import './fixtures/keys.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

globalThis.fetch = async () => { throw new Error('network is off in this test'); };
const stub = (code) => 'data:text/javascript,' + encodeURIComponent(code);
const T = 'globalThis.__t';
const STUBS = {
  electron: stub(`export const app = { requestSingleInstanceLock: () => true, setAppUserModelId() {}, on() {}, whenReady: () => new Promise((r) => (${T}.ready = r)), getPath: () => '.', quit() {} };
export const dialog = { showMessageBox: async () => ({}), showOpenDialog: async () => ({ canceled: true }), showErrorBox() {} };
export const globalShortcut = { register: (k, fn) => { ${T}.keys[k] = fn; return true; }, unregister: (k) => { delete ${T}.keys[k]; }, isRegistered: (k) => !!${T}.keys[k], unregisterAll() {} };
export const ipcMain = { on() {} };
export const screen = { getCursorScreenPoint: () => ({ x: -1, y: -1 }) };`),
  '/main/bridge.mjs': stub(`export const wireBridge = (trusted, handlers) => { ${T}.handlers = handlers; };`),
  '/main/capture.mjs': stub(`export const createCapture = () => ({ grabFrame: (o) => ${T}.grab(o), foregroundTitle: async () => '', warm: async () => {}, sampleBackdrop: async () => ${T}.luma });`),
  '/main/focus.mjs': stub(`export const createFocusKeeper = () => ({ save: async () => {}, restore: async () => true, title: () => ${T}.title(), dispose() {} });`),
  '/main/overlay.mjs': stub(`export const createOverlay = () => ({ isDestroyed: () => false, isVisible: () => true, webContents: { on() {}, once() {}, sendInputEvent: (e) => ${T}.log.push(['key', e.type, e.keyCode]), reloadIgnoringCache() {} } });
export const cursorFeed = () => ({ start() {}, stop() {} });
export const emitter = () => (name, payload) => ${T}.log.push(['emit', name, payload]);
export const hoverNudge = () => () => {};
export const setInteractive = (w, on) => ${T}.log.push(['interactive', on]);
export const setTyping = (w, on) => ${T}.log.push(['typing', on]);`),
  '/partners/gradium.mjs': stub(`export const listen = () => { throw new Error('no microphone in this test'); };`),
  '/main/notebook.mjs': stub(`export const createNotebook = () => ({ open() { ${T}.log.push(['notebook']); }, changed() {} });`),
  '/main/part-info.mjs': stub(`export const partInfo = async () => '';`),
  '/pipeline/ask.mjs': stub(`export const ask = (input, emit) => ${T}.ask(input, emit); export const replay = async () => {};`),
  '/pipeline/fixture.mjs': stub(`export const ask = (input, emit) => ${T}.ask(input, emit);`),
  '/main/security.mjs': stub(`export const ORIGIN = 'app://unpixel'; export const harden = () => {}; export const registerScheme = () => {};`),
  '/store/index.mjs': stub(`export const createStore = () => ({ warm() {}, recall: async () => [], save: (r, rows) => { ${T}.saves.push({ r, rows: rows.length, layers: r.assets?.some((a) => a.layers) }); return Promise.resolve(); }, appendEvents: async (id, rows) => { ${T}.appends.push({ id, rows: rows.length, afterSaves: ${T}.saves.length }); return 0; }, get: async () => null, flush: async () => {} });`),
  '/main/tray.mjs': stub(`export const createTray = () => ({});`),
  '/main/source.mjs': stub(`export const selectedSource = async () => null; export const youtubeSource = () => null; export const videoSource = (v) => ({ title: v.title, url: v.url, part: { fileData: { fileUri: v.url } } });
export const shownPdfSource = (t) => ${T}.shownPdf(t); export const paperFrame = (...a) => ${T}.paperFrame(...a);`),
  '/pipeline/youtube.mjs': stub(`export const findVideo = (o) => ${T}.findVideo(o);`),
  '/pipeline/cache.mjs': stub(`export const pruneCache = async () => 0; export const removeStaleTmp = async () => 0;`),
};
register(stub(`const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  if (spec === 'electron') return { url: STUBS.electron, shortCircuit: true };
  const r = await next(spec, ctx);
  const hit = Object.keys(STUBS).find((k) => k.startsWith('/') && r.url.endsWith(k));
  return hit ? { url: STUBS[hit], shortCircuit: true } : r;
}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = { jpeg: Buffer.from([0xff, 0xd8, 0xff]), width: 10, height: 10 };
const t = {
  keys: {}, log: [], saves: [], appends: [], asks: [], luma: 0.9,
  grab: async () => { await sleep(60); t.log.push(['grabbed']); return FRAME; },
  title: async () => 'Some page - Google Chrome',
  shownPdf: async () => null,
  paperFrame: async () => { t.log.push(['paperFrame']); return null; },
  findVideo: async () => null,
  // A finished answer whose layers are still being made.
  ask: async (input, emit) => {
    const call = { input, at: Date.now() };
    t.asks.push(call);
    emit('state', { state: 'thinking' });
    emit('script', { script: { id: `s${t.asks.length}`, beats: [] } });
    let finishLayers;
    const layersDone = new Promise((r) => (finishLayers = r));
    call.finishLayers = (withLayers) => { if (withLayers) record.assets[0].layers = { interior: {} }; finishLayers(); };
    const record = { id: `s${t.asks.length}`, script: { topic: 'x', assets: [{ id: 'a1', kind: 'drawing' }] }, assets: [{ id: 'a1' }], layersDone };
    return { record, traceRows: [{ step: 'plan', partner: '', model: '', ms: 1, status: 'ok', detail: '' }] };
  },
};
globalThis.__t = t;
process.argv.push('--no-sandbox');
await import('../src/main/main.mjs');
t.ready();
await sleep(20);
const h = t.handlers;
const emitted = (name) => t.log.filter((e) => e[0] === 'emit' && e[1] === name);
const reset = () => { t.log.length = 0; };

// the screenshot is taken before "thinking" (which clears the old answer on the overlay), and
// "thinking" reaches the overlay once although main and the answer both say it.
reset();
h['ask-text']({ text: 'first question' });
await sleep(200);
const grabbedAt = t.log.findIndex((e) => e[0] === 'grabbed');
const thinkingAt = t.log.findIndex((e) => e[0] === 'emit' && e[1] === 'state' && e[2].state === 'thinking');
assert.ok(grabbedAt >= 0 && thinkingAt > grabbedAt, `screenshot (${grabbedAt}) before thinking (${thinkingAt})`);
assert.equal(emitted('state').filter((e) => e[2].state === 'thinking').length, 1, 'thinking sent once');
console.log('ok   screenshot before thinking, thinking once');

// the note is saved when the answer ends, and again once its layers are in.
assert.equal(t.saves.length, 1, 'saved at the end of the answer, before the layers');
assert.equal(t.appends.length, 0, 'late steps wait for the late work');
t.asks[0].finishLayers(true);
await sleep(20);
assert.ok(t.saves.length === 2 && t.saves[1].layers && t.saves[1].rows === 0, 'saved again with the layers (trace kept from the first save)');
assert.ok(t.appends.length === 1 && t.appends[0].id === 's1' && t.appends[0].rows === 1 && t.appends[0].afterSaves === 2, `late steps appended once, after both saves: ${JSON.stringify(t.appends)}`);
console.log('ok   note saved at answer end and updated with layers; late steps appended');

// the next question aborts the finished answer's late work (its layers).
h['ask-text']({ text: 'second question' });
await sleep(200);
assert.ok(t.asks[0].input.signal.aborted, 'the first answer\'s signal is aborted by the next question');
assert.ok(!t.asks[1].input.signal.aborted, 'the new answer runs');
h.clear({});
await sleep(10);
assert.ok(t.asks[1].input.signal.aborted, 'Clear aborts the last answer\'s late work');
console.log('ok   late work stopped by the next question and by Clear');

// Esc while an answer runs interrupts it and leaves the cards (no clear).
h['ask-text']({ text: 'third question' });
t.ask = async (input, emit) => { t.asks.push({ input }); emit('state', { state: 'speaking' }); await new Promise((r) => input.signal.addEventListener('abort', r)); return { record: null, traceRows: [] }; };
h['ask-text']({ text: 'fourth question' });
await sleep(150);
reset();
assert.ok(t.keys.Escape, 'Esc is held while speaking');
t.keys.Escape();
await sleep(10);
assert.equal(emitted('clear').length, 0, 'Esc does not clear the cards');
assert.ok(emitted('state').some((e) => e[2].state === 'idle'), 'Esc stops the answer');
assert.ok(t.log.some((e) => e[0] === 'key' && e[2] === 'Escape'), 'the overlay gets Esc (its interrupt shows Clear)');
assert.ok(t.asks.at(-1).input.signal.aborted, 'the answer is aborted');
console.log('ok   Esc interrupts, cards stay');

// the typing box, then the voice key: the overlay goes back to click-through.
t.ask = async () => ({ record: null, traceRows: [] });
await t.keys['Control+Shift+Enter']();
h.interactive({ on: true });
await sleep(5);
reset();
t.keys['Control+Shift+F8']();
await sleep(20);
const lastInteractive = t.log.filter((e) => e[0] === 'interactive').at(-1);
assert.ok(lastInteractive && lastInteractive[1] === false, 'closing the typing box makes the overlay click-through');
console.log('ok   typing box closed by the voice key leaves the overlay click-through');
h.interrupt({});

// a slow PDF or video lookup never holds the question up; a PDF found open uses the screenshot
// (no page render before asking).
t.ask = async (input) => { t.asks.push({ input, at: Date.now() }); return { record: null, traceRows: [] }; };
t.shownPdf = () => new Promise(() => {});
t.findVideo = () => new Promise(() => {});
let t0 = Date.now();
h['ask-text']({ text: 'slow detection' });
await sleep(2200);
assert.ok(t.asks.at(-1).input.text === 'slow detection' && t.asks.at(-1).at - t0 < 1800, `asked after ${t.asks.at(-1).at - t0} ms despite a hanging lookup`);
t.findVideo = async () => null;
t.shownPdf = async () => ({ title: 'paper.pdf', file: 'C:/x/paper.pdf', match: 'name', part: { inlineData: { mimeType: 'application/pdf', data: '' } } });
reset();
t0 = Date.now();
h['ask-text']({ text: 'explain this figure' });
await sleep(300);
const asked = t.asks.at(-1);
assert.equal(asked.input.text, 'explain this figure');
assert.ok(asked.input.sourcePart && asked.input.frame === FRAME.jpeg, 'the open PDF goes with the screenshot');
assert.ok(!t.log.some((e) => e[0] === 'paperFrame'), 'no page render before asking about an open PDF');
console.log(`ok   detection capped; open PDF asked at once with the screenshot`);

// The overlay's notebook button opens the notebook only while nothing is running.
h.interrupt({});
await sleep(10);
reset();
h['open-notebook']({});
assert.equal(t.log.filter((e) => e[0] === 'notebook').length, 1, 'open-notebook opens the notebook when idle');
t.ask = async (input, emit) => { emit('state', { state: 'speaking' }); await new Promise((r) => input.signal.addEventListener('abort', r)); return { record: null, traceRows: [] }; };
h['ask-text']({ text: 'a question being spoken' });
await sleep(150);
reset();
h['open-notebook']({});
assert.equal(t.log.filter((e) => e[0] === 'notebook').length, 0, 'open-notebook is ignored while an answer runs');
console.log('ok   open-notebook only while idle');

// The backdrop: hysteresis, sent only on change, nothing sampled while inactive (speaking).
const { createBackdrop } = await import('../src/main/backdrop.mjs');
{
  const sent = [];
  let luma = 0.43;
  let active = true;
  let samples = 0;
  const b = createBackdrop({ sample: async () => (samples++, luma), emit: (name, p) => sent.push([name, p.dark]), active: () => active, everyMs: 10 });
  b.start();
  await sleep(40);
  assert.equal(sent.length, 0, 'between the thresholds with nothing known: nothing sent');
  luma = 0.2; await sleep(40);
  luma = 0.45; await sleep(40);
  assert.deepEqual(sent, [['backdrop', true]], 'dark below 0.38, kept between 0.38 and 0.48, sent once');
  luma = 0.6; await sleep(40);
  assert.deepEqual(sent.at(-1), ['backdrop', false], 'light above 0.48');
  active = false;
  const before = samples;
  luma = 0.1; await sleep(40);
  assert.equal(samples, before, 'no sampling while inactive');
  assert.equal(sent.length, 2, 'nothing sent while inactive');
  b.stop();
}
// Wired in main: speaking pauses it; idle again, a dark screen is reported.
t.luma = 0.1;
reset();
await sleep(1300);
assert.equal(emitted('backdrop').length, 0, 'no backdrop while speaking');
h.interrupt({});
await sleep(1300);
assert.ok(emitted('backdrop').some((e) => e[2].dark === true), 'main sends backdrop { dark: true } when idle over a dark screen');
console.log('ok   backdrop: hysteresis, on change only, paused while speaking');

console.log('main ok');
process.exit(0);
