import { el, settle, whenDone } from '../motion.js';
import { pill } from './edge.js';

const BUBBLE = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 2.5h8a1.5 1.5 0 0 1 1.5 1.5v4.5A1.5 1.5 0 0 1 11 10H6.5L3.6 12.3V10H3A1.5 1.5 0 0 1 1.5 8.5V4A1.5 1.5 0 0 1 3 2.5Z" '
  + 'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const CLEAR_PX = 16;
const EDGE_PX = 24;

const hits = (a, b) => a.x < b.x + b.w + CLEAR_PX && b.x < a.x + a.w + CLEAR_PX && a.y < b.y + b.h + CLEAR_PX && b.y < a.y + a.h + CLEAR_PX;

// Once an answer is done: "× Clear" and up to three follow-up questions in one flowing row, never on
// anything else: under the lowest card (wrapping to at most three rows), else as a column right of the
// cards and photos, else one size smaller with only two questions. `taken()` gives every screen
// rectangle to keep clear of (cards, photos, the face, the status pill), read afresh at each placing.
export function createPills(root, { onAsk, onClear, taken = () => [] }) {
  const row = el('div', 'pill-row');
  root.append(row);
  root.classList.add('below');

  const leave = (node) => whenDone(node.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-2px)' }], { duration: 240, easing: 'ease-out', fill: 'forwards' }), () => node.remove());

  function place() {
    const rects = taken().filter((o) => o && o.w > 0 && o.h > 0);
    const W = innerWidth, H = innerHeight;
    // The face's resting spot at the top centre is never a place for a pill, wherever the face is now.
    rects.push({ x: W / 2 - 22, y: 0, w: 44, h: 52 });
    const things = rects.filter((o) => o.card || o.photo);
    const cards = things.filter((o) => o.card).sort((a, b) => b.y + b.h - (a.y + a.h));
    const asks = [...row.querySelectorAll('.ask')];
    const tryAt = (x, y, maxW, column) => {
      if (maxW < 80) return false;
      root.classList.toggle('column', column);
      Object.assign(root.style, { left: x + 'px', top: y + 'px', maxWidth: maxW + 'px' });
      const r = root.getBoundingClientRect();
      const rowsOk = column || r.height <= 3 * (row.firstElementChild?.offsetHeight || 30) + 2 * 10;
      const box = { x: r.left, y: r.top, w: r.width, h: r.height };
      return rowsOk && r.right <= W - 4 && r.bottom <= H - 4 && !rects.some((o) => hits(box, o));
    };
    const attempt = () => {
      for (const c of cards) {
        const x = Math.max(EDGE_PX, c.x), y = Math.ceil(c.y + c.h) + CLEAR_PX + 1;
        for (const w of [W - x - EDGE_PX, c.w]) if (tryAt(x, y, w, false)) return true;
      }
      const right = Math.ceil(Math.max(...things.map((o) => o.x + o.w), 0)) + CLEAR_PX + 1;
      const top = Math.max(EDGE_PX, Math.min(...things.map((o) => o.y), H));
      if (things.length && tryAt(right, top, W - right - EDGE_PX, true)) return true;
      if (!things.length && tryAt(EDGE_PX, H - 200, W - 2 * EDGE_PX, false)) return true;
      return false;
    };
    root.classList.remove('small');
    asks.forEach((b) => { b.hidden = false; });
    if (attempt()) return;
    root.classList.add('small');
    if (asks[2]) asks[2].hidden = true;
    if (attempt()) return;
    // Nowhere clear at all (the screen is full): only Clear, in the first clear spot under a card.
    asks.forEach((b) => { b.hidden = true; });
    if (attempt()) return;
    tryAt(EDGE_PX, H - EDGE_PX - 40, W - 2 * EDGE_PX, false);
  }

  // Clear and the follow-ups never share the top centre with the status pill: while it shows
  // Listening, Thinking or Speaking there are none, and follow-ups asked for meanwhile wait until it
  // has gone.
  const status = document.getElementById('status');
  const busy = () => ['listening', 'thinking', 'speaking'].includes(status?.dataset.state);
  let waiting = null;
  let later = 0;
  if (status) {
    new MutationObserver(() => {
      if (!waiting || busy()) return;
      clearTimeout(later);
      later = setTimeout(() => {
        const w = waiting;
        waiting = null;
        if (w && !busy()) render(...w);
      }, 200);
    }).observe(status, { attributes: true, attributeFilter: ['data-state'] });
  }

  function hide() {
    waiting = null;
    clearTimeout(later);
    [...row.children].forEach(leave);
  }

  function render(followups) {
    row.replaceChildren();
    const clear = el('button', 'pill hit clear');
    clear.type = 'button';
    clear.append(el('span', 'pill-x', '×'), el('span', 'pill-text', 'Clear'));
    clear.addEventListener('click', () => onClear());
    row.append(clear);
    followups.slice(0, 3).forEach((text) => {
      const b = el('button', 'pill hit ask');
      b.type = 'button';
      const icon = el('span', 'pill-icon');
      icon.innerHTML = BUBBLE;
      b.append(icon, el('span', 'pill-text', text));
      b.addEventListener('click', () => onAsk(text));
      row.append(b);
    });
    const all = [...row.children];
    all.forEach((b, i) => pill(b, i ? b.textContent : 'clear'));
    all.forEach((b) => { b.style.opacity = '0'; });
    place();
    all.forEach((b, i) => settle(b, { delay: i * 90, dy: 6, duration: 240 }));
  }

  return {
    show(followups = []) {
      if (!busy()) {
        waiting = null;
        return render(followups);
      }
      hide();
      if (followups.length) waiting = [followups];
    },
    hide,
    // Something on the stage was moved: find the pills a clear place again.
    reflow() { if (row.querySelector('.pill:not(.gone)')) place(); },
  };
}
