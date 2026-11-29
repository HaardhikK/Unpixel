// Whether the screen behind the companion's resting spot is dark or light, so the overlay can pick the face's skin.
import { log } from './log.mjs';
import { BACKDROP_MS } from './timing.mjs';

// Mean relative luminance (0 to 1). Between the two the last answer stands, so the face never flickers.
const DARK_BELOW = 0.38;
const LIGHT_ABOVE = 0.48;

// `sample()` resolves the luminance; `emit('backdrop', { dark })` is sent only when the answer changes;
// `active()` says whether sampling is wanted at all (overlay visible, nothing being spoken).
export function createBackdrop({ sample, emit, active, everyMs = BACKDROP_MS }) {
  let dark = null;
  let busy = false;
  let failing = false;
  let timer = null;

  async function tick() {
    if (busy || !active()) return;
    busy = true;
    try {
      const luma = await sample();
      failing = false;
      if (!active() || !Number.isFinite(luma)) return;
      const next = luma < DARK_BELOW ? true : luma > LIGHT_ABOVE ? false : dark;
      if (next === null || next === dark) return;
      dark = next;
      emit('backdrop', { dark });
    } catch (err) {
      // Logged once per run of failures, not every second.
      if (!failing) log('backdrop sample failed:', err.message);
      failing = true;
    } finally {
      busy = false;
    }
  }

  return {
    start() {
      timer ??= setInterval(tick, everyMs);
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
    // A reloaded overlay has lost its skin: the next clear answer is sent even if it has not changed.
    reset() {
      dark = null;
    },
  };
}
