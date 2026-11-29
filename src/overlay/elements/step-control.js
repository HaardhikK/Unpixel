import { el, reducedMotion } from '../motion.js';
import { sound } from '../sound.js';
import { pill } from './edge.js';

const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11 11 5M6.5 5H11v4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const AGAIN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M12.5 8A4.5 4.5 0 1 1 11 4.6M11.3 2.6v2.3H9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// How far back the arrow can be pulled, how much pull one more step takes, and the gap between flung steps.
const REACH_PX = 26;
const PER_STEP_PX = 14;
const FLING_MS = 150;

// Two small round buttons under the lower right of a moving diagram, once its answer is over: the arrow
// takes the build (and then a tour of its blocks) one step on; pulled back and let go, it flings
// through several steps, as many as the pull is long. The other plays the signal through it again.
export function createStepControl(box, flow) {
  const root = el('div', 'steps-ctl');
  const step = el('button', 'step-btn');
  step.type = 'button';
  step.setAttribute('aria-label', 'Next step');
  step.innerHTML = ARROW;
  const again = el('button', 'step-btn again');
  again.type = 'button';
  again.setAttribute('aria-label', 'Play the flow again');
  again.innerHTML = AGAIN;
  root.append(again, step);
  // A page without the overlay's styles (the notebook) keeps the picture plain.
  if (!getComputedStyle(document.documentElement).getPropertyValue('--card-w')) return { show() {} };
  // Under the picture at its right, never over a label; its room is kept from the start, so showing
  // it moves nothing.
  box.after(root);
  pill(step, 'step');
  pill(again, 'again');

  let press = null, pull = 0, flung = false;
  const stretch = (d) => REACH_PX * (1 - Math.exp(-d / (REACH_PX * 1.6)));

  step.addEventListener('pointerdown', (e) => {
    press = { x: e.clientX, y: e.clientY };
    pull = 0;
    flung = false;
    try { step.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  });
  step.addEventListener('pointermove', (e) => {
    if (!press) return;
    // Back is away from the arrow's direction: down and to the left.
    pull = Math.max(0, (press.x - e.clientX + e.clientY - press.y) / Math.SQRT2);
    const d = stretch(pull) / Math.SQRT2;
    step.style.translate = `${(-d).toFixed(1)}px ${d.toFixed(1)}px`;
    step.classList.toggle('pulled', pull > 6);
  });
  const release = () => {
    if (!press) return;
    press = null;
    step.classList.remove('pulled');
    const from = step.style.translate || '0 0';
    step.style.translate = '';
    if (!reducedMotion()) step.animate([{ translate: from }, { translate: '2px -2px', offset: 0.6 }, { translate: '0 0' }], { duration: 320, easing: 'cubic-bezier(.3, .7, .3, 1)' });
    if (pull <= 6) return;
    flung = true;
    const n = Math.max(1, Math.min(flow.left || 1, Math.round(stretch(pull) / PER_STEP_PX) + 1));
    for (let i = 0; i < n; i++) setTimeout(() => { sound.tick(); flow.next(); }, i * FLING_MS);
  };
  step.addEventListener('pointerup', release);
  step.addEventListener('pointercancel', release);
  step.addEventListener('click', () => {
    if (flung) { flung = false; return; }
    sound.click();
    flow.next();
  });
  again.addEventListener('click', () => { sound.click(); flow.replay(); });

  return {
    show() { root.classList.add('on'); },
  };
}
