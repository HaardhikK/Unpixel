// Offline check of answer.mjs / ask.mjs with recorded partner replies (no network, no keys used): what a
// picture request refers to, figures never drawn as photos, step-by-step reveals on a drawing, and the spoken
// progress lines around a real answer. Run: node scripts/pipeline-test.mjs
import './fixtures/keys.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

// Nothing in this test may reach the network.
const netCalls = [];
globalThis.fetch = async (url) => { netCalls.push(String(url)); throw new Error('network is off in this test'); };
const stub = (code) => 'data:text/javascript,' + encodeURIComponent(code);
const S = 'globalThis.__stub';
const STUBS = {
  '/partners/gemini.mjs': stub(`export const mimeOf = (b) => (b?.[0] === 0x89 ? 'image/png' : b?.[0] === 0xff ? 'image/jpeg' : null);
export const imagePart = (b) => ({ inlineData: { mimeType: mimeOf(b) ?? 'image/jpeg', data: '' }, bytes: b });
export const decide = (...a) => ${S}.decide(...a);
export async function* streamJson(o) { const s = JSON.stringify(await ${S}.json(o)); for (let i = 0; i < s.length; i += 160) yield s.slice(i, i + 160); }
export const generateJson = (o) => ${S}.json(o);
export const generateImage = async () => { throw new Error('offline'); };`),
  '/partners/tavily.mjs': stub(`export const research = (...a) => ${S}.research(...a); export const findImages = async () => [];`),
  '/partners/espresso.mjs': stub(`export const draw = (a) => ${S}.draw(a);`),
  '/partners/gradium.mjs': stub(`export const SAMPLE_RATE = 24000; export const MAX_SPEAK_CHARS = 1400; export const speak = (o) => ${S}.speak(o); export const listen = () => { throw new Error('offline'); };`),
  '/pipeline/reference.mjs': stub(`export const findReference = (...a) => ${S}.reference(...a);`),
  '/main/crop.mjs': stub(`export const cropFrame = (...a) => ${S}.crop(...a);`),
  '/pipeline/layers.mjs': stub(`export const decideLayers = (...a) => ${S}.decideLayers(...a); export const makeLayers = (...a) => ${S}.makeLayers(...a);`),
  '/pipeline/youtube.mjs': stub(`export const describeVideo = (...a) => ${S}.describeVideo(...a);`),
};
register(stub(`const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  const r = await next(spec, ctx);
  const hit = Object.keys(STUBS).find((k) => r.url.endsWith(k));
  return hit ? { url: STUBS[hit], shortCircuit: true } : r;
}`));

const FRAME = readFileSync(new URL('./fixtures/frame.jpg', import.meta.url));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const textOf = (o) => o.parts.map((p) => p.text ?? '').join('\n');

// One scenario's recorded replies; every call is logged.
function scenario(over = {}) {
  const log = { json: [], draw: [], research: [], reference: [], decide: [], layers: [], drawsDone: 0, lastDrawAt: 0, sessions: [], live: 0, speaking: 0 };
  const parts = over.parts ?? ['nozzle', 'combustion chamber', 'turbopump', 'fuel tank', 'oxidizer tank', 'interstage', 'payload fairing'];
  const svg = (labels) => `<svg viewBox="0 0 100 100">${parts.map((n, i) => `<g data-component-id="${i + 1}">${labels ? `<!-- ${n} -->` : ''}<path d="M${i * 10} ${i * 5} L${i * 10 + 8} ${i * 5 + 30}"/></g>`).join('')}</svg>`;
  globalThis.__stub = {
    decide: async (input, questions) => {
      log.decide.push(Object.keys(questions));
      const out = {};
      for (const [k, q] of Object.entries(questions)) {
        if (k === 'intent') out[k] = { choice: over.intent ?? 'explain', confidence: 0.9 };
        else if (k === 'form') out[k] = { choice: 'object', confidence: 0.9 };
        else if (k === 'difficulty') out[k] = { choice: 'easy', confidence: 0.9 };
        else if (k === 'screen') out[k] = { noul: over.screen ?? 0.1 };
        else if (k === 'physical') out[k] = { noul: over.physical ? 0.9 : 0.1 };
        else if (k.startsWith('real_')) out[k] = { noul: (over.abstract ?? []).some((w) => q.instructions.includes(w)) ? 0.05 : 0.95 };
        else out[k] = { noul: 0.9, confidence: 0.9 };
      }
      return out;
    },
    json: async (o) => {
      const p = o.schema.properties;
      const entry = { kind: p.beats ? 'plan' : p.fromScreen ? 'drawPlan' : p.figure ? 'identify' : p.drawing ? 'draft' : 'other', text: textOf(o) };
      log.json.push(entry);
      if (entry.kind === 'plan') { await sleep(over.planMs ?? 0); return over.plan(entry.text); }
      if (entry.kind === 'drawPlan') return over.drawPlan(entry.text);
      if (entry.kind === 'identify') {
        await sleep(over.identifyMs ?? 0);
        log.identifyDone = Date.now();
      }
      if (entry.kind === 'identify') return over.identify ?? { subject: '', figure: { present: false, kind: 'none', what: '', box: { x0: 0, y0: 0, x1: 1, y1: 1 }, whole: true, labels: [] } };
      if (entry.kind === 'draft') return over.draft ?? { drawing: false, request: '' };
      return {};
    },
    research: async (q, opts) => { log.research.push({ q, ...opts, signal: undefined, at: Date.now() }); return over.passages ?? []; },
    reference: async (subject, opts) => { log.reference.push({ subject, figure: !!opts?.figure }); return over.reference === null ? null : { image: PNG, source: 'recorded' }; },
    crop: async () => PNG,
    draw: async (a) => {
      log.draw.push({ request: a.request, labels: a.labels, photo: a.photo, image: !!a.image, imageIsFrame: a.image === FRAME, signal: a.signal });
      await sleep(over.drawMs ?? 5);
      log.drawsDone++;
      log.lastDrawAt = Date.now();
      return { svg: svg(a.labels), ...(a.photo && { png: PNG }), ms: 5, cached: false };
    },
    decideLayers: async (a) => { log.layers.push({ decide: a.request, png: Buffer.isBuffer(a.png), at: Date.now() }); return over.layers ?? { interior: false, explode: false, axis: null }; },
    makeLayers: async (a) => {
      log.layers.push({ make: a.request, at: Date.now(), drawsInFlight: log.draw.length - log.drawsDone, want: a.want, signal: a.signal });
      await sleep(30);
      a.onLayer({ layer: 'interior', status: 'ready', svg: '<svg viewBox="0 0 120 100"/>', png: PNG, pngViewBox: '0 0 120 100', parts: ['crankshaft', 'piston'], ms: 30 });
      a.onLayer({ layer: 'exploded', status: 'failed', ms: 30, reason: 'wrong_view', detail: 'not exploded' });
      return [];
    },
    describeVideo: async (a) => {
      log.video = { url: a.url, at: Date.now() };
      await sleep(over.videoMs ?? 0);
      if (!over.video) throw new Error('no description');
      log.videoAt = Date.now();
      return over.video;
    },
    // Speech sessions: when each was opened, how many are speaking at once; `speechFails` makes them fail.
    speak: () => {
      const s = new EventEmitter();
      let text = '';
      log.sessions.push(Date.now());
      s.say = (t) => {
        if (!text) log.speaking = Math.max(log.speaking, ++log.live);
        text += t;
      };
      s.done = new Promise((resolve, reject) => {
        s.end = () => {
          if (!text) return resolve();
          if (over.speechFails) return setTimeout(() => { log.live--; reject(new Error('speech service closed')); }, 20);
          const live = resolve;
          resolve = () => { log.live--; live(); };
          const n = Math.max(1, Math.round(text.length / 15 / 0.08));
          let k = 0;
          const tick = () => {
            if (k++ >= Math.min(n, 30)) return resolve();
            s.emit('audio', Buffer.alloc(3840));
            setTimeout(tick, 10);
          };
          setTimeout(tick, 30);
        };
      });
      Object.defineProperty(s, 'chars', { get: () => text.length });
      return s;
    },
  };
  return log;
}

