// An answer's voice: its lines spoken in order, with beat and word times on the audio clock.
import { MAX_SPEAK_CHARS, SAMPLE_RATE, speak } from '../partners/gradium.mjs';
import { SPEECH_STALL_MS } from '../timing.mjs';

const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const RESYNC = 4;
// How the overlay schedules audio: the first chunk a little ahead, later ones back to back.
const START_LEAD_MS = 100;
const REFILL_LEAD_MS = 20;

const key = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const toArrayBuffer = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);

// Speaks lines as they are added, in order, and emits `audio` plus `beat { index, at }` for each line
// as soon as the word timings show where it starts on the audio clock, and `words { index, words: [{ k, at }] }`
// for each word heard (k: its place in the line split on spaces), for the captions.
// Text sent to a speech session is held back at its end until more text or the end arrives, so each
// session takes the lines waiting at that moment and is then closed: a slow writer only ever causes a
// pause between sentences. `first` may be a session opened ahead of time (tests pass one).
// `done` resolves with the seconds of audio, when its first chunk went out, and when playback should end.
// A session the speech service stops answering (or never connects) fails after `stallMs`, so `done` always settles.
export function createSpeech({ emit, signal, trace, first, stallMs = SPEECH_STALL_MS }) {
  const open = () => {
    const ctrl = new AbortController();
    const s = speak({ signal: AbortSignal.any([signal, ctrl.signal].filter(Boolean)) });
    s.abort = (err) => ctrl.abort(err);
    return s;
  };
  const lines = [];
  const waiting = [];
  let closed = false;
  let notify = null;
  const announced = new Set();
  let offset = 0;
  let firstAudioAt = null;
  let heardBy = 0;

  const announce = (index, at) => {
    if (announced.has(index)) return;
    announced.add(index);
    emit('beat', { index, at: Math.round(at * 1000) / 1000 });
  };
  const nudge = () => {
    notify?.();
    notify = null;
  };
  const ready = () => (waiting.length || closed ? Promise.resolve() : new Promise((resolve) => (notify = resolve)));

  async function speakSession(session) {
    const group = [];
    let size = -1;
    while (waiting.length && (size < 0 || size + 1 + lines[waiting[0]].length <= MAX_SPEAK_CHARS)) {
      const i = waiting.shift();
      group.push(i);
      size += 1 + lines[i].length;
    }
    const words = group.flatMap((i) => lines[i].split(' ').map((w, k) => ({ line: i, pos: k, starts: k === 0, key: key(w) })));
    const opened = Date.now();
    let firstMs = null;
    let bytes = 0;
    let next = 0;
    let lastAt = offset;

    // Tokens usually come back as sent. One that matches nothing nearby (a word split, merged or read
    // out differently) consumes nothing, so the position never runs ahead of the voice; the next token
    // that matches skips over it.
    let stall;
    let stalled;
    const quiet = new Promise((_, reject) => (stalled = reject));
    quiet.catch(() => {});
    const arm = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        const err = new Error(`speech stalled for ${stallMs} ms`);
        session.abort?.(err);
        stalled(err);
      }, stallMs);
    };
    session.on('word', ({ text, start }) => {
      arm();
      const k = key(text);
      if (!k || next >= words.length) return;
      let hit = words[next].key.startsWith(k) ? next : -1;
      for (let j = next; hit < 0 && j < Math.min(words.length, next + RESYNC); j++) if (words[j].key === k) hit = j;
      if (hit < 0) return;
      lastAt = offset + start;
      for (; next <= hit; next++) if (words[next].starts) announce(words[next].line, lastAt);
      emit('words', { index: words[hit].line, words: [{ k: words[hit].pos, at: Math.round(lastAt * 1000) / 1000 }] });
    });
    session.on('audio', (pcm) => {
      arm();
      const now = Date.now();
      if (firstMs === null) firstMs = now - opened;
      firstAudioAt ??= now;
      heardBy = Math.max(heardBy, now + (heardBy ? REFILL_LEAD_MS : START_LEAD_MS)) + (pcm.length / BYTES_PER_SECOND) * 1000;
      bytes += pcm.length;
      emit('audio', { pcm: toArrayBuffer(pcm), sampleRate: SAMPLE_RATE });
    });

    announce(group[0], offset);
    for (const i of group) session.say(lines[i]);
    session.end();
    arm();
    try {
      await Promise.race([session.done, quiet]);
    } catch (err) {
      trace('speak', 'gradium', 'default', Date.now() - opened, signal?.aborted ? 'aborted' : 'error', err.message);
      throw err;
    } finally {
      clearTimeout(stall);
    }
    for (const i of group) announce(i, lastAt);
    const seconds = bytes / BYTES_PER_SECOND;
    trace('speak', 'gradium', 'default', firstMs ?? Date.now() - opened, 'ok', `first audio; lines ${group[0]}-${group.at(-1)}, ${session.chars} chars, ${seconds.toFixed(1)} s audio`);
    offset += seconds;
  }

  const done = (async () => {
    let session = first ?? open();
    for (;;) {
      await ready();
      if (!waiting.length) break;
      // The next socket connects while this session speaks; it counts as a session only once given text.
      const upcoming = open();
      try {
        await speakSession(session);
      } catch (err) {
        upcoming.end();
        throw err;
      }
      session = upcoming;
    }
    session.end();
    return { seconds: offset, firstAudioAt, heardBy };
  })();
  done.catch(() => {});

  return {
    say(line) {
      const clean = String(line ?? '').replace(/\s+/g, ' ').trim();
      if (!clean || closed) return;
      waiting.push(lines.push(clean) - 1);
      nudge();
    },
    end() {
      closed = true;
      nudge();
    },
    done,
  };
}
