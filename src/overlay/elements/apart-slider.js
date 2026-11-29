import { el } from '../motion.js';
import { sound } from '../sound.js';

const TICKS = 36;
const KEY_STEP = 0.05;
const PAGE_STEP = 0.2;

// A slim row of thin ticks under a picture that comes apart: dragging lights the ticks up to the
// handle and takes the picture apart as far as it is pulled (0 to 100); it stays where it is let go;
// a double-click puts it back together. Arrow keys, Page keys, Home and End work too.
export function createApartSlider(parent, { onInput }) {
  const root = el('div', 'apart');
  root.tabIndex = 0;
  root.setAttribute('role', 'slider');
  root.setAttribute('aria-label', 'Take apart');
  root.setAttribute('aria-valuemin', '0');
  root.setAttribute('aria-valuemax', '100');
  const track = el('div', 'apart-ticks');
  const ticks = Array.from({ length: TICKS }, () => track.appendChild(el('i', 'apart-tick')));
  const num = el('span', 'apart-num', '0');
  root.append(track, num);
  parent.append(root);

  let value = 0, lit = 0, dragging = false;

  function show(v) {
    const n = Math.max(0, Math.min(TICKS, Math.round(v * TICKS)));
    if (n !== lit) {
      for (let i = Math.min(n, lit); i < Math.max(n, lit); i++) ticks[i].classList.toggle('on', i < n);
      lit = n;
    }
    const pct = String(Math.round(v * 100));
    if (num.textContent !== pct) num.textContent = pct;
    root.setAttribute('aria-valuenow', pct);
  }

  function set(v, fromUser = true) {
    v = Math.max(0, Math.min(1, v));
    const before = Math.round(value * TICKS), after = Math.round(v * TICKS);
    value = v;
    show(v);
    if (fromUser) {
      if (before !== after) sound.tick();
      onInput(v);
    }
  }

  const at = (e) => {
    const r = track.getBoundingClientRect();
    return (e.clientX - r.left) / r.width;
  };
  root.addEventListener('pointerdown', (e) => {
    dragging = true;
    root.setPointerCapture(e.pointerId);
    root.classList.add('held');
    set(at(e));
  });
  root.addEventListener('pointermove', (e) => { if (dragging) set(at(e)); });
  const release = () => { dragging = false; root.classList.remove('held'); };
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  root.addEventListener('dblclick', () => set(0));
  root.addEventListener('keydown', (e) => {
    const step = { ArrowRight: KEY_STEP, ArrowUp: KEY_STEP, ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP, PageUp: PAGE_STEP, PageDown: -PAGE_STEP }[e.key];
    if (step != null) set(value + step);
    else if (e.key === 'Home') set(0);
    else if (e.key === 'End') set(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  return {
    root,
    // The picture moved some other way (a pinch): the ticks follow it.
    reflect(v) { if (!dragging) { value = v; show(v); } },
    remove() { root.remove(); },
  };
}
