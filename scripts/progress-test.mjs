// Offline check of the spoken progress lines (pipeline/progress.mjs) on a virtual clock with a stand-in
// speech service: quiet start, one line at a time, newest waiting line only, once per step, the text sent with
// the first audio, lines that would not fit skipped, a started line always heard to its end with a 250 ms breath
// before the answer, and only an interrupt cuts (150 ms fade). Run: node scripts/progress-test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { register } from 'node:module';

const stub = (code) => 'data:text/javascript,' + encodeURIComponent(code);
register(stub(`export async function resolve(spec, ctx, next) {
  return spec.endsWith('/partners/gradium.mjs') ? { url: ${JSON.stringify(stub('export const SAMPLE_RATE = 24000; export const speak = () => { throw new Error("injected"); };'))}, shortCircuit: true } : next(spec, ctx);
}`));

let now = 0;
let seq = 0;
const queue = [];
globalThis.setTimeout = (fn, ms = 0, ...args) => { const id = ++seq; queue.push({ t: now + Math.max(0, ms), id, fn: () => fn(...args) }); return id; };
globalThis.clearTimeout = (id) => { const i = queue.findIndex((e) => e.id === id); if (i >= 0) queue.splice(i, 1); };
const drain = () => new Promise((r) => setImmediate(r));
async function runUntil(t) {
  for (;;) {
    for (let k = 0; k < 4; k++) await drain();
    queue.sort((a, b) => a.t - b.t || a.id - b.id);
    if (!queue.length || queue[0].t > t) break;
    const e = queue.shift();
    now = e.t;
    e.fn();
  }
  now = t;
}

// Stand-in speech: first audio 250 ms after the text, 80 ms frames generated 2.3x faster than real time,
// 15 characters a second of speech. Abort stops it at once.
const RATE = 24000;
let sessions = 0;
let open = 0;
let maxOpen = 0;
function speak({ signal }) {
  const s = new EventEmitter();
  let text = '';
  let reject;
  let resolve;
  sessions++;
  s.done = new Promise((res, rej) => { resolve = res; reject = rej; });
  s.done.catch(() => {});
  const timers = [];
  s.say = (t) => { text += t; };
  s.end = () => {
    open++;
    maxOpen = Math.max(maxOpen, open);
    const total = text.length / 15;
    let a = 0;
    for (; a < total; a += 0.08) {
      const len = Math.min(0.08, total - a);
      timers.push(setTimeout(() => s.emit('audio', Buffer.alloc(Math.round(len * RATE) * 2)), 250 + (a / 2.3) * 1000));
    }
    timers.push(setTimeout(() => { open--; resolve(); }, 260 + (total / 2.3) * 1000));
  };
  signal?.addEventListener('abort', () => { timers.forEach(clearTimeout); open--; reject(signal.reason); }, { once: true });
  return s;
}

const { createProgress, holdFor, shortSubject, lineMs } = await import('../src/main/pipeline/progress.mjs');

function scenario(options = {}) {
  now = 0;
  queue.length = 0;
  sessions = 0;
  open = 0;
  maxOpen = 0;
  const events = [];
  const emit = (name, payload) => events.push({ name, payload, t: now });
  const progress = createProgress({ emit, speak, now: () => now, ...options });
  return { events, progress, audio: () => events.filter((e) => e.name === 'progress-audio'), texts: () => events.filter((e) => e.name === 'progress') };
}
const seconds = (e) => new Int16Array(e.payload.pcm).length / RATE;
// When the overlay will have played the given chunks (back to back on its own queue, the first 100 ms ahead).
const heardEnd = (list) => list.reduce((t, e) => Math.max(t, e.t + 100) + seconds(e) * 1000, 0);

// 1. The answer is ready within the quiet start: nothing is spoken or shown.
{
  const { events, progress, audio } = scenario();
  progress.say('screen');
  await runUntil(1000);
  progress.say('research', 3);
  await runUntil(2000);
  let made = null;
  progress.makeWay().then(() => (made = now));
  await runUntil(10_000);
  assert.equal(made, 2000, 'makes way at once');
  assert.equal(audio().length, 0, 'nothing spoken in the quiet start');
  assert.equal(events.filter((e) => e.name === 'progress').length, 0, 'a line never spoken is never shown');
  assert.equal(sessions, 0, 'no speech session opened');
  console.log('ok   answer within 2.5 s: silent, nothing shown');
}

