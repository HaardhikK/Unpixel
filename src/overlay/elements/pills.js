import { el, settle, whenDone } from '../motion.js';
import { pill } from './edge.js';

const BUBBLE = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 2.5h8a1.5 1.5 0 0 1 1.5 1.5v4.5A1.5 1.5 0 0 1 11 10H6.5L3.6 12.3V10H3A1.5 1.5 0 0 1 1.5 8.5V4A1.5 1.5 0 0 1 3 2.5Z" '
  + 'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const CLEAR_PX = 16;
const EDGE_PX = 24;

const hits = (a, b) => a.x < b.x + b.w + CLEAR_PX && b.x < a.x + a.w + CLEAR_PX && a.y < b.y + b.h + CLEAR_PX && b.y < a.y + a.h + CLEAR_PX;

// Once an answer is done: a small "× Clear" and three follow-up questions, in a clear band at the top
// centre, or under the lowest card when that band is taken. They stay until Clear or the next question.
export function createPills(root, { onAsk, onClear }) {
  const clearRow = el('div', 'pill-row');
  const askRow = el('div', 'pill-row');
  root.append(clearRow, askRow);

  const leave = (node) => whenDone(node.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-2px)' }], { duration: 240, easing: 'ease-out', fill: 'forwards' }), () => node.remove());

  // `rects` are the screen rectangles of everything on the stage. Tried in turn: the band at the top
  // centre, under the lowest card, the bottom band the stage keeps free; the first that touches
  // nothing wins.
  function place(rects) {
    root.classList.remove('below');
    Object.assign(root.style, { left: '', top: '' });
    const r = root.getBoundingClientRect();
    const fits = (x, y) => !rects.some((o) => hits({ x, y, w: r.width, h: r.height }, o));
    if (fits(r.left, r.top)) return;
    // Lined up under a card (the lowest one first), never under a lone photo; 24 px off the screen's edges.
    const cardsFirst = rects.filter((o) => o.card).sort((a, b) => b.y + b.h - (a.y + a.h));
    const lowest = rects.reduce((a, o) => (o.y + o.h > a.y + a.h ? o : a), rects[0]);
    const clampX = (x) => Math.max(EDGE_PX, Math.min(innerWidth - r.width - EDGE_PX, x));
    const spots = [
      ...cardsFirst.map((c) => ({ x: clampX(c.x), y: c.y + c.h + CLEAR_PX })),
      { x: clampX(lowest.x), y: lowest.y + lowest.h + CLEAR_PX },
      { x: clampX(rects[0].x), y: innerHeight - r.height - EDGE_PX },
      { x: innerWidth - r.width - EDGE_PX, y: innerHeight - r.height - EDGE_PX },
    ].filter((p) => p.y + r.height <= innerHeight - 4);
    const spot = spots.find((p) => fits(p.x, p.y)) || spots[0];
    if (!spot) return;
    root.classList.add('below');
    Object.assign(root.style, { left: spot.x + 'px', top: spot.y + 'px' });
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
    [...clearRow.children, ...askRow.children].forEach(leave);
  }

  function render(followups, rects) {
    clearRow.replaceChildren();
    askRow.replaceChildren();
    const clear = el('button', 'pill hit clear');
    clear.type = 'button';
    clear.append(el('span', 'pill-x', '×'), el('span', 'pill-text', 'Clear'));
    clear.addEventListener('click', () => onClear());
    clearRow.append(clear);
    followups.slice(0, 3).forEach((text) => {
      const b = el('button', 'pill hit ask');
      b.type = 'button';
      const icon = el('span', 'pill-icon');
      icon.innerHTML = BUBBLE;
      b.append(icon, el('span', 'pill-text', text));
      b.addEventListener('click', () => onAsk(text));
      askRow.append(b);
    });
    const all = [clear, ...askRow.children];
    all.forEach((b, i) => pill(b, i ? b.textContent : 'clear'));
    all.forEach((b) => { b.style.opacity = '0'; });
    place(rects);
    all.forEach((b, i) => settle(b, { delay: i * 90, dy: 6, duration: 240 }));
  }

  return {
    show(followups = [], rects = []) {
      if (!busy()) {
        waiting = null;
        return render(followups, rects);
      }
      hide();
      if (followups.length) waiting = [followups, rects];
    },
    hide,
    // Something on the stage was moved: find the pills a clear place again.
    reflow(rects = []) { if (clearRow.children.length || askRow.children.length) place(rects); },
  };
}
