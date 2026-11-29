// Offline check of the spoken progress lines (pipeline/progress.mjs) on a virtual clock with a stand-in
// speech service: quiet start, one line at a time, newest waiting line only, once per step, and how the
// answer takes over (a short remainder plays out, a long one fades). Run: node scripts/progress-test.mjs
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

const { createProgress, holdFor, shortSubject } = await import('../src/main/pipeline/progress.mjs');

function scenario() {
  now = 0;
  queue.length = 0;
  const events = [];
  const emit = (name, payload) => events.push({ name, payload, t: now });
  const progress = createProgress({ emit, speak, now: () => now });
  return { events, progress, audio: () => events.filter((e) => e.name === 'progress-audio') };
}
const seconds = (e) => new Int16Array(e.payload.pcm).length / RATE;

// 1. The answer is ready within the quiet start: nothing is spoken.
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
  assert.deepEqual(events.filter((e) => e.name === 'progress').map((e) => e.payload.step), ['screen', 'research'], 'texts are still sent');
  assert.ok(/three/.test(events[1].payload.text), 'the real number of searches is said');
  console.log('ok   answer within 2.5 s: silent, texts sent');
}

// 2. Several steps before the quiet ends: only the newest is spoken; a step is said once; lines never overlap.
{
  const { events, progress, audio } = scenario();
  sessions = 0;
  progress.say('screen');
  progress.say('research', 4);
  progress.say('research', 4);
  await runUntil(2400);
  progress.say('plan');
  await runUntil(2600);
  progress.say('draw', 'turbofan jet engine');
  await runUntil(20_000);
  const texts = events.filter((e) => e.name === 'progress').map((e) => e.payload.step);
  assert.deepEqual(texts, ['screen', 'research', 'plan', 'draw'], 'each step once');
  assert.equal(sessions, 2, 'two lines spoken: the newest waiting one at 2.5 s, then the next');
  const a = audio();
  assert.ok(a[0].t >= 2500, `first audio at ${a[0].t} ms, not before the quiet start ends`);
  // Rebuild playback as the overlay plays it (back to back on its own queue) and check the second line starts
  // after the first has been heard.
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
  console.log('ok   newest line only, once per step, one at a time');
}

// 3. The answer is ready near the end of a line (< 1.2 s left): the line plays out, no cut.
{
  const { events, progress, audio } = scenario();
  progress.say('plan');
  await runUntil(2500);
  // "Putting the explanation together." and its variants last about 2 s; first audio at 2.75 s.
  await runUntil(4100);
  let made = null;
  progress.makeWay().then(() => (made = now));
  await runUntil(10_000);
  const end = audio().reduce((t, e) => Math.max(t, e.t + 100) + seconds(e) * 1000, 0);
  assert.ok(!events.some((e) => e.name === 'progress-cut'), 'no cut');
  assert.ok(made !== null && Math.abs(made - end) <= 120, `answer may start at ${made} ms, line heard by ${Math.round(end)} ms`);
  console.log(`ok   short remainder plays out (answer at ${made} ms, line ends ${Math.round(end)} ms)`);
}

// 4. The answer is ready early in a line: a 150 ms fade, then the answer; no audio after the cut.
{
  const { events, progress, audio } = scenario();
  progress.say('draw', 'two-stage orbital rocket');
  await runUntil(3000);
  let made = null;
  progress.makeWay().then(() => (made = now));
  progress.say('plan');
  await runUntil(10_000);
  const cut = events.find((e) => e.name === 'progress-cut');
  assert.ok(cut && cut.payload.fadeMs === 150 && cut.t === 3000, 'cut with a 150 ms fade at once');
  assert.equal(made, 3150, 'the answer starts when the fade is over');
  assert.ok(audio().every((e) => e.t <= 3000), 'no progress audio after the cut');
  assert.ok(!events.some((e) => e.name === 'progress' && e.payload.step === 'plan'), 'nothing more is said after making way');
  console.log('ok   long remainder fades out in 150 ms');
}

// 5. holdFor keeps events in order behind the progress voice.
{
  const { progress } = scenario();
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
  assert.deepEqual(seen.map((s) => s[0]), ['asset', 'script', 'beats', 'script-end'], 'order kept');
  assert.equal(seen[0][1], 3000, 'events before the script are not held');
  assert.ok(seen.slice(1).every((s) => s[1] === 3150), 'the script and what follows wait for the fade');
  console.log('ok   events after the script wait, in order');
}

// 6. Subjects and line lengths.
assert.equal(shortSubject('cutaway of a turbofan jet engine, side view'), 'turbofan jet engine');
assert.equal(shortSubject('a two-stage orbital rocket, full side view'), 'two-stage orbital rocket');
assert.equal(shortSubject('the Transformer model architecture, encoder and decoder stacks'), 'Transformer model architecture');
assert.equal(shortSubject('V8 car engine, three-quarter cutaway'), 'V8 car engine');
for (let k = 0; k < 40; k++) {
  const { events, progress } = scenario();
  for (const [step, arg] of [['screen'], ['research', 4], ['paper'], ['video'], ['recall'], ['plan'], ['draw', 'turbofan jet engine']]) progress.say(step, arg);
  for (const e of events) assert.ok(e.payload.text.split(' ').length <= 9, `"${e.payload.text}" is over 9 words`);
}
console.log('ok   subjects shortened, every line at most 9 words');
console.log('progress ok');
process.exit(0);