// 2. Several steps before the quiet ends: only the newest is spoken; a step is said once; lines never overlap;
// each line's text goes out with its first audio.
{
  const { progress, audio, texts } = scenario();
  progress.say('screen');
  progress.say('research', 4);
  progress.say('research', 4);
  await runUntil(2400);
  progress.say('plan');
  await runUntil(2600);
  progress.say('draw', 'turbofan jet engine');
  await runUntil(20_000);
  assert.deepEqual(texts().map((e) => e.payload.step), ['plan', 'draw'], 'the newest waiting line, then the next; each once');
  assert.equal(sessions, 2, 'two lines spoken');
  const a = audio();
  assert.ok(a[0].t >= 2500, `first audio at ${a[0].t} ms, not before the quiet start ends`);
  // The pill text and the voice start together: each `progress` is sent at its line's first audio chunk.
  for (const t of texts()) {
    const first = a.find((e) => e.t >= t.t);
    assert.equal(first.t, t.t, `"${t.payload.text}" shown at ${t.t} ms, its audio from ${first.t} ms`);
  }
  let firstEnds = 0;
  let line = 0;
  let prev = -1;
  for (const e of a) {
    if (prev >= 0 && e.t - prev > 500) {
      line++;
      assert.ok(e.t >= firstEnds, `line ${line} starts at ${e.t} ms, before the previous was heard (${Math.round(firstEnds)} ms)`);
    }
    if (line === 0) firstEnds = Math.max(firstEnds, e.t + 100) + seconds(e) * 1000;
    prev = e.t;
  }
  assert.equal(line, 1, 'two separate lines');
  assert.equal(maxOpen, 1, 'never two progress speech sessions at once');
  console.log(`ok   newest line only, once per step, one at a time; text and voice together (speech request to first audio ${a[0].t - 2500} ms, pill to voice 0 ms)`);
}

// 3. The answer is ready early in a line (formerly cut with a fade): the line is heard to its end and the answer
// starts at least 250 ms after it.
{
  const { events, progress, audio } = scenario();
  progress.say('draw', 'two-stage orbital rocket');
  await runUntil(3000);
  let made = null;
  progress.makeWay().then(() => (made = now));
  progress.say('plan');
  await runUntil(15_000);
  const end = heardEnd(audio());
  const text = events.find((e) => e.name === 'progress').payload.text;
  assert.ok(!events.some((e) => e.name === 'progress-cut'), 'no cut');
  assert.ok(audio().reduce((s, e) => s + seconds(e), 0) >= text.length / 15 - 0.01, 'the whole line was sent');
  assert.ok(made !== null && made - end >= 250 && made - end <= 300, `answer at ${made} ms, line heard by ${Math.round(end)} ms`);
  assert.ok(!events.some((e) => e.name === 'progress' && e.payload.step === 'plan'), 'nothing more is said after making way');
  console.log(`ok   a line the answer would have cut completes (line ends ${Math.round(end)} ms, answer at ${Math.round(made)} ms, +${Math.round(made - end)} ms)`);
}

// 4. The answer is ready near the end of a line: same, the remainder plays out, then a breath.
{
  const { events, progress, audio } = scenario();
  progress.say('plan');
  await runUntil(4100);
  let made = null;
  progress.makeWay().then(() => (made = now));
  await runUntil(10_000);
  const end = heardEnd(audio());
  assert.ok(!events.some((e) => e.name === 'progress-cut'), 'no cut');
  assert.ok(made - end >= 250 && made - end <= 300, `answer at ${made} ms, line heard by ${Math.round(end)} ms`);
  console.log(`ok   short remainder plays out, answer ${Math.round(made - end)} ms after the line`);
}

// 5. The line was asked of the speech service but no audio has come when the answer is ready: dropped silently.
{
  const { events, progress, audio } = scenario();
  progress.say('plan');
  await runUntil(2600);
  let made = null;
  progress.makeWay().then(() => (made = now));
  await runUntil(10_000);
  assert.equal(made, 2600, 'the answer goes at once');
  assert.equal(audio().length, 0, 'no audio');
  assert.equal(events.length, 0, 'nothing shown, no cut');
  console.log('ok   a line not yet heard when the answer is ready is dropped silently');
}

