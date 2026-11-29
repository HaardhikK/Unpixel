// Offline check that each beat's visual starts with its sentence: the main-side speech timing
// (speak.mjs, with a stand-in speech service) feeds the overlay's audio clock and player on one
// virtual clock, with a picture that arrives late and a pause in the speech. Run: node scripts/timing-test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { register } from 'node:module';

const stub = (code) => 'data:text/javascript,' + encodeURIComponent(code);
const STUBS = {
  '/partners/gradium.mjs': stub('export const SAMPLE_RATE = 24000; export const MAX_SPEAK_CHARS = 1400; export const speak = (o) => globalThis.__speak(o);'),
  '/elements/picture.js': stub('export const createPicture = (o) => globalThis.__createPicture(o);'),
};
register(stub(`const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  const hit = Object.keys(STUBS).find((k) => spec.endsWith(k.slice(k.lastIndexOf('/'))) && spec.includes(k.split('/')[1]));
  return hit ? { url: STUBS[hit], shortCircuit: true } : next(spec, ctx);
}`));

// One virtual clock for everything: timers, frames, performance.now, Date.now and the audio context.
let now = 0;
let seq = 0;
const queue = [];
globalThis.setTimeout = (fn, ms = 0, ...args) => { const id = ++seq; queue.push({ t: now + Math.max(0, ms), id, fn: () => fn(...args) }); return id; };
globalThis.clearTimeout = (id) => { const i = queue.findIndex((e) => e.id === id); if (i >= 0) queue.splice(i, 1); };
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(now), 16 - (now % 16) || 16);
globalThis.cancelAnimationFrame = clearTimeout;
// Overlay modules read the reduced-motion setting when they load.
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true });
const EPOCH = 1_800_000_000_000;
Date.now = () => EPOCH + Math.round(now);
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

const LATENCY = 0.03;
const sources = [];
const progressSources = [];
globalThis.AudioContext = class {
  constructor() { this.t0 = now; this.state = 'running'; this.outputLatency = LATENCY; this.destination = {}; }
  get currentTime() { return Math.floor(((now - this.t0) / 1000) * 375) / 375; }
  resume() {}
  createBuffer(_c, length, rate) { const d = new Float32Array(length); return { duration: length / rate, getChannelData: () => d }; }
  createBufferSource() { const ctx = this; const s = { connect() {}, stop() {}, start(when) { s.wall = ctx.t0 + (when + LATENCY) * 1000; (globalThis.__progressAudio ? progressSources : sources).push(s); } }; return s; }
};

// Stand-in speech service, shaped like the measured one: first audio 250 ms after the text, then audio
// about 2.3x faster than real time in 80 ms frames; word timings trail the audio, the opening words come
// lumped in one span (split by character position, as the client does), and a hyphenated word comes
// back as two tokens.
const RATE = 24000;
const CPS = 15;
const LINE_PAUSE = 0.3;
const FIRST_AUDIO_MS = 250;
const FASTER = 2.3;
const WORDS_TRAIL_MS = 700;
const chunks = [];
let lineCount = 0;
globalThis.__speak = () => {
  const s = new EventEmitter();
  const texts = [];
  let chars = 0, resolve;
  s.done = new Promise((r) => (resolve = r));
  s.say = (text) => { texts.push({ text, line: lineCount++ }); chars += text.length; };
  Object.defineProperty(s, 'chars', { get: () => chars });
  s.end = () => {
    if (!texts.length) return resolve();
    const opened = now;
    const words = [];
    const lineStarts = [];
    let t = 0;
    for (const { text, line } of texts) {
      lineStarts.push({ line, at: t });
      const list = text.split(' ');
      const dur = text.length / CPS;
      for (const w of list) {
        const d = (dur * (w.length + 1)) / (text.length + 1);
        words.push({ text: w, start: t, stop: t + d });
        t += d;
      }
      t += LINE_PAUSE;
    }
    const total = t;
    const genAt = (sec) => opened + FIRST_AUDIO_MS + (sec / FASTER) * 1000;
    for (let a = 0, k = 0; a < total - 1e-9; k++) {
      const b = Math.min(total, a + (k ? 0.08 : 0.04));
      const starts = lineStarts.filter((l) => l.at >= a && l.at < b).map((l) => ({ line: l.line, offset: l.at - a }));
      const pcm = Buffer.alloc(Math.round((b - a) * RATE) * 2);
      setTimeout(() => { chunks.push(starts); s.emit('audio', pcm); }, genAt(a) - now);
      a = b;
    }
    let lumped = 0, size = 0;
    while (lumped < words.length && size + words[lumped].text.length <= 40) size += words[lumped++].text.length + 1;
    lumped = Math.max(1, lumped);
    const head = words.slice(0, lumped);
    const line = head.map((w) => w.text).join(' ');
    const span = head.at(-1).stop - head[0].start;
    const timings = [];
    for (const m of line.matchAll(/\S+/g)) timings.push({ at: genAt(0) + 1000, text: m[0], start: (span * m.index) / line.length });
    for (const w of words.slice(lumped)) {
      const at = Math.max(genAt(0) + 1000, genAt(w.stop) + WORDS_TRAIL_MS);
      const parts = w.text.includes('-') ? w.text.split('-') : [w.text];
      parts.forEach((p, i) => timings.push({ at, text: p, start: w.start + ((w.stop - w.start) * i) / parts.length }));
    }
    for (const { at, text, start } of timings) setTimeout(() => s.emit('word', { text, start }), at - now);
    setTimeout(resolve, Math.max(genAt(total), ...timings.map((x) => x.at)) + 20 - now);
  };
  return s;
};

