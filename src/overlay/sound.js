// Small interface sounds, made in Web Audio (no files): a soft tick, a soft click, a short airy swap
// and a gentle confirm. Quiet (peaks at or below -18 dBFS); while the voice speaks only the tick
// plays, quieter still. `sound.muted` is the one place to turn them all off.
const PEAK = 10 ** (-18 / 20);
let ctx = null;
let speaking = false;
let lastTick = 0;

function context() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// One short enveloped voice: an oscillator or filtered noise through a gain.
function voice({ type = 'sine', freq = 1000, to = freq, ms = 30, gain = 1, noise = false, q = 1 }) {
  const c = context();
  const t = c.currentTime + 0.005;
  const g = c.createGain();
  const level = PEAK * gain * (speaking ? 0.5 : 1);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + Math.min(0.006, ms / 4000));
  g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  g.connect(c.destination);
  let src;
  if (noise) {
    const buf = c.createBuffer(1, Math.ceil((c.sampleRate * ms) / 1000), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(to, t + ms / 1000);
    src.connect(f);
    f.connect(g);
  } else {
    src = c.createOscillator();
    src.type = type;
    src.frequency.setValueAtTime(freq, t);
    if (to !== freq) src.frequency.exponentialRampToValueAtTime(to, t + ms / 1000);
    src.connect(g);
  }
  src.start(t);
  src.stop(t + ms / 1000 + 0.02);
}

export const sound = {
  muted: false,
  // Set while the answer's voice is playing.
  set speaking(on) { speaking = !!on; },
  tick() {
    const now = performance.now();
    if (sound.muted || now - lastTick < 28) return;
    lastTick = now;
    voice({ type: 'triangle', freq: 2600, to: 1900, ms: 14, gain: 0.45 });
  },
  click() {
    if (sound.muted || speaking) return;
    voice({ type: 'sine', freq: 1250, to: 820, ms: 34, gain: 0.8 });
  },
  swap() {
    if (sound.muted || speaking) return;
    voice({ noise: true, freq: 900, to: 3200, ms: 120, gain: 0.7, q: 0.9 });
  },
  confirm() {
    if (sound.muted || speaking) return;
    voice({ type: 'sine', freq: 660, ms: 90, gain: 0.6 });
    setTimeout(() => voice({ type: 'sine', freq: 990, ms: 140, gain: 0.5 }), 70);
  },
};