// 6. A line that would not fit is skipped: once the first beats are in, or when less than its length is left
// before speech must start.
{
  const { events, progress } = scenario();
  progress.say('screen');
  await runUntil(2000);
  progress.beatsReady();
  progress.say('plan');
  await runUntil(10_000);
  assert.equal(events.length, 0, 'nothing spoken after the first beats are in');
  assert.equal(sessions, 0, 'no speech session');
  const late = scenario({ speechByMs: 4000 });
  late.progress.say('draw', 'turbofan jet engine');
  await runUntil(10_000);
  assert.ok(lineMs('Drawing the turbofan jet engine with F13.') > 1500, 'the line is longer than what is left');
  assert.equal(late.events.length, 0, 'skipped: it could not finish before speech must start');
  assert.equal(sessions, 0, 'no speech session for a skipped line');
  // The first beats come in while the line is asked for but not yet heard: it is dropped.
  const mid = scenario();
  mid.progress.say('plan');
  await runUntil(2600);
  mid.progress.beatsReady();
  await runUntil(10_000);
  assert.equal(mid.events.length, 0, 'a line not yet heard is dropped when the first beats come in');
  console.log('ok   lines that would not fit are skipped, never started and cut');
}

// 7. An interrupt (new question, Esc, Clear) still cuts a playing line at once with the fade.
{
  const ctrl = new AbortController();
  const { events, progress, audio } = scenario({ signal: ctrl.signal });
  progress.say('draw', 'two-stage orbital rocket');
  await runUntil(3200);
  ctrl.abort(new Error('interrupted'));
  let made = null;
  progress.makeWay().then(() => (made = now));
  await runUntil(10_000);
  const cut = events.find((e) => e.name === 'progress-cut');
  assert.ok(cut && cut.payload.fadeMs === 150 && cut.t === 3200, 'cut with a 150 ms fade at once');
  assert.ok(audio().every((e) => e.t <= 3200), 'no progress audio after the cut');
  assert.equal(made, 3200, 'nothing waits on a cut line');
  console.log('ok   interrupt cuts with a 150 ms fade');
}

// 8. holdFor keeps events in order behind the progress voice.
{
  const { progress, audio } = scenario();
  progress.say('plan');
  await runUntil(3000);
  const seen = [];
  const out = holdFor(progress, (name) => seen.push([name, now]));
  out('asset', {});
  out('script', {});
  out('beats', {});
  out('script-end', {});
  await runUntil(10_000);
  await out.settled();
  const end = heardEnd(audio());
  assert.deepEqual(seen.map((s) => s[0]), ['asset', 'script', 'beats', 'script-end'], 'order kept');
  assert.equal(seen[0][1], 3000, 'events before the script are not held');
  assert.ok(seen.slice(1).every((s) => s[1] >= end + 250 && s[1] <= end + 300), 'the script and what follows wait for the line and a breath');
  console.log('ok   events after the script wait, in order');
}

// 9. Subjects and line lengths.
assert.equal(shortSubject('cutaway of a turbofan jet engine, side view'), 'turbofan jet engine');
assert.equal(shortSubject('a two-stage orbital rocket, full side view'), 'two-stage orbital rocket');
assert.equal(shortSubject('the Transformer model architecture, encoder and decoder stacks'), 'Transformer model architecture');
assert.equal(shortSubject('V8 car engine, three-quarter cutaway'), 'V8 car engine');
for (let k = 0; k < 12; k++) {
  for (const [step, arg] of [['screen'], ['research', 4], ['paper'], ['video'], ['recall'], ['plan'], ['draw', 'turbofan jet engine']]) {
    const { texts, progress } = scenario();
    progress.say(step, arg);
    await runUntil(6000);
    assert.equal(texts().length, 1, `${step} spoken`);
    for (const e of texts()) assert.ok(e.payload.text.split(' ').length <= 9, `"${e.payload.text}" is over 9 words`);
  }
}
console.log('ok   subjects shortened, every line at most 9 words');
console.log('progress ok');
process.exit(0);