const { answer } = await import('../src/main/pipeline/answer.mjs');
const { ask } = await import('../src/main/pipeline/ask.mjs');
const { isDrawOnly, isNameless } = await import('../src/main/pipeline/route.mjs');

async function run(input, lateSignal) {
  const events = [];
  const emit = (name, payload) => events.push({ name, payload, t: Date.now() });
  const lateEvents = [];
  const steps = [];
  const result = await answer(input, emit, { trace: (...r) => steps.push(r), progress: (step, arg) => events.push({ name: 'progress-step', payload: { step, arg } }),
    late: { emit: (name, payload) => lateEvents.push({ name, payload, t: Date.now() }), signal: lateSignal } });
  return { events, lateEvents, result, steps, script: events.find((e) => e.name === 'script')?.payload.script };
}
const allBeats = (events) => events.filter((e) => e.name === 'script' || e.name === 'beats').flatMap((e) => (e.name === 'script' ? e.payload.script.beats : e.payload.beats));
const pictureOnlyOk = (script, what) => {
  assert.equal(script.kind, 'picture', `${what}: picture-only answer`);
  assert.equal(script.cards.length, 1, `${what}: one card`);
  assert.equal(script.assets.length, 1, `${what}: one picture`);
  assert.deepEqual(script.beats.map((b) => b.show?.type), ['picture'], `${what}: one sentence with the picture, no title, points, charts or photos`);
};

// Wording.
for (const t of ['generate a 3D model of it', 'make me an interactive diagram of this', 'show me what this looks like', 'draw me a model of that', 'make me a 3d model of this']) {
  assert.ok(isDrawOnly(t), `"${t}" is draw-only`);
  assert.ok(isNameless(t), `"${t}" names no thing`);
}
for (const t of ['explain how a rocket works and show me a model', 'what is inside a jet engine?']) assert.ok(!isDrawOnly(t), `"${t}" is an explanation`);
assert.ok(!isNameless('draw a V8 car engine'), 'a named thing is not nameless');
console.log('ok   draw-only and nameless wording');

const DRAWING = (subject, request) => ({ subject, kind: 'drawing', request, fromScreen: false, inside: true });

// 3a. A PDF attached: "a 3D model of this" means the paper's subject.
{
  const log = scenario({ intent: 'draw', physical: true, screen: 0.9, drawPlan: () => DRAWING('RS-25 rocket engine', 'RS-25 rocket engine, three-quarter cutaway') });
  const { script, events } = await run({ text: 'make me a 3D model of this', frame: FRAME, title: 'RS-25 Space Shuttle Main Engine.pdf', sourcePart: { inlineData: { mimeType: 'application/pdf', data: '' } } });
  const asked = log.json.find((j) => j.kind === 'drawPlan').text;
  assert.match(asked, /means: RS-25 Space Shuttle Main Engine \(from the attached source\)/, 'the PDF title is what "this" means');
  pictureOnlyOk(script, 'PDF');
  assert.equal(script.assets[0].request, 'RS-25 rocket engine, three-quarter cutaway');
  assert.ok(log.reference.some((r) => r.subject === 'RS-25 rocket engine, three-quarter cutaway' && !r.figure), 'drawn from a reference picture');
  assert.ok(log.draw.some((d) => d.photo && d.image) && log.draw.some((d) => d.labels && !d.photo), 'shaded picture, then its labels');
  assert.equal(log.research.length, 0, 'no research for a picture request');
  const steps = events.filter((e) => e.name === 'progress-step').map((e) => e.payload.step);
  assert.deepEqual(steps, ['paper', 'draw'], 'progress: reading the paper, then drawing');
  assert.ok(events.findIndex((e) => e.name === 'asset') < events.findIndex((e) => e.name === 'script'), 'the sentence waits for the picture');
  console.log('ok   3D model of this, PDF attached -> its subject, picture only');
}

