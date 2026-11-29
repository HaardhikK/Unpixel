// Gradium speech client: text to speech with word timings, and speech to text with end-of-turn detection.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { keys, voice } from '../config.mjs';
import { SPEECH_CONNECT_MS, STT_FLUSH_MS } from '../timing.mjs';

const BASE = 'wss://api.gradium.ai/api/speech';
export const SAMPLE_RATE = 24000;
// A speech session may be limited to 1,500 characters; longer answers use several sessions.
export const MAX_SPEAK_CHARS = 1400;
const FRAME_BYTES = 3840;
const MAX_MESSAGE = 1024 * 1024;
// End of turn: speech has been heard, then this long of likely silence.
const PAUSE_S = 1.2;
const QUIET = 0.6;

class GradiumError extends Error {
  constructor(message, code = 0) {
    super(message);
    this.name = 'GradiumError';
    this.partner = 'gradium';
    this.code = code;
  }
}

// One socket per session. Messages queue until it opens; any server error ends it.
// `closed` resolves on finish() and rejects on an error, an abort or an unexpected close.
function connect(path, signal, onMessage) {
  if (!keys.gradium) throw new GradiumError('GRADIUM_API_KEY is not set');
  signal?.throwIfAborted();
  const ws = new WebSocket(`${BASE}/${path}`, { headers: { 'x-api-key': keys.gradium }, maxPayload: MAX_MESSAGE });
  const queue = [];
  let settle;
  const connecting = setTimeout(() => settle?.(new GradiumError(`no connection within ${SPEECH_CONNECT_MS} ms`, 'timeout')), SPEECH_CONNECT_MS);
  const closed = new Promise((resolve, reject) => {
    settle = (err) => {
      if (!settle) return;
      settle = null;
      clearTimeout(connecting);
      signal?.removeEventListener('abort', onAbort);
      if (err) {
        ws.terminate();
        reject(err);
      } else {
        ws.close();
        resolve();
      }
    };
  });
  closed.catch(() => {});
  const onAbort = () => settle?.(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });

  ws.on('open', () => {
    clearTimeout(connecting);
    queue.splice(0).forEach((m) => ws.send(m));
  });
  ws.on('message', (data) => {
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return settle?.(new GradiumError('unreadable message'));
    }
    if (m?.type === 'error') return settle?.(new GradiumError(String(m.message ?? 'error').split('\n')[0], m.code));
    onMessage(m);
  });
  ws.on('error', (err) => settle?.(new GradiumError(`network: ${err.message}`)));
  ws.on('close', (code) => settle?.(new GradiumError(`closed early (${code})`, code)));

  return {
    send(m) {
      const text = JSON.stringify(m);
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
      else if (ws.readyState === WebSocket.CONNECTING) queue.push(text);
    },
    finish: () => settle?.(),
    closed,
  };
}

// The first timing message covers several words; split every span across its words by character position.
function splitTiming({ text, start_s: start, stop_s: stop }) {
  const line = String(text ?? '');
  const span = (Number(stop) || 0) - (Number(start) || 0);
  const words = [];
  for (const m of line.matchAll(/\S+/g)) {
    const at = (i) => (Number(start) || 0) + (span * i) / line.length;
    words.push({ text: m[0], start: at(m.index), stop: at(m.index + m[0].length) });
  }
  return words;
}

// Text to speech. Connects at once; the session starts with the first say(), so a session can be opened early.
// Emits 'audio' (24 kHz PCM16 mono Buffer) and 'word' ({ text, start, stop } seconds on the audio clock).
// Word timings arrive later than the audio they describe. `done` resolves when all audio has arrived.
export function speak({ voiceId = voice.id, signal } = {}) {
  const session = new EventEmitter();
  let chars = 0;
  let started = false;
  const socket = connect('tts', signal, (m) => {
    if (m.type === 'audio' && typeof m.audio === 'string') session.emit('audio', Buffer.from(m.audio, 'base64'));
    else if (m.type === 'text') for (const w of splitTiming(m)) session.emit('word', w);
    else if (m.type === 'end_of_stream') socket.finish();
  });

  session.say = (text) => {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (!started) socket.send({ type: 'setup', model_name: 'default', voice_id: voiceId, output_format: `pcm_${SAMPLE_RATE}` });
    started = true;
    chars += clean.length;
    socket.send({ type: 'text', text: clean });
  };
  session.end = () => (started ? socket.send({ type: 'end_of_stream' }) : socket.finish());
  session.done = socket.closed;
  Object.defineProperty(session, 'chars', { get: () => chars });
  return session;
}

// Speech to text for one turn. push() takes 24 kHz PCM16 mono; flush() resolves the final transcript.
// onWord gets each final word as it is recognised; onPause fires once when the speaker has stopped.
export function listen({ signal, onWord, onPause, language = 'en' } = {}) {
  const words = [];
  let pending = Buffer.alloc(0);
  let sent = 0;
  let quiet = 0;
  let paused = false;
  let flushed = null;
  let flushing = null;
  const socket = connect('asr', signal, (m) => {
    if (m.type === 'text') {
      const word = String(m.text ?? '').trim();
      if (!word) return;
      words.push(word);
      onWord?.(word);
    } else if (m.type === 'step') {
      const p = Number(m.vad?.[0]?.inactivity_prob);
      quiet = p > QUIET ? quiet + (Number(m.step_duration_s) || 0.08) : 0;
      if (!paused && !flushing && words.length && quiet >= PAUSE_S) {
        paused = true;
        onPause?.();
      }
    } else if (m.type === 'flushed') {
      flushed?.();
    }
  });
  socket.send({ type: 'setup', model_name: 'default', input_format: 'pcm', json_config: { language, delay_in_frames: 10 } });

  const sendAudio = (chunk) => {
    sent += chunk.length;
    socket.send({ type: 'audio', audio: chunk.toString('base64') });
  };
  const text = () => {
    const line = words.join(' ').replace(/\s+/g, ' ').trim();
    return line.replace(/(^|[.?!] )(\p{Ll})/gu, (_, before, letter) => before + letter.toUpperCase());
  };

  return {
    push(pcm) {
      if (flushing) return;
      pending = Buffer.concat([pending, pcm]);
      while (pending.length >= FRAME_BYTES) {
        sendAudio(pending.subarray(0, FRAME_BYTES));
        pending = pending.subarray(FRAME_BYTES);
      }
    },
    flush() {
      flushing ??= (async () => {
        if (pending.length) sendAudio(pending);
        pending = Buffer.alloc(0);
        let timer;
        const done = new Promise((resolve) => {
          flushed = resolve;
          timer = setTimeout(resolve, STT_FLUSH_MS);
        });
        socket.send({ type: 'flush', flush_id: 1 });
        try {
          await Promise.race([done, socket.closed]);
        } finally {
          clearTimeout(timer);
        }
        socket.send({ type: 'end_of_stream' });
        socket.finish();
        return text();
      })();
      return flushing;
    },
    get text() {
      return text();
    },
    get seconds() {
      return sent / 2 / SAMPLE_RATE;
    },
  };
}
