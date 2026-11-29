export const EASE_OUT = 'cubic-bezier(.2, .7, .2, 1)';
export const EASE_DRAW = 'cubic-bezier(.45, .05, .3, 1)';

const query = matchMedia('(prefers-reduced-motion: reduce)');
export const reducedMotion = () => query.matches;

export const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

// Fade an element in while it settles from a small offset; stays visible afterwards.
export function settle(el, { delay = 0, duration = 340, dx = 0, dy = 5 } = {}) {
  el.style.opacity = '';
  if (reducedMotion()) {
    return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay, fill: 'backwards' });
  }
  return el.animate(
    [{ opacity: 0, transform: `translate(${dx}px, ${dy}px)` }, { opacity: 1, transform: 'none' }],
    { duration, delay, easing: EASE_OUT, fill: 'backwards' },
  );
}

// Runs `fn` once when the animation ends, or at its end time (+100 ms) if it never does: a hidden or
// busy window does not advance animations, and no state may wait on one. Resolves when `fn` has run.
export function whenDone(anim, fn = () => {}) {
  return new Promise((resolve) => {
    let done = false;
    const go = () => { if (done) return; done = true; clearTimeout(timer); fn(); resolve(); };
    const end = anim.effect?.getComputedTiming?.().endTime;
    const timer = setTimeout(go, (Number.isFinite(end) ? end : 1000) + 100);
    anim.finished.then(go, go);
  });
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