// 3b. A video page whose title does not name the thing: nothing on screen fits, no earlier answer -> a search for the title.
{
  const passages = [{ title: 'How it works: the V8 engine', url: 'https://example.org/v8', text: 'This video takes apart a V8 car engine: cylinders, crankshaft, camshafts, pistons.' }];
  const log = scenario({ intent: 'draw', physical: true, screen: 0.8, passages, drawPlan: (t) => (/V8 car engine/.test(t) ? DRAWING('V8 car engine', 'V8 car engine, three-quarter cutaway') : DRAWING('engine', 'an engine')) });
  const { script, events } = await run({ text: 'generate a 3D model of it', frame: FRAME, title: 'How it works - YouTube - Google Chrome' });
  assert.deepEqual(log.research.map((r) => r.q), ['How it works'], 'the window title is searched');
  assert.match(log.json.find((j) => j.kind === 'drawPlan').text, /V8 car engine/, 'the search tells the planner what the video is about');
  pictureOnlyOk(script, 'video');
  assert.equal(script.assets[0].request, 'V8 car engine, three-quarter cutaway');
  assert.ok(events.some((e) => e.name === 'progress-step' && e.payload.step === 'research'), 'progress: searching');
  console.log('ok   3D model of it on "How it works - YouTube" -> title search -> V8 engine');
}

// 3c. A bare follow-up after a jet-engine answer; the planner's chart is turned back into a drawing.
{
  const log = scenario({ intent: 'draw', physical: true, drawPlan: () => ({ subject: 'turbofan jet engine', kind: 'chart', request: 'flowchart of a jet engine: intake -> compressor -> burner -> turbine', fromScreen: false, inside: true }) });
  const previous = { subject: 'turbofan jet engine', request: 'cutaway of a turbofan jet engine, side view', figure: false, at: Date.now() - 20_000 };
  const { script } = await run({ text: 'make a 3d model of it', previous });
  assert.match(log.json.find((j) => j.kind === 'drawPlan').text, /means: turbofan jet engine \(from the previous answer\)/, '"it" is the previous answer');
  pictureOnlyOk(script, 'follow-up');
  assert.equal(script.assets[0].kind, 'drawing', 'never a flowchart for a model of a real thing');
  assert.equal(script.assets[0].request, 'turbofan jet engine, three-quarter view');
  assert.ok(!log.draw.some((d) => /flowchart/.test(d.request)), 'no flowchart sent to F13');
  console.log('ok   bare follow-up -> previous subject, drawing not chart');
}

