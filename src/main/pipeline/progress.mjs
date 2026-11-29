// While an answer is being made, short spoken lines say what is really happening. They never talk over each
// other, never hold up the answer, and say nothing at all when the answer is ready within QUIET_MS.
import { SAMPLE_RATE, speak as gradiumSpeak } from '../partners/gradium.mjs';
import { PROGRESS_FADE_MS as FADE_MS, PROGRESS_FINISH_MS as FINISH_MS, PROGRESS_GAP_MS as GAP_MS, PROGRESS_QUIET_MS as QUIET_MS } from '../timing.mjs';

// How the overlay schedules audio (see speak.mjs) and how fast the voice speaks, for estimating a line's end.
const START_LEAD_MS = 100;
const CHARS_PER_SECOND = 15;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];
const count = (n) => NUMBERS[n] ?? String(n);
const LINES = {
  screen: () => ['Looking at your screen.', 'Let me look at your screen.', 'Reading what is on your screen.'],
  research: (n) => [`Searching the web from ${count(n)} angles.`, `Running ${count(n)} web searches at once.`, `Sending out ${count(n)} searches to the web.`],
  paper: () => ['Reading the paper.', 'Going through the paper.', 'Reading through the paper now.'],
  video: () => ['Watching the video with Gemini.', 'Gemini is watching the video.', 'Going through the video with Gemini.'],
  recall: () => ['Checking your earlier notes.', 'Looking back at your notes.', 'Checking what you studied before.'],
  plan: () => ['Putting the explanation together.', 'Writing the explanation now.', 'Working out how to explain it.'],
  draw: (s) => [`Drawing the ${s} with F13.`, `F13 is drawing the ${s}.`, `Sketching the ${s} with F13.`],
};

// "cutaway of a turbofan jet engine, side view" -> "turbofan jet engine": at most three words for a spoken line.
export function shortSubject(words) {
  const head = String(words ?? '').split(/[,:;(]/)[0]
    .replace(/^\s*(?:an?|the)\s+/i, '')
    .replace(/^(?:\w+\s+){0,2}?(?:cutaway|cross[- ]section|section|view|model|figure|drawing|picture|diagram|redraw|flowchart)\s+of\s+/i, '')
    .replace(/^\s*(?:an?|the)\s+/i, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim();
  return head.split(/\s+/).filter(Boolean).slice(-3).join(' ');
}

// `say(step, arg)` at a real pipeline moment, at most once per step: sends `progress { text, step }` at once
// and speaks the line (as `progress-audio`) once QUIET_MS has passed, one at a time, newest waiting line only.
// `makeWay()` is called when the answer is ready: nothing more is said, the waiting line is dropped, and the
// promise resolves when the answer may speak (at once, at the end of a short remainder, or after a fade that
// the overlay is told about with `progress-cut { fadeMs }`).
export function createProgress({ emit, signal, trace = () => {}, speak = gradiumSpeak, now = () => Date.now() }) {
  const startedAt = now();
  const said = new Set();
  let waiting = null;
  let line = null;
  let timer = null;
  let over = false;
  // For the trace: lines shown, lines that went to speech, and their characters.
  let spoken = 0;
  let chars = 0;

  const later = (fn, ms) => {
    clearTimeout(timer);
    timer = setTimeout(fn, Math.max(0, ms));
  };

  function pump() {
    if (over || line || !waiting) return;
    const quietLeft = startedAt + QUIET_MS - now();
    if (quietLeft > 0) return later(pump, quietLeft);
    const { text, step } = waiting;
    waiting = null;
    const ctrl = new AbortController();
    const current = { text, step, ctrl, firstAt: 0, heardBy: 0, done: false, cut: false, opened: now() };
    line = current;
    let session;
    try {
      session = speak({ signal: AbortSignal.any([signal, ctrl.signal].filter(Boolean)) });
    } catch (err) {
      line = null;
      return trace('progress', 'gradium', 'default', 0, 'error', err.message);
    }
    spoken++;
    session.on('audio', (pcm) => {
      if (current.cut) return;
      const t = now();
      current.firstAt ||= t;
      current.heardBy = Math.max(current.heardBy, t + (current.heardBy ? 0 : START_LEAD_MS)) + (pcm.length / BYTES_PER_SECOND) * 1000;
      emit('progress-audio', { pcm: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length), sampleRate: SAMPLE_RATE });
    });
    session.say(text);
    session.end();
    session.done.then(() => {
      current.done = true;
      trace('progress', 'gradium', 'default', now() - current.opened, 'ok', `"${text}"`);
      // The next line starts once this one has been heard.
      later(() => {
        if (line === current) line = null;
        pump();
      }, current.heardBy - now() + GAP_MS);
    }, (err) => {
      if (!current.cut && !signal?.aborted) trace('progress', 'gradium', 'default', now() - current.opened, 'error', err.message);
      if (line === current) line = null;
      pump();
    });
  }

  // When the line being spoken will have been heard; before all its audio has come, estimated from its length.
  const endOf = (l) => (l.done ? l.heardBy : Math.max(l.heardBy, (l.firstAt || now()) + START_LEAD_MS + (l.text.length / CHARS_PER_SECOND) * 1000));

  return {
    say(step, arg) {
      if (over || said.has(step) || !LINES[step]) return;
      said.add(step);
      const options = LINES[step](arg);
      const text = options[Math.floor(Math.random() * options.length)];
      chars += text.length;
      emit('progress', { text, step });
      waiting = { text, step };
      pump();
    },
    makeWay() {
      if (over) return Promise.resolve();
      over = true;
      waiting = null;
      clearTimeout(timer);
      // One summary row per answer: the time the progress voice covered, how many lines it showed and spoke.
      trace('progress lines', 'gradium', 'default', now() - startedAt, 'ok', JSON.stringify({ lines: said.size, spoken, chars }));
      const l = line;
      if (!l || now() >= endOf(l)) return Promise.resolve();
      const left = endOf(l) - now();
      if (l.firstAt && left < FINISH_MS) return new Promise((resolve) => setTimeout(resolve, left));
      l.cut = true;
      l.ctrl.abort(new Error('answer ready'));
      if (!l.firstAt) return Promise.resolve();
      emit('progress-cut', { fadeMs: FADE_MS });
      return new Promise((resolve) => setTimeout(resolve, FADE_MS));
    },
  };
}

// Wraps the answer's event handler: from the first `script` on, every event waits until the progress voice has
// made way, so the answer's audio clock starts clean and its events keep their order.
export function holdFor(progress, handle) {
  let gate = null;
  const out = (name, payload) => {
    if (!gate && name === 'script') gate = progress.makeWay();
    if (gate) gate = gate.then(() => handle(name, payload));
    else handle(name, payload);
  };
  out.settled = () => gate ?? Promise.resolve();
  return out;
}
