// Pick up a card (or a photo, the stack, a frameless model) and put it somewhere else. A press only
// becomes a drag once it has moved a few pixels, so a click still clicks; the click that ends a drag
// is swallowed. Presses on things that do something themselves (a named part, a pill, the slider, a
// note, a button) never start one. `handle` (a selector) is where a double-click puts it back.
const THRESHOLD_PX = 4;
const OWN = '.pic-svg [data-name], .pill, .apart, .part-card, button, input, a, [role="slider"], .step-btn';

let swallow = false;
addEventListener('click', (e) => {
  if (!swallow) return;
  swallow = false;
  e.stopImmediatePropagation();
  e.preventDefault();
}, true);

// `parts`: a press on a named part may start a drag too (a frameless model is all parts); a press that
// does not move still clicks the part.
export function makeDraggable(root, { handle = null, parts = false, onStart, onMove, onEnd, onReset }) {
  let press = null, dragging = false;
  const own = parts ? OWN.replace('.pic-svg [data-name], ', '') : OWN;

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest(own)) return;
    press = { x: e.clientX, y: e.clientY, id: e.pointerId };
    dragging = false;
  });
  root.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.clientX - press.x, dy = e.clientY - press.y;
    if (!dragging) {
      if (Math.hypot(dx, dy) < THRESHOLD_PX) return;
      dragging = true;
      try { root.setPointerCapture(e.pointerId); } catch { /* a pointer the browser does not know (a synthetic one) */ }
      root.classList.add('lifted');
      document.documentElement.classList.add('dragging');
      onStart?.();
    }
    onMove(dx, dy);
  });
  const end = (e) => {
    if (!press || e.pointerId !== press.id) return;
    if (dragging) {
      swallow = true;
      setTimeout(() => { swallow = false; }, 0);
      root.classList.remove('lifted');
      document.documentElement.classList.remove('dragging');
      onEnd?.();
    }
    press = null;
    dragging = false;
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('lostpointercapture', end);
  if (handle && onReset) {
    root.addEventListener('dblclick', (e) => { if (e.target.closest(handle)) onReset(); });
  }
}