const TRANSFORMER_PLAN = (extra = []) => () => ({
  topic: 'The Transformer', cards: [{ id: 'c1', label: 'transformer' }],
  assets: [{ id: 'a1', request: 'the Transformer model architecture', labels: true, photo: false, kind: 'figure', screen: true }, ...extra],
  beats: [
    { say: 'The Transformer reads a whole sentence at once instead of word by word.', show: { type: 'title', card: 'c1', text: 'The Transformer' } },
    { say: 'Here is the architecture from the paper.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
    { say: 'Words enter at the bottom as embeddings.', show: { type: 'reveal', asset: 'a1', match: 'input embedding' } },
    { say: 'The encoder lets every word look at every other word.', show: { type: 'reveal', asset: 'a1', match: 'multi-head attention' } },
    { say: 'The decoder writes the output one word at a time.', show: { type: 'reveal', asset: 'a1', match: 'masked multi-head attention' } },
    { say: 'A signal flows from the inputs to the output.', show: { type: 'flow', asset: 'a1' } },
    { say: 'Attention is the one idea to remember.', show: null },
  ],
  followups: ['a', 'b', 'c'], sources: [],
});
const FIGURE_PARTS = ['input embedding', 'positional encoding', 'multi-head attention', 'add & norm', 'feed forward', 'masked multi-head attention', 'linear', 'softmax'];

// 4a. The paper's figure on screen: cut out and redrawn as a labelled vector; nothing abstract becomes a photo.
{
  const identify = { subject: 'Transformer architecture', figure: { present: true, kind: 'diagram', what: 'the Transformer model architecture', box: { x0: 0.3, y0: 0.1, x1: 0.7, y1: 0.6 }, whole: true, labels: ['Multi-Head Attention', 'Feed Forward'] } };
  const extra = [
    { id: 'a2', request: 'the Transformer model architecture, encoder and decoder stacks', labels: false, photo: true, kind: 'figure', screen: false },
    { id: 'a3', request: 'a glass and metal Transformer neural network model', labels: false, photo: true, kind: 'drawing', screen: false },
  ];
  const log = scenario({ screen: 0.9, identify, parts: FIGURE_PARTS, abstract: ['Transformer'], plan: TRANSFORMER_PLAN(extra) });
  const { script, result } = await run({ text: 'explain this to me in simple terms', frame: FRAME, title: 'attention is all u need.pdf - Google Chrome' });
  assert.ok(log.draw.length > 0 && log.draw.every((d) => !d.photo), `no F13 photo for an abstract subject (${log.draw.map((d) => `${d.request}${d.photo ? ' PHOTO' : ''}`).join('; ')})`);
  assert.ok(log.draw.some((d) => d.request === 'the Transformer model architecture' && d.labels && d.image), 'the screen figure is redrawn with labels from its crop');
  const a1 = result.script.assets.find((a) => a.id === 'a1');
  assert.ok(a1.figure && a1.screen && !a1.photo, 'a1 is a figure from the screen');
  assert.ok(!result.script.assets.find((a) => a.id === 'a2')?.photo, 'a figure asked for as a photo card is never a photo (here dropped: one figure per answer)');
  const photos = result.script.assets.filter((a) => a.photo).map((a) => a.id);
  assert.ok(!result.script.beats.some((b) => photos.includes(b.show?.asset)), 'no photo card of an abstract thing is shown');
  const reveals = result.script.beats.filter((b) => b.show?.type === 'reveal').map((b) => b.show.match);
  assert.ok(reveals.every((m) => FIGURE_PARTS.includes(m)), `reveals name figure parts: ${reveals.join(', ')}`);
  assert.ok(script, 'answer spoken');
  console.log('ok   paper figure on screen -> labelled redraw, no photos');
}

// 4b. No figure on screen, a published one on the web: its picture is the reference, labels on, photo off.
// 4c. No figure anywhere: a flowchart of the named blocks.
for (const found of [true, false]) {
  const plan = () => ({ ...TRANSFORMER_PLAN()(), assets: [{ id: 'a1', request: 'the Transformer model architecture: input embedding -> encoder self-attention -> decoder cross-attention -> output probabilities', labels: false, photo: true, kind: 'figure', screen: false }] });
  const log = scenario({ parts: FIGURE_PARTS, plan, reference: found ? undefined : null });
  await run({ text: 'explain the Transformer architecture' });
  assert.deepEqual(log.reference.filter((r) => r.figure).map((r) => r.subject), ['the Transformer model architecture'], 'the web figure is looked up by the structure name');
  const d = log.draw[0];
  assert.ok(d && d.labels && !d.photo, 'labelled vector, never a photo');
  if (found) assert.ok(d.image && d.request.startsWith('the Transformer model architecture:'), 'redrawn from the web figure');
  else assert.equal(d.request, 'flowchart of the Transformer model architecture: input embedding -> encoder self-attention -> decoder cross-attention -> output probabilities', 'flowchart of its blocks');
  console.log(`ok   no screen figure, ${found ? 'web figure -> labelled redraw' : 'none on the web -> flowchart of the blocks'}`);
}

// 5. Step by step on a rocket: picture first, one reveal per part (more than three kept), real part names.
const ROCKET_PARTS = ['first stage engines', 'first stage fuel tank', 'interstage', 'second stage engine', 'payload', 'payload fairing', 'landing legs'];
const ROCKET_PLAN = () => ({
  topic: 'How a rocket works', cards: [{ id: 'c1', label: 'rocket' }],
  assets: [{ id: 'a1', request: 'a two-stage orbital rocket, full side view', labels: true, photo: false, kind: 'drawing', screen: false }],
  beats: [
    { say: 'A rocket flies by throwing hot gas down very fast.', show: { type: 'title', card: 'c1', text: 'How a rocket works' } },
    { say: 'Here is a two-stage rocket, from the ground up.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
    { say: 'At the bottom, the engines burn fuel and push the rocket up.', show: { type: 'reveal', asset: 'a1', match: 'engines' } },
    { say: 'Above them, the first stage tank feeds those engines.', show: { type: 'reveal', asset: 'a1', match: 'fuel tank' } },
    { say: 'The interstage joins the two stages and lets them separate.', show: { type: 'reveal', asset: 'a1', match: 'interstage' } },
    { say: 'The second stage engine takes over high up.', show: { type: 'reveal', asset: 'a1', match: 'second stage engine' } },
    { say: 'At the top, the payload rides inside the fairing.', show: { type: 'reveal', asset: 'a1', match: 'payload fairing' } },
    { say: 'Together, each stage lifts the next until the payload reaches orbit.', show: null },
  ],
  followups: ['a', 'b', 'c'], sources: [],
});
{
  scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, draft: { drawing: true, request: 'a two-stage orbital rocket, full side view' } });
  const { events, result } = await run({ text: 'explain how a rocket works' });
  const beats = allBeats(events);
  const pic = beats.findIndex((b) => b.show?.type === 'picture');
  const reveals = beats.map((b, i) => [b, i]).filter(([b]) => b.show?.type === 'reveal');
  assert.ok(pic >= 0 && reveals.every(([, i]) => i > pic), 'the picture comes before its reveals');
  assert.equal(reveals.length, 5, `all five part reveals kept (${reveals.length})`);
  assert.ok(reveals.every(([b]) => ROCKET_PARTS.includes(b.show.match)), `reveals use real part names: ${reveals.map(([b]) => b.show.match).join(', ')}`);
  assert.equal(beats.at(-1).show, null, 'ends with a whole-object wrap-up');
  assert.ok(!result.script.beats.some((b) => b.show?.type === 'point' && /engine|tank|stage|payload/i.test(b.show.head)), 'no reveal turned into a card point');
  console.log('ok   step by step: picture, 5 part reveals with real names, wrap-up');
}

