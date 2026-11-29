// Stand-in speech for `&voice`: a quiet hum shaped like syllables, streamed the way the speech service
// streams it (generated about 2.3× faster than it plays, `beat` and `words` just before the audio that holds them,
// `audio-end` when generation is done, long before playback ends).
const RATE = 24000;
const CPS = 15;
const PAUSE = 0.3;
const CHUNK_S = 0.4;
const FASTER = 2.3;

function hum(from, to, sentences) {
  const n = Math.round((to - from) * RATE);
  const out = new Int16Array(n);
  for (let k = 0; k < n; k++) {
    const t = from + k / RATE;
    const inside = sentences.some(([a, b]) => t >= a && t < b);
    const syllable = Math.max(0, Math.sin(t * Math.PI * 2 * 4.2));
    out[k] = inside ? Math.round(Math.sin(t * Math.PI * 2 * 150) * syllable * 1200) : 0;
  }
  return out.buffer;
}

// One spoken progress line, as `progress-audio` chunks on its own queue.
export function streamProgress(text, { later, emit }) {
  const length = Math.max(1, text.length / CPS);
  for (let from = 0; from < length; from += CHUNK_S) {
    const to = Math.min(length, from + CHUNK_S);
    later(from / FASTER, () => emit('progress-audio', { pcm: hum(from, to, [[0, length]]), sampleRate: RATE }));
  }
}

// Schedules the speech for `beats` starting at `start` seconds; returns the beat start times.
export function streamSpeech(beats, { later, emit, start }) {
  let t = 0;
  const sentences = beats.map((b) => {
    const a = t;
    t += Math.max(1.2, (b.say || '').length / CPS);
    const span = [a, t];
    t += PAUSE;
    return span;
  });
  const total = t;
  // Word times the way the speech service reports them: each word's start, spread by its length.
  const heard = beats.flatMap((b, index) => {
    const words = String(b.say || '').trim().split(/\s+/).filter(Boolean);
    const [a, z] = sentences[index];
    const chars = words.reduce((n, w) => n + w.length + 1, 0);
    let pos = 0;
    return words.map((w, k) => { const at = a + ((z - a) * pos) / chars; pos += w.length + 1; return { index, k, at }; });
  });
  for (let from = 0; from < total; from += CHUNK_S) {
    const to = Math.min(total, from + CHUNK_S);
    later(start + from / FASTER, () => {
      sentences.forEach(([a], index) => { if (a >= from && a < to) emit('beat', { index, at: a }); });
      heard.forEach(({ index, k, at }) => { if (at >= from && at < to) emit('words', { index, words: [{ k, at }] }); });
      emit('audio', { pcm: hum(from, to, sentences), sampleRate: RATE });
    });
  }
  later(start + total / FASTER + 0.05, () => emit('audio-end', {}));
  return sentences.map(([a]) => a);
}
