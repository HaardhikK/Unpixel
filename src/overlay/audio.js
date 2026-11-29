const MIC_RATE = 24000;
const CHUNK = 2400;

// Speech out: 16-bit PCM chunks queued back to back on one AudioContext, with a clock that counts
// seconds of speech actually played. Speech in: 24 kHz mono 16-bit chunks of 100 ms.
export function createAudio() {
  let ctx = null;
  let startAt = null, next = 0, gaps = 0;
  let sources = [];

  let mic = null;
  let wanted = false;

  // Everything played passes a gain, so a queue can be faded out.
  let out = null, gain = null, fading = 0;

  function context() {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      out = ctx.destination;
      if (ctx.createGain) {
        gain = ctx.createGain();
        gain.connect(out);
        out = gain;
      }
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  return {
    enqueue(pcm, sampleRate) {
      const c = context();
      const ints = new Int16Array(pcm);
      if (!ints.length) return;
      const buffer = c.createBuffer(1, ints.length, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < ints.length; i++) data[i] = ints[i] / 32768;
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(out);
      const earliest = c.currentTime + 0.02;
      if (startAt === null) { startAt = c.currentTime + 0.08; next = startAt; }
      if (next < earliest) { gaps += earliest - next; next = earliest; }
      src.start(next);
      next += buffer.duration;
      sources.push(src);
      src.onended = () => { sources = sources.filter((s) => s !== src); };
    },
    // Seconds of speech heard so far: below zero until the first sound reaches the speakers, and
    // standing still while the queue has run dry.
    now() {
      if (startAt === null || !ctx) return 0;
      const heard = ctx.currentTime - (ctx.outputLatency || 0) - startAt - gaps;
      return Math.min(heard, next - startAt - gaps);
    },
    // False while the browser holds the context suspended; the clock would then stand still.
    get running() { return !!ctx && ctx.state === 'running'; },
    get playing() { return sources.length > 0; },
    // Seconds of speech queued so far; the clock reaches this when playback is done.
    get queued() { return startAt === null ? 0 : next - startAt - gaps; },
    stop() {
      clearTimeout(fading);
      fading = 0;
      for (const s of sources) { try { s.stop(); } catch { /* already stopped */ } }
      sources = [];
      startAt = null; next = 0; gaps = 0;
      if (gain) { gain.gain.cancelScheduledValues(ctx.currentTime); gain.gain.value = 1; }
    },
    // Fades what is playing out over `ms`, then stops it.
    fade(ms) {
      if (fading || !ctx) return;
      if (gain) {
        gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0, ctx.currentTime + ms / 1000);
      }
      fading = setTimeout(() => this.stop(), ms);
    },

    async startMic({ onChunk, onLevel, onReady }) {
      if (mic || wanted) return;
      const request = {};
      wanted = request;
      let stream = null, c = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
        });
        c = new AudioContext({ sampleRate: MIC_RATE });
        await c.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
        if (c.state === 'suspended') await c.resume();
      } catch (err) {
        if (wanted === request) wanted = false;
        if (stream) stream.getTracks().forEach((t) => t.stop());
        if (c) c.close();
        throw err;
      }
      if (wanted !== request) {
        stream.getTracks().forEach((t) => t.stop());
        c.close();
        return;
      }
      const source = c.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(c, 'pcm-capture', { numberOfOutputs: 0 });
      const pending = new Int16Array(CHUNK);
      let filled = 0;
      mic = { stream, ctx: c, node, flush: null };
      const send = (n) => onChunk(pending.slice(0, n).buffer);
      mic.flush = () => { if (filled) send(filled); filled = 0; };
      node.port.onmessage = ({ data }) => {
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = Math.max(-1, Math.min(1, data[i]));
          sum += v * v;
          pending[filled++] = v < 0 ? v * 32768 : v * 32767;
          if (filled === CHUNK) { send(CHUNK); filled = 0; }
        }
        onLevel(Math.min(1, Math.sqrt(sum / data.length) * 6));
      };
      source.connect(node);
      onReady?.();
    },
    // Sends the last partial chunk before returning, so the caller can follow with `mic-stop`.
    stopMic() {
      wanted = false;
      if (!mic) return;
      mic.node.port.onmessage = null;
      mic.flush();
      mic.stream.getTracks().forEach((t) => t.stop());
      mic.ctx.close();
      mic = null;
    },
  };
}
