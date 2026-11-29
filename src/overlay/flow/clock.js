// One pausable clock for everything a flow times: the WAAPI animations it starts, per-frame tickers
// and waits. Pausing freezes all three together.
export function createClock() {
  let offset = 0, pausedAt = null, raf = 0;
  const anims = new Set(), tickers = new Set(), timers = new Set();
  const now = () => (pausedAt ?? performance.now()) - offset;

  function loop() {
    raf = 0;
    if (pausedAt != null) return;
    const t = now();
    for (const f of [...tickers]) f(t);
    for (const w of [...timers]) if (t >= w.at) { timers.delete(w); w.resolve(); }
    if (tickers.size || timers.size) raf = requestAnimationFrame(loop);
  }
  const kick = () => { if (!raf && pausedAt == null && (tickers.size || timers.size)) raf = requestAnimationFrame(loop); };

  return {
    now,
    animate(el, frames, options) {
      const a = el.animate(frames, options);
      anims.add(a);
      const drop = () => anims.delete(a);
      a.finished.then(drop, drop);
      if (pausedAt != null) a.pause();
      return a;
    },
    tick(f) { tickers.add(f); kick(); return () => tickers.delete(f); },
    wait(ms) { return new Promise((resolve) => { timers.add({ at: now() + ms, resolve }); kick(); }); },
    pause() {
      if (pausedAt != null) return;
      pausedAt = performance.now();
      anims.forEach((a) => a.pause());
      cancelAnimationFrame(raf);
      raf = 0;
    },
    resume() {
      if (pausedAt == null) return;
      offset += performance.now() - pausedAt;
      pausedAt = null;
      anims.forEach((a) => a.play());
      kick();
    },
    get paused() { return pausedAt != null; },
    clear() {
      anims.forEach((a) => a.cancel());
      anims.clear(); tickers.clear(); timers.clear();
      cancelAnimationFrame(raf);
      raf = 0;
    },
  };
}

export const ease = {
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  out: (t) => 1 - (1 - t) ** 3,
};
export const EASE_OUT = 'cubic-bezier(.22, .8, .24, 1)';
export const EASE_DRAW = 'cubic-bezier(.5, .05, .25, 1)';
export const EASE_SOFT = 'cubic-bezier(.45, 0, .55, 1)';
