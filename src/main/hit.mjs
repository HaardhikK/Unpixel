import { screen } from 'electron';

// Click-through decided in main: the overlay reports the rectangles of its clickable elements, and the cursor
// is polled against them, so a card under the pointer is clickable even when Windows forwards no pointer
// events to the transparent window. A press holds the window clickable until it is released.
const POLL_MS = 16;
const KEEP_MS = 60;
const MAX_RECTS = 64;

export function validRects(rects) {
  if (!Array.isArray(rects)) return null;
  const out = [];
  for (const r of rects.slice(0, MAX_RECTS)) {
    const v = [r?.left, r?.top, r?.right, r?.bottom].map(Number);
    if (v.every(Number.isFinite) && v[2] > v[0] && v[3] > v[1]) out.push({ left: v[0], top: v[1], right: v[2], bottom: v[3] });
  }
  return out;
}

export function createHitTest(win, onChange) {
  let rects = [];
  let locked = false;
  let keepUntil = 0;
  let over = false;
  let timer = null;
  const tick = () => {
    if (win.isDestroyed()) return stop();
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds?.();
    if (!b) return;
    const x = p.x - b.x;
    const y = p.y - b.y;
    const inside = rects.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    if (inside) keepUntil = Date.now() + KEEP_MS;
    const next = inside || locked || Date.now() < keepUntil;
    if (next !== over) {
      over = next;
      onChange(over);
    }
  };
  function stop() { clearInterval(timer); timer = null; }
  return {
    start() { if (!timer) timer = setInterval(tick, POLL_MS); },
    stop,
    setRects(next) { rects = next; },
    lock(on) { locked = on; keepUntil = Date.now() + KEEP_MS; tick(); },
    reset() { rects = []; locked = false; keepUntil = 0; },
    get over() { return over; },
  };
}