// Layers: decided once the main drawing passed its check, made only after every answer picture is done,
// reported on the late channel, kept on the picture's result, saved in the note, replayed inside `asset`.
{
  const photoPlan = () => {
    const p = ROCKET_PLAN();
    p.assets.push({ id: 'a2', request: 'rocket engine nozzle, side view', labels: false, photo: true, kind: 'drawing', screen: false });
    p.beats.splice(7, 0, { say: 'The nozzle shapes the exhaust into a fast jet.', show: { type: 'photo', asset: 'a2', caption: 'nozzle' } });
    return p;
  };
  const log = scenario({ physical: true, parts: ROCKET_PARTS, plan: photoPlan, drawMs: 60, layers: { interior: true, explode: true, axis: 'vertical' } });
  const late = new AbortController();
  const { lateEvents, result } = await run({ text: 'explain how a rocket works' }, late.signal);
  await result.layersDone;
  const decided = log.layers.filter((l) => l.decide);
  const made = log.layers.find((l) => l.make);
  assert.equal(decided.length, 1, 'layers decided once, for the main drawing only (not the photo card)');
  assert.ok(decided[0].decide === 'a two-stage orbital rocket, full side view' && decided[0].png, 'decided from the drawing and its shaded picture');
  assert.ok(made && made.drawsInFlight === 0, `layers made only once no answer picture is with F13 (${made?.drawsInFlight} in flight)`);
  assert.equal(made.signal, late.signal, 'made with the signal that the next question aborts');
  const ready = lateEvents.find((e) => e.name === 'asset-layer' && e.payload.status === 'ready');
  assert.ok(ready && ready.payload.id === 'a1' && ready.payload.layer === 'interior' && ready.payload.png.startsWith('data:image/png;base64,') && ready.payload.pngViewBox === '0 0 120 100' && ready.payload.parts.length === 2, 'asset-layer ready with picture, viewBox and parts');
  assert.ok(lateEvents.some((e) => e.name === 'asset-layer' && e.payload.status === 'failed' && e.payload.layer === 'exploded' && !e.payload.svg), 'a failed layer is reported without a picture');
  const a1 = result.assets.find((a) => a.id === 'a1');
  assert.ok(a1.layers?.interior && !a1.layers.exploded, 'the ready layer is kept on the picture');
  const { toNote } = await import('../src/main/store/note.mjs');
  const { note, files } = toNote({ id: 'rocket-1', script: result.script, assets: result.assets });
  const pic = note.pictures.find((p) => p.asset === 'a1');
  assert.deepEqual(pic.layers, { interior: { pngViewBox: '0 0 120 100', parts: ['crankshaft', 'piston'] } }, 'the note keeps the layer');
  assert.ok(files['a1.interior']?.svg && Buffer.isBuffer(files['a1.interior'].png), 'its pictures are saved as files');
  const { replay } = await import('../src/main/pipeline/ask.mjs');
  const replayed = [];
  await replay({ script: result.script, pictures: [{ ...pic, svg: '<svg/>', png: null, status: 'ready', layers: { interior: { ...pic.layers.interior, svg: '<svg/>', png: 'data:image/png;base64,AA' } } }], speechDone: Promise.resolve() },
    (name, payload) => replayed.push({ name, payload }));
  assert.ok(replayed.find((e) => e.name === 'asset' && e.payload.id === 'a1')?.payload.layers?.interior?.svg, 'a replay sends the layers inside asset');
  console.log('ok   layers: decided, made after the answer pictures, emitted, kept, saved, replayed');
}
{
  const log = scenario({ intent: 'draw', physical: true, layers: { interior: true, explode: false, axis: null }, drawPlan: () => DRAWING('turbofan jet engine', 'cutaway of a turbofan jet engine, side view') });
  const { result, lateEvents } = await run({ text: 'make a 3d model of it', previous: { subject: 'turbofan jet engine', request: '', at: Date.now() } });
  await result.layersDone;
  assert.ok(log.layers.some((l) => l.make) && lateEvents.some((e) => e.name === 'asset-layer'), 'a picture-only answer gets layers too');
  console.log('ok   layers for "a 3D model of it"');
}
{
  const log = scenario({ layers: { interior: true, explode: true }, parts: FIGURE_PARTS, plan: () => ({ ...TRANSFORMER_PLAN()(), assets: [{ id: 'a1', request: 'the Transformer model architecture: a -> b', labels: true, photo: false, kind: 'figure', screen: false }] }) });
  await run({ text: 'explain the Transformer architecture' });
  assert.equal(log.layers.length, 0, 'no layers for a figure');
  console.log('ok   no layers for a figure');
}

// YouTube: an explanation never waits for the video description; a nameless picture request uses its main object.
const VIDEO = { fileData: { fileUri: 'https://www.youtube.com/watch?v=abcdefghijk' } };
{
  const log = scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, videoMs: 6000, video: { topic: 'How a V8 engine works', mainObject: 'V8 car engine', summary: 's', keyPoints: [] } });
  const { events } = await run({ text: 'explain this', frame: FRAME, title: 'How it works', sourcePart: VIDEO });
  const script = events.find((e) => e.name === 'script');
  assert.equal(log.video.url, VIDEO.fileData.fileUri, 'the video is described on the side');
  assert.ok(!log.videoAt || script.t < log.videoAt, 'the explanation does not wait for the description');
  assert.equal(log.research[0]?.subject, 'How it works', 'research uses the video title');
  assert.ok(events.some((e) => e.name === 'progress-step' && e.payload.step === 'video'), 'progress: watching the video');
  console.log('ok   video explanation: described on the side, not waited for; title is the research subject');
}
{
  const log = scenario({ intent: 'draw', physical: true, videoMs: 300, video: { topic: 'How a V8 engine works', mainObject: 'V8 car engine', summary: 's', keyPoints: [] },
    drawPlan: (t) => (/means: V8 car engine/.test(t) ? DRAWING('V8 car engine', 'V8 car engine, three-quarter cutaway') : DRAWING('engine', 'an engine')) });
  const { script } = await run({ text: 'generate a 3D model of it', frame: FRAME, title: 'How it works', sourcePart: VIDEO });
  assert.match(log.json.find((j) => j.kind === 'drawPlan').text, /means: V8 car engine \(from the video, as Gemini watched it\)/);
  assert.equal(script.assets[0].request, 'V8 car engine, three-quarter cutaway');
  assert.equal(log.research.length, 0, 'no title search when the video says what it shows');
  console.log('ok   3D model of it on a video -> the main object Gemini saw');
}
{
  const identify = { subject: 'turbofan jet engine', figure: { present: false, kind: 'none', what: '', box: { x0: 0, y0: 0, x1: 1, y1: 1 }, whole: true, labels: [] } };
  const log = scenario({ intent: 'draw', physical: true, screen: 0.9, identify, drawPlan: () => DRAWING('turbofan jet engine', 'cutaway of a turbofan jet engine, side view') });
  await run({ text: 'generate a 3D model of it', frame: FRAME, title: 'How it works', sourcePart: VIDEO });
  assert.match(log.json.find((j) => j.kind === 'drawPlan').text, /means: turbofan jet engine \(from the screen\)/, 'no description -> the screen');
  console.log('ok   no video description -> falls back to the screen');
}

