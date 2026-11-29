import { el, reducedMotion, whenDone } from '../motion.js';

const SLOW_AFTER_MS = 15000;

// A blank space where a picture is about to appear, with a very soft sheen passing over it. On a long
// wait the sheen settles into a slower breath, so it never looks stuck. The picture comes in over it.
export function createPlaceholder() {
  const root = el('div', 'placeholder');
  root.setAttribute('aria-hidden', 'true');
  root.append(el('i', 'ph-sheen'));
  const timer = setTimeout(() => root.classList.add('slow'), SLOW_AFTER_MS);
  const stop = () => clearTimeout(timer);

  return {
    root,
    resolve() {
      stop();
      return whenDone(root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reducedMotion() ? 160 : 500, easing: 'ease-out', fill: 'forwards' }), () => root.remove());
    },
    fail() {
      stop();
      root.classList.add('failed');
    },
    stop,
  };
}
