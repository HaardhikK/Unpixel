// One question to bridge events: thinking, the script as it is written, speech, pictures, then idle; and replays.
import { randomUUID } from 'node:crypto';
import { createTrace } from '../trace.mjs';
import { answer } from './answer.mjs';
import { DEFAULT_FOLLOWUPS } from './script.mjs';
import { createProgress, holdFor } from './progress.mjs';
import { createSpeech } from './speak.mjs';
import { SPEECH_DONE_MS } from '../timing.mjs';

const APOLOGY = 'Sorry, I could not put that answer together. Please ask me again.';

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(resolve, Math.max(0, ms));
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });

// The overlay's own clock, used when there is no speech, reads about this fast.
const CHARS_PER_SECOND = 14;

// The spoken side of an answer: state speaking, speech for each line, audio-end, then idle once the overlay
// reports playback finished. `start()` may be called once and opens the first speech session (none is held open
// while thinking); `finished` settles after idle. If speech fails, the overlay plays the rest on its own clock
// and idle still follows, so main never stays "speaking".
function createVoice({ emit, signal, trace, speechDone }) {
  let speech = null;
  let finished = Promise.resolve();
  let startedAt = 0;
  let chars = 0;
  const heard = (by) => Promise.race([speechDone ?? new Promise(() => {}), wait(by + SPEECH_DONE_MS - Date.now(), signal)]);
  return {
    get started() {
      return Boolean(speech);
    },
    start() {
      emit('state', { state: 'speaking' });
      startedAt = Date.now();
      speech = createSpeech({ emit, signal, trace });
      finished = (async () => {
        try {
          const { heardBy } = await speech.done;
          emit('audio-end', {});
          if (heardBy) await heard(heardBy);
        } catch (err) {
          if (signal.aborted) throw err;
          trace('speech', 'gradium', 'default', Date.now() - startedAt, 'error', `${err.message}; the overlay plays on without voice`);
          emit('audio-end', {});
          await heard(startedAt + (chars / CHARS_PER_SECOND) * 1000);
        }
        if (!signal.aborted) emit('state', { state: 'idle' });
      })();
      finished.catch(() => {});
    },
    say: (line) => {
      chars += String(line ?? '').length + 1;
      speech?.say(line);
    },
    end: () => speech?.end(),
    get finished() {
      return finished;
    },
  };
}

// The speech events of an answer carry its script id, so the overlay can drop those of an answer it replaced.
const SPEECH_EVENTS = new Set(['audio', 'beat', 'words', 'audio-end', 'script-end', 'asset']);
const stamp = (name, payload, answer) => (answer && SPEECH_EVENTS.has(name) ? { ...payload, answer } : payload);

const scoped = (signal) => {
  const own = new AbortController();
  return { own, sig: signal ? AbortSignal.any([signal, own.signal]) : own.signal };
};

// One question to events: thinking, the script as it is written, speech with beat times, pictures, then idle.
// `memory` may be a promise of earlier-note passages. `speechDone` resolves when the overlay has finished playing.
// Resolves with the note record (null if no answer was made) and the trace rows for the store. The picture's
// layers may come after that, until `signal` aborts; `record.layersDone` settles when they are done.
export async function ask({ text, frame = null, title = '', sourcePart = null, memory = [], previous = null, signal, trace = createTrace(randomUUID()), speechDone }, emit) {
  const { own, sig } = scoped(signal);
  // When each spoken line started on the audio clock, saved with the note so it can be read along later.
  const beatTimes = [];
  let answerId = '';
  const timed = (name, payload) => {
    if (name === 'beat') beatTimes[payload.index] = payload.at;
    emit(name, stamp(name, payload, answerId));
  };
  const voice = createVoice({ emit: timed, signal: sig, trace, speechDone });
  const progress = createProgress({ emit, signal: sig, trace });
  // The planner's first beats (answer.mjs traces the moment) mean the answer is close: no new progress line starts.
  const answerTrace = (step, partner, model, ms, status, detail) => {
    if (step === 'first beats' && status === 'ok') progress.beatsReady();
    trace(step, partner, model, ms, status, detail);
  };

  const out = holdFor(progress, (name, payload) => {
    if (sig.aborted) return;
    emit(name, payload);
    if (name === 'script') {
      answerId = payload.script.id;
      voice.start();
      payload.script.beats.forEach((b) => voice.say(b.say));
    } else if (name === 'beats') {
      payload.beats.forEach((b) => voice.say(b.say));
    } else if (name === 'script-end') {
      voice.end();
    }
  });

  try {
    const started = Date.now();
    let record = null;
    try {
      const result = await answer({ text, frame, title, sourcePart, memory, previous }, out, { signal: sig, trace: answerTrace, progress: progress.say, late: { emit, signal } });
      record = { id: result.script.id, question: text, title, createdAt: new Date(started).toISOString(), ...result, beatTimes };
    } catch (err) {
      if (sig.aborted) throw err;
      trace('answer', 'local', '', 0, 'error', err.message);
      await out.settled();
      await progress.makeWay();
      if (voice.started) {
        emit('script-end', stamp('script-end', { followups: DEFAULT_FOLLOWUPS }, answerId));
      } else {
        voice.start();
        voice.say(APOLOGY);
      }
      voice.end();
    }
    await out.settled();
    await voice.finished;
    return { record, traceRows: trace.rows };
  } finally {
    own.abort();
  }
}

// Plays a saved note again: its pictures and script go to the overlay as they were, the beats are spoken anew.
export async function replay({ script, pictures = [], signal, trace = createTrace(randomUUID()), speechDone }, send) {
  const { own, sig } = scoped(signal);
  const emit = (name, payload) => send(name, stamp(name, payload, script.id));
  try {
    emit('state', { state: 'thinking' });
    for (const p of pictures) {
      // Everything the picture had when it was first shown: its PNG area, the labels left out, its part names.
      emit('asset', {
        id: p.asset,
        status: p.status === 'ready' && p.svg ? 'ready' : 'failed',
        ms: p.ms,
        ...(p.svg && { svg: p.svg }),
        ...(p.png && { png: p.png }),
        ...(p.pngViewBox && { pngViewBox: p.pngViewBox }),
        ...(p.dropLabels?.length && { dropLabels: p.dropLabels }),
        ...(p.parts?.length && { parts: p.parts, labelsReady: true }),
        ...(p.layers && Object.keys(p.layers).length && { layers: p.layers }),
      });
    }
    const voice = createVoice({ emit, signal: sig, trace, speechDone });
    emit('script', { script: { ...script, partial: false }, partial: false });
    voice.start();
    for (const b of script.beats ?? []) voice.say(b.say);
    emit('script-end', { followups: script.followups ?? [] });
    voice.end();
    await voice.finished;
  } finally {
    own.abort();
  }
}