// 2. Through ask(): a slow plan; a progress line is spoken after 2.5 s, heard to its end, then the answer.
{
  scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, planMs: 3500 });
  const events = [];
  let done;
  const speechDone = new Promise((r) => (done = r));
  const t0 = Date.now();
  const emit = (name, payload) => { events.push({ name, payload, t: Date.now() - t0 }); if (name === 'audio-end') setTimeout(done, 20); };
  const { record } = await ask({ text: 'explain how a rocket works', speechDone }, emit);
  const texts = events.filter((e) => e.name === 'progress');
  const pa = events.filter((e) => e.name === 'progress-audio');
  const script = events.find((e) => e.name === 'script');
  const answerAudio = events.find((e) => e.name === 'audio');
  assert.ok(texts.length >= 1 && texts.every((e) => e.payload.text.split(' ').length <= 9), `progress texts: ${texts.map((e) => `${e.t} ms "${e.payload.text}"`).join(' | ')}`);
  assert.ok(pa.length && pa[0].t >= 2500, `progress spoken from ${pa[0]?.t} ms`);
  assert.ok(texts.every((e) => pa.some((a) => a.t >= e.t && a.t - e.t <= 5)), 'each progress text goes out with its first audio');
  assert.ok(pa.every((e) => e.t <= script.t), 'no progress audio after the answer started');
  assert.ok(!events.some((e) => e.name === 'progress-cut'), 'the progress line is not cut by the answer');
  const heardBy = pa.reduce((t, e) => Math.max(t, e.t + 100) + (e.payload.pcm.byteLength / 48000) * 1000, 0);
  assert.ok(script.t >= heardBy + 240, `the answer starts ${Math.round(script.t - heardBy)} ms after the progress line is heard`);
  assert.ok(answerAudio.t >= script.t, 'answer audio after its script');
  assert.ok(record?.script?.beats?.length, 'the answer completed');
  assert.equal(events.filter((e) => e.name === 'state').at(-1).payload.state, 'idle', 'ends idle');
  console.log(`ok   ask(): progress ${texts.map((e) => `"${e.payload.text}"`).join(', ')}; spoken ${pa[0].t} ms; answer at ${script.t} ms, ${Math.round(script.t - heardBy)} ms after the line`);
}

// every event about an answer carries its script id, from answer() and from the speech in ask().
{
  scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, layers: { interior: true, explode: false } });
  const late = new AbortController();
  const { events, lateEvents, result } = await run({ text: 'explain how a rocket works' }, late.signal);
  await result.layersDone;
  const id = result.script.id;
  const about = [...events, ...lateEvents].filter((e) => ['asset', 'beats', 'script-end', 'asset-layer'].includes(e.name));
  assert.ok(about.length >= 4 && about.every((e) => e.payload.answer === id), `asset, beats, script-end, asset-layer carry answer ${id}: ${about.map((e) => `${e.name}=${e.payload.answer}`).join(' ')}`);
  scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN });
  const seen = [];
  let done;
  const speechDone = new Promise((r) => (done = r));
  const { record } = await ask({ text: 'explain how a rocket works', speechDone }, (name, payload) => { seen.push({ name, payload }); if (name === 'audio-end') setTimeout(done, 10); });
  const speech = seen.filter((e) => ['audio', 'beat', 'words', 'audio-end'].includes(e.name));
  assert.ok(speech.length > 3 && speech.every((e) => e.payload.answer === record.script.id), 'audio, beat and audio-end carry the answer id');
  console.log('ok   answer id on asset, beats, script-end, asset-layer, audio, beat, audio-end');
}

// a picture beat that names no asset loses its visual instead of breaking the script.
{
  const { createScriptCheck } = await import('../src/main/pipeline/script.mjs');
  const check = createScriptCheck();
  check.head({ topic: 't', cards: [{ id: 'c1', label: 'x' }], assets: [] });
  check.beat({ say: 'Title.', show: { type: 'title', card: 'c1', text: 'T' } });
  const b = check.beat({ say: 'Here it is.', show: { type: 'picture', card: 'c1', asset: '' } });
  const p = check.beat({ say: 'And a photo.', show: { type: 'photo', asset: '', caption: 'x' } });
  assert.ok(b && b.show === null && p && p.show === null, 'beats kept, visuals dropped');
  console.log('ok   picture/photo beat with no asset does not throw');
}

// ids that could become paths are refused.
{
  const { createScriptCheck } = await import('../src/main/pipeline/script.mjs');
  const head = createScriptCheck().head({ topic: 't', cards: [{ id: '../c1', label: 'x' }, { id: 'c2', label: 'y' }], assets: [
    { id: '../../evil', request: 'a bicycle, side view', labels: true, photo: false, kind: 'drawing', screen: false },
    { id: 'a\\b', request: 'a bicycle, front view', labels: false, photo: true, kind: 'drawing', screen: false },
    { id: 'a2', request: 'a bicycle wheel, side view', labels: false, photo: true, kind: 'drawing', screen: false },
  ] });
  assert.deepEqual(head.assets.map((a) => a.id), ['a2'], 'only safe asset ids');
  assert.deepEqual(head.cards.map((c) => c.id), ['c2'], 'only safe card ids');
  console.log('ok   unsafe asset and card ids refused');
}