// Stand-in picture: a loader until its SVG is set, which takes 50 ms; reveals are recorded.
const seen = [];
const mark = (key) => seen.push({ key, t: now });
globalThis.__createPicture = () => {
  let reveal = null;
  return {
    root: { classList: { add() {}, remove() {}, toggle() {} } },
    showLoader() {},
    setSvg: () => new Promise((r) => setTimeout(() => {
      reveal = { reveal: (m) => mark(`reveal:${m ?? 'picture'}`), revealAll() {} };
      r(reveal);
    }, 50)),
    fail() {}, stop() {},
    get reveal() { return reveal; },
  };
};
const card = {
  addTitle: (t) => mark(`text:${t}`), addPoint: (t) => mark(`text:${t}`), addTag: (t) => mark(`text:${t}`),
  addPicture: () => mark('placed:a1'), tighten() {}, finishTyping() {}, stop() {}, hasContent: () => true,
};
const stage = { plan() {}, card: () => card, addCard: () => card, pictureRoom: () => ({}), finishTyping() {} };

const { createSpeech } = await import('../src/main/pipeline/speak.mjs');
const { createProgress, holdFor } = await import('../src/main/pipeline/progress.mjs');
const { createAudio } = await import('../src/overlay/audio.js');
const { createPlayer } = await import('../src/overlay/player.js');

// Stand-in for the progress voice's speech sessions: same pace as above, its own audio, and it stops on abort.
const progressChunks = [];
const progressSpeak = ({ signal }) => {
  const s = new EventEmitter();
  let text = '';
  const timers = [];
  s.done = new Promise((resolve, reject) => {
    s.end = () => {
      const total = text.length / CPS;
      for (let a = 0; a < total; a += 0.08) {
        const pcm = Buffer.alloc(Math.round(Math.min(0.08, total - a) * RATE) * 2);
        timers.push(setTimeout(() => s.emit('audio', pcm), FIRST_AUDIO_MS + (a / FASTER) * 1000));
      }
      timers.push(setTimeout(resolve, FIRST_AUDIO_MS + (total / FASTER) * 1000 + 10));
    };
    signal.addEventListener('abort', () => { timers.forEach(clearTimeout); reject(signal.reason); }, { once: true });
  });
  s.done.catch(() => {});
  s.say = (t) => { text += t; };
  return s;
};

