// While an answer is being made, short spoken lines say what is really happening. They never talk over each
// other or over the answer, are never cut mid-sentence by the answer, and say nothing at all when the answer is
// ready within QUIET_MS.
import { SAMPLE_RATE, speak as gradiumSpeak } from '../partners/gradium.mjs';
import { PROGRESS_BREATH_MS as BREATH_MS, PROGRESS_FADE_MS as FADE_MS, PROGRESS_GAP_MS as GAP_MS, PROGRESS_QUIET_MS as QUIET_MS, SPEECH_BY_MS } from '../timing.mjs';

// How the overlay schedules audio (see speak.mjs) and how fast the voice speaks, for estimating a line's end.
const START_LEAD_MS = 100;
const CHARS_PER_SECOND = 15;
const TAIL_MS = 400;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
// A line whose speech never finishes (a stalled socket) gives way this long after its expected end.
const OVERRUN_MS = 2000;

// How long a line takes to say, estimated from its length: characters at 15 a second, plus 0.4 s.
export const lineMs = (text) => (String(text).length / CHARS_PER_SECOND) * 1000 + TAIL_MS;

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

// `say(step, arg)` at a real pipeline moment, at most once per step. Lines are spoken one at a time, newest
// waiting line only, not before QUIET_MS. The text goes out as `progress { text, step }` together with the
// line's first audio (`progress-audio`), so the status pill and the voice start at the same moment; a line
// that is never spoken is never shown.
// A line is started only if it can finish before the answer is likely to be ready: not once the planner's first
// beats are in (`beatsReady()`), and not if less than the line's length is left before speech must start
// (SPEECH_BY_MS after the question).
// `makeWay()` is called when the answer is ready: nothing more is said, a line not yet heard is dropped silently,
// and a line already playing is heard to its end; the promise resolves BREATH_MS after it ends.
// Only when `signal` aborts (interrupt, new question, Clear) is a playing line cut, with `progress-cut { fadeMs }`.
export function createProgress({ emit, signal, trace = () => {}, speak = gradiumSpeak, now = () => Date.now(), speechByMs = SPEECH_BY_MS }) {
  const startedAt = now();
  const said = new Set();
  let waiting = null;
  let line = null;
  let timer = null;
  let over = false;
  let beatsIn = false;
  // For the trace: lines spoken, lines skipped because they would not have fitted, and spoken characters.
  let spoken = 0;
  let skipped = 0;
  let chars = 0;

  const later = (fn, ms) => {
    clearTimeout(timer);
    timer = setTimeout(fn, Math.max(0, ms));
  };
  const fits = (text) => !beatsIn && startedAt + speechByMs - now() >= lineMs(text);
  // A line asked of the speech service but not heard yet goes without a sound.
  const drop = (l) => {
    l.dropped = true;
    l.ctrl.abort(new Error('answer ready'));
    if (line === l) line = null;
  };

  signal?.addEventListener('abort', () => {
    over = true;
    waiting = null;
    clearTimeout(timer);
    const l = line;
    if (l?.firstAt && !l.cut && now() < l.heardBy) {
      l.cut = true;
      emit('progress-cut', { fadeMs: FADE_MS });
    }
  }, { once: true });

  function pump() {
    if (over || line || !waiting) return;
    const quietLeft = startedAt + QUIET_MS - now();
    if (quietLeft > 0) return later(pump, quietLeft);
    const { text, step } = waiting;
    waiting = null;
    if (!fits(text)) {
      skipped++;
      return;
    }
    const ctrl = new AbortController();
    const current = { text, step, ctrl, firstAt: 0, heardBy: 0, done: false, cut: false, dropped: false, opened: now(), settled: null };
    line = current;
    let session;
    try {
      session = speak({ signal: AbortSignal.any([signal, ctrl.signal].filter(Boolean)) });
    } catch (err) {
      line = null;
      return trace('progress', 'gradium', 'default', 0, 'error', err.message);
    }
    session.on('audio', (pcm) => {
      if (current.cut || current.dropped || signal?.aborted) return;
      const t = now();
      if (!current.firstAt) {
        current.firstAt = t;
        spoken++;
        chars += text.length;
        emit('progress', { text, step });
      }
      current.heardBy = Math.max(current.heardBy, t + (current.heardBy ? 0 : START_LEAD_MS)) + (pcm.length / BYTES_PER_SECOND) * 1000;
      emit('progress-audio', { pcm: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length), sampleRate: SAMPLE_RATE });
    });
    session.say(text);
    session.end();
    current.settled = session.done.then(() => {
      current.done = true;
      trace('progress', 'gradium', 'default', now() - current.opened, 'ok', `"${text}", first audio ${current.firstAt ? current.firstAt - current.opened : '-'} ms`);
      // The next line starts once this one has been heard.
      later(() => {
        if (line === current) line = null;
        pump();
      }, current.heardBy - now() + GAP_MS);
    }, (err) => {
      if (!current.cut && !current.dropped && !signal?.aborted) trace('progress', 'gradium', 'default', now() - current.opened, 'error', err.message);
      if (line === current) line = null;
      pump();
    });
  }

  return {
    say(step, arg) {
      if (over || said.has(step) || !LINES[step]) return;
      said.add(step);
      const options = LINES[step](arg);
      waiting = { text: options[Math.floor(Math.random() * options.length)], step };
      pump();
    },
    // The planner's first beats are in: the answer is close, so no new line starts and one not yet heard is dropped.
    beatsReady() {
      if (beatsIn) return;
      beatsIn = true;
      waiting = null;
      if (line && !line.firstAt) drop(line);
    },
    makeWay() {
      if (over) return Promise.resolve();
      over = true;
      waiting = null;
      clearTimeout(timer);
      // One summary row per answer: the time the progress voice covered, how many lines it spoke and skipped.
      trace('progress lines', 'gradium', 'default', now() - startedAt, 'ok', JSON.stringify({ lines: said.size, spoken, skipped, chars }));
      const l = line;
      if (!l || l.cut) return Promise.resolve();
      if (!l.firstAt) {
        drop(l);
        return Promise.resolve();
      }
      // Heard to its end, then a breath before the answer. A line whose speech stalls fades out instead.
      return new Promise((resolve) => {
        const expected = l.firstAt + START_LEAD_MS + lineMs(l.text);
        let stalled = false;
        const stall = setTimeout(() => {
          stalled = l.cut = true;
          l.ctrl.abort(new Error('progress line stalled'));
          emit('progress-cut', { fadeMs: FADE_MS });
          setTimeout(resolve, FADE_MS);
        }, Math.max(expected, l.heardBy) + OVERRUN_MS - now());
        const heard = () => {
          if (stalled) return;
          clearTimeout(stall);
          // Cut by an interrupt: nothing more of this answer will play, so nothing waits.
          if (l.cut) return resolve();
          setTimeout(resolve, Math.max(0, l.heardBy + BREATH_MS - now()));
        };
        l.settled.then(heard, heard);
      });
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