// link beats: an arrow from a part or point already on screen to a picture already shown, at most two.
{
  const { createScriptCheck, SCRIPT_SCHEMA } = await import('../src/main/pipeline/script.mjs');
  assert.ok(SCRIPT_SCHEMA.properties.beats.items.properties.show.anyOf.some((v) => v.properties?.type?.enum?.[0] === 'link'), 'link is in the schema');
  const check = createScriptCheck();
  check.head({ topic: 'jet engine', cards: [{ id: 'c1', label: 'jet engine' }], assets: [
    { id: 'a1', request: 'cutaway of a turbofan jet engine, side view', labels: true, photo: false, kind: 'drawing', screen: false },
    { id: 'a2', request: 'jet engine fan blades, front close-up', labels: false, photo: true, kind: 'drawing', screen: false },
    { id: 'a3', request: 'jet engine turbine wheel, front view', labels: false, photo: true, kind: 'drawing', screen: false },
    { id: 'a4', request: 'jet engine combustion chamber, side view', labels: false, photo: true, kind: 'drawing', screen: false },
  ] });
  const say = (s, show) => check.beat({ say: s, show });
  const link = (from, to) => ({ type: 'link', from, to: { asset: to } });
  say('A jet engine pushes air backwards very fast.', { type: 'title', card: 'c1', text: 'Jet engine' });
  say('Here is a turbofan, cut open.', { type: 'picture', card: 'c1', asset: 'a1' });
  say('Hot gas spins a turbine, which turns the fan.', { type: 'point', card: 'c1', head: 'Turbine spins the fan' });
  say('These are the fan blades.', { type: 'photo', asset: 'a2', caption: 'fan blades' });
  const kept = say('That fan, up close.', link({ asset: 'a1', match: 'the big front fan at the very front of it' }, 'a2'));
  assert.deepEqual(kept.show, { type: 'link', from: { asset: 'a1', match: 'the big front fan at the' }, to: { asset: 'a2' } }, 'valid link kept, match capped at 6 words');
  const noSource = say('This one belongs there too.', link({ asset: 'a9' }, 'a2'));
  assert.ok(noSource && noSource.say && noSource.show === null, 'link from a missing asset: sentence kept, visual dropped');
  const early = say('And the turbine wheel, coming next.', link({ asset: 'a1', match: 'turbine' }, 'a3'));
  assert.equal(early.show, null, 'link before its target picture is shown is dropped');
  say('This is the turbine wheel.', { type: 'photo', asset: 'a3', caption: 'turbine wheel' });
  const fromCard = say('That turbine, the one spinning the fan.', link({ card: 'c1', match: 'turbine spins' }, 'a3'));
  assert.deepEqual(fromCard.show.from, { card: 'c1', match: 'Turbine spins the fan' }, 'a card link names the real point');
  say('Fuel burns in the combustion chamber.', { type: 'photo', asset: 'a4', caption: 'combustion chamber' });
  const third = say('That chamber, up close.', link({ asset: 'a1', match: 'combustion chamber' }, 'a4'));
  assert.ok(third.say && third.show === null, 'a third link loses its visual, keeps its sentence');
  const odd = say('Something unusual.', { type: 'sparkle', asset: 'a1' });
  assert.ok(odd.say && odd.show === null, 'an unknown beat type is dropped safely');
  check.setParts('a1', ['fan', 'compressor', 'combustion chamber', 'turbine', 'nozzle']);
  assert.deepEqual(kept.show.from, { asset: 'a1' }, 'once part names are known, a match naming no part is removed');
  console.log('ok   link beats: kept, missing endpoint, before target, card point, third dropped, unknown type');
}
{
  const { createScriptCheck } = await import('../src/main/pipeline/script.mjs');
  const check = createScriptCheck();
  check.head({ topic: 'rocket', cards: [{ id: 'c1', label: 'rocket' }], assets: [
    { id: 'a1', request: 'a two-stage orbital rocket, full side view', labels: true, photo: false, kind: 'drawing', screen: false },
    { id: 'a2', request: 'rocket engine nozzle, side view', labels: false, photo: true, kind: 'drawing', screen: false },
  ] });
  check.beat({ say: 'Rockets.', show: { type: 'title', card: 'c1', text: 'Rockets' } });
  check.beat({ say: 'The rocket.', show: { type: 'picture', card: 'c1', asset: 'a1' } });
  check.setParts('a1', ['first stage engines', 'interstage', 'payload fairing']);
  check.beat({ say: 'The engines.', show: { type: 'reveal', asset: 'a1', match: 'engines' } });
  check.beat({ say: 'The nozzle.', show: { type: 'photo', asset: 'a2', caption: 'nozzle' } });
  const bad = [
    check.beat({ say: 'From nowhere.', show: { type: 'link', from: {}, to: { asset: 'a2' } } }),
    check.beat({ say: 'Odd id.', show: { type: 'link', from: { asset: '../a1' }, to: { asset: 'a2' } } }),
    check.beat({ say: 'To itself.', show: { type: 'link', from: { asset: 'a2' }, to: { asset: 'a2' } } }),
    check.beat({ say: 'No target.', show: { type: 'link', from: { asset: 'a1' } } }),
  ];
  assert.ok(bad.every((b) => b.say && b.show === null), 'links with no source, an unsafe id, a self-link or no target lose their visual');
  const mapped = check.beat({ say: 'Those engines, up close.', show: { type: 'link', from: { asset: 'a1', match: 'engines' }, to: { asset: 'a2' } } });
  assert.equal(mapped.show.from.match, 'first stage engines', 'a known part name is used');
  check.markFailed('a2');
  assert.equal(check.beats.at(-1).show, null, 'a link to a picture that failed is dropped');
  console.log('ok   link beats: bad endpoints, part names, failed target');
}
// Streamed through answer(): a link written before its photo is dropped, one after it is kept with a real part name.
{
  const linkPlan = () => {
    const p = ROCKET_PLAN();
    p.assets.push({ id: 'a2', request: 'rocket engine nozzle, side view', labels: false, photo: true, kind: 'drawing', screen: false });
    p.beats.splice(7, 0,
      { say: 'Next you will see the nozzle up close.', show: { type: 'link', from: { asset: 'a1', match: 'engines' }, to: { asset: 'a2' } } },
      { say: 'The nozzle shapes the exhaust into a fast jet.', show: { type: 'photo', asset: 'a2', caption: 'nozzle' } },
      { say: 'Those engines, seen up close.', show: { type: 'link', from: { asset: 'a1', match: 'engines' }, to: { asset: 'a2' } } });
    return p;
  };
  scenario({ physical: true, parts: ROCKET_PARTS, plan: linkPlan });
  const { events } = await run({ text: 'explain how a rocket works' });
  const beats = allBeats(events);
  const early = beats.find((b) => b.say.startsWith('Next you will see'));
  const links = beats.filter((b) => b.show?.type === 'link');
  assert.ok(early && early.show === null, 'the early link is spoken without its arrow');
  assert.equal(links.length, 1, 'one link kept');
  assert.ok(beats.indexOf(links[0]) > beats.findIndex((b) => b.show?.type === 'photo'), 'the link comes after its photo');
  assert.ok(ROCKET_PARTS.includes(links[0].show.from.match), `link names a real part: ${links[0].show.from.match}`);
  console.log('ok   link beats streamed: early one dropped, later one kept with a real part name');
}