const BEATS = [
  { say: 'A jet engine is a machine that pulls air in and pushes it out much faster.', show: { type: 'title', card: 'c1', text: 'Jet engines' } },
  { say: 'It works in four steps: suck, squeeze, bang and blow.', show: { type: 'point', card: 'c1', head: 'Suck, squeeze, bang, blow' } },
  { say: 'Here is a cut-away drawing of a turbofan, like the one in an F-35 fighter.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
  { say: 'At the front, the big fan pulls in a huge mass of air.', show: { type: 'reveal', asset: 'a1', match: 'fan' } },
  { say: 'Behind it, the compressor squeezes that air to a fraction of its size.', show: { type: 'reveal', asset: 'a1', match: 'compressor' } },
  { say: 'In the combustor, fuel burns in the squeezed air and the gas expands.', show: { type: 'reveal', asset: 'a1', match: 'combustor' } },
  { say: 'The hot gas spins the turbine, which drives the fan and compressor on one shaft.', show: { type: 'reveal', asset: 'a1', match: 'turbine' } },
  { say: 'What leaves the nozzle is fast, hot gas, and that push is the thrust.', show: { type: 'point', card: 'c1', head: 'Thrust is fast, hot gas' } },
  { say: 'That is why jet engines are so loud.', show: { type: 'tag', card: 'c1', text: 'loud' } },
];
const keyOf = (b) => (b.show.type === 'picture' ? 'placed:a1' : b.show.type === 'reveal' ? `reveal:${b.show.match}` : `text:${b.show.text || b.show.head}`);
const ASSET_AT = 20_000;
const PAUSE_AT = 36_000;

// The overlay side, wired as app.js wires it.
const audio = createAudio();
let player = null;
const overlay = {
  script: ({ script }) => {
    player = createPlayer({ script, stage, pen: null, assets: new Map(), onEnd: () => mark('end'), onSpeechDone() {} });
    if (audio.queued > 0 && audio.running) player.useAudio(audio);
    else setTimeout(() => player.startSelf(), 1500);
  },
  beats: ({ from, beats }) => player.addBeats(from, beats),
  'script-end': ({ followups }) => player.scriptEnded(followups),
  asset: (asset) => player.assetArrived(asset),
  audio: ({ pcm, sampleRate }) => { audio.enqueue(pcm, sampleRate); if (!player.usingAudio && audio.running) player.useAudio(audio); },
  beat: ({ index, at }) => player.beat(index, at),
  words: () => {},
  'audio-end': () => player.audioEnded(),
};
const toOverlay = (name, payload) => setTimeout(() => overlay[name](payload), 4);

// The main side, as answer.mjs and ask.mjs drive it: a script that is still being written, a slow
// writer, a picture well after its beats, and later beats after the speech has run dry.
// Before the answer, a progress line is being spoken (on its own queue in the overlay) when the first beats
// are ready at T: it is heard to its end and the answer follows after a breath, as ask.mjs does it through holdFor.
const T = 3000;
const voiceOver = createAudio();
const progressLog = [];
overlay.progress = () => { progressLog.shownAt ??= now; };
overlay['progress-audio'] = ({ pcm, sampleRate }) => { progressLog.push({ t: now }); globalThis.__progressAudio = true; voiceOver.enqueue(pcm, sampleRate); globalThis.__progressAudio = false; };
overlay['progress-cut'] = ({ fadeMs }) => { progressLog.cut = now; setTimeout(() => voiceOver.stop(), fadeMs); };
const progress = createProgress({ emit: toOverlay, speak: progressSpeak });
const first = globalThis.__speak();
let speech = null;
const out = holdFor(progress, (name, payload) => {
  toOverlay(name, payload);
  if (name === 'script') {
    progressLog.answerAt = now;
    speech = createSpeech({ emit: toOverlay, signal: new AbortController().signal, trace() {}, first });
    speech.done.then(() => toOverlay('audio-end', {}));
    payload.script.beats.forEach((b) => speech.say(b.say));
  } else if (name === 'beats') payload.beats.forEach((b) => speech.say(b.say));
  else if (name === 'script-end') speech.end();
});
const later = (ms, fn) => setTimeout(fn, ms);
later(0, () => progress.say('research', 3));
later(T, () => out('script', { script: { id: 's', cards: [{ id: 'c1', label: 'jet' }], assets: [{ id: 'a1', kind: 'drawing' }], beats: BEATS.slice(0, 2), partial: true } }));
later(T + 800, () => out('beats', { from: 2, beats: BEATS.slice(2, 5) }));
later(T + 1600, () => out('beats', { from: 5, beats: BEATS.slice(5, 7) }));
later(ASSET_AT, () => out('asset', { id: 'a1', status: 'ready', svg: '<svg/>' }));
later(PAUSE_AT, () => { out('beats', { from: 7, beats: BEATS.slice(7) }); out('script-end', { followups: [] }); });

await runUntil(80_000);

assert.equal(chunks.length, sources.length, 'every chunk was scheduled');
const voice = new Map();
chunks.forEach((starts, k) => starts.forEach(({ line, offset }) => voice.set(line, sources[k].wall + offset * 1000)));
const assetShown = ASSET_AT + 4 + 50;
const rows = BEATS.map((b, i) => {
  const key = keyOf(b);
  const hit = seen.find((s) => s.key === key);
  const due = b.show.type === 'reveal' ? Math.max(voice.get(i), assetShown) : voice.get(i);
  return { i, key, voice: Math.round(voice.get(i)), shown: hit ? Math.round(hit.t) : null, off: hit ? Math.round(hit.t - due) : null };
});
console.table(rows);
const picture = seen.find((s) => s.key === 'reveal:picture');
assert.ok(picture && picture.t >= ASSET_AT && picture.t - assetShown < 150, 'the late picture is shown as soon as it is set');
for (const r of rows) {
  assert.notEqual(r.shown, null, `beat ${r.i} was shown`);
  assert.ok(r.shown >= voice.get(r.i) - 100, `beat ${r.i} (${r.key}) is shown ${voice.get(r.i) - r.shown} ms before its sentence`);
  assert.ok(Math.abs(r.off) <= 150, `beat ${r.i} (${r.key}) is ${r.off} ms off its sentence`);
}
assert.ok(seen.some((s) => s.key === 'end'), 'the answer ends');

// The progress line: spoken after the quiet start, its text shown with its first audio; the answer was ready at T,
// in the middle of the line, and the line is heard to its end: no cut, and the answer's first audio is heard at
// least 250 ms after the line's last.
const lineEnd = progressSources.reduce((t, s) => Math.max(t, s.wall + s.buffer.duration * 1000), 0);
assert.ok(progressLog.length && progressLog[0].t >= 2500, 'a progress line was spoken, not before 2.5 s');
assert.equal(progressLog.shownAt, progressLog[0].t, `the line's text is shown with its first audio (${progressLog.shownAt} ms, audio ${progressLog[0].t} ms)`);
assert.equal(progressLog.cut, undefined, 'the progress line is not cut');
assert.ok(lineEnd > T + 500, `the line was still playing when the answer was ready (ends ${Math.round(lineEnd)} ms)`);
assert.ok(progressLog.answerAt - lineEnd >= 250 - 4 - LATENCY * 1000 - 5 && progressLog.answerAt - lineEnd <= 300, `the script is sent ${Math.round(progressLog.answerAt - lineEnd)} ms after the line is heard to its end (250 ms after main expects it; the overlay hears it 4 ms + output latency later)`);
assert.ok(sources[0].wall - lineEnd >= 250 && sources[0].wall - lineEnd <= 250 + FIRST_AUDIO_MS + 150, `the answer (script sent 250 ms after the line, then its own time to first audio) is first heard ${Math.round(sources[0].wall - lineEnd)} ms after the line ends (${Math.round(sources[0].wall)} ms vs ${Math.round(lineEnd)} ms)`);
assert.ok(progressSources.length > 0, 'the progress line played on its own queue');
console.log(`progress ok: speech asked at 2500 ms, first audio and text at ${progressLog[0].t} ms (time to first audio ${progressLog[0].t - 2500 - 4} ms), line heard to ${Math.round(lineEnd)} ms, answer ready at ${T} ms, script at ${Math.round(progressLog.answerAt)} ms, heard from ${Math.round(sources[0].wall)} ms (+${Math.round(sources[0].wall - lineEnd)} ms)`);
console.log('timing ok: every visual within 150 ms of its sentence');