// research does not wait for a slow identify (it runs alongside, with identify's subject only if quick).
{
  const log = scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, screen: 0.9, identifyMs: 2500 });
  const t0 = Date.now();
  await run({ text: 'explain this', frame: FRAME, title: 'Rockets - Wikipedia' });
  assert.ok(log.research[0].at - t0 < 1500 && log.research[0].at < log.identifyDone, `research started at ${log.research[0].at - t0} ms, identify done at ${log.identifyDone - t0} ms`);
  console.log(`ok   research at ${log.research[0].at - t0} ms, alongside identify (${log.identifyDone - t0} ms)`);
}

// no speech session is opened while thinking; never more than two speak at once; if speech fails the
// answer still ends (audio-end, idle) and its record is returned for the note.
{
  const log = scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, planMs: 600 });
  const seen = [];
  let done;
  const speechDone = new Promise((r) => (done = r));
  await ask({ text: 'explain how a rocket works', speechDone }, (name, payload) => { seen.push({ name, t: Date.now() }); if (name === 'audio-end') setTimeout(done, 10); });
  const scriptAt = seen.find((e) => e.name === 'script').t;
  assert.equal(log.sessions.filter((t) => t < scriptAt).length, 0, 'no speech session opened before the answer speaks');
  assert.ok(log.speaking <= 2, `at most two sessions speaking at once (${log.speaking})`);
}
{
  scenario({ physical: true, parts: ROCKET_PARTS, plan: ROCKET_PLAN, speechFails: true });
  const seen = [];
  const t0 = Date.now();
  const { record } = await ask({ text: 'explain how a rocket works', speechDone: new Promise((r) => setTimeout(r, 300)) }, (name, payload) => seen.push({ name, payload }));
  assert.ok(seen.some((e) => e.name === 'audio-end'), 'audio-end sent, so the overlay plays on its own clock');
  assert.equal(seen.filter((e) => e.name === 'state').at(-1).payload.state, 'idle', 'ends idle');
  assert.ok(record?.script?.beats?.length, 'the record is returned for the note');
  console.log(`ok   session opened when speaking, at most two at once; failed speech still ends idle in ${Date.now() - t0} ms`);
}

// in a picture-only answer the early draft of the same words is not aborted (F13 shares that request).
{
  const log = scenario({ intent: 'draw', physical: true, drawMs: 200, draft: { drawing: true, request: 'V8 car engine, three-quarter cutaway' }, drawPlan: () => DRAWING('V8 car engine', 'V8 car engine, three-quarter cutaway') });
  const { script } = await run({ text: 'draw a V8 car engine' });
  assert.equal(script.assets.length, 1, 'the picture was drawn');
  const shaded = log.draw.filter((d) => d.photo && d.request === 'V8 car engine, three-quarter cutaway');
  assert.ok(shaded.length >= 1 && shaded.every((d) => !d.signal?.aborted), 'no call for these words was aborted');
  console.log('ok   draft of the same words kept for the picture-only answer');
}

// F13 never receives the whole screenshot.
{
  const log = scenario({ intent: 'draw', physical: true, screen: 0.9, drawPlan: () => ({ ...DRAWING('jet engine', 'cutaway of a turbofan jet engine, side view'), fromScreen: true }) });
  await run({ text: 'draw this', frame: FRAME, title: 'Jet engines' });
  assert.ok(log.draw.length && log.draw.every((d) => !d.imageIsFrame), 'only a crop or a reference picture goes to F13');
  console.log('ok   the screenshot itself never goes to F13');
}

assert.deepEqual(netCalls, [], 'no network call was attempted');
console.log('pipeline ok');
process.exit(0);
