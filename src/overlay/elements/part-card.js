import { el } from '../motion.js';
import { edge, pill } from './edge.js';
import { holdLayers } from './layers.js';

const PARTS = '[data-component-id][data-name], [data-part][data-name]';
const GAP = 14;
const EDGE = 12;
const MAX_CONTEXT = 600;

const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);

// What the narration said about a part: the spoken sentences that share a word with its name.
function contextFor(part, says) {
  const want = words(part);
  const sentences = says.flatMap((s) => String(s || '').split(/(?<=[.!?])\s+/));
  const hits = sentences.filter((s) => { const have = new Set(words(s)); return want.some((w) => have.has(w)); });
  return hits.slice(0, 3).join(' ').slice(0, MAX_CONTEXT);
}

const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

function rectOf(nodes) {
  const rs = nodes.map((n) => n.getBoundingClientRect()).filter((r) => r.width || r.height);
  if (!rs.length) return null;
  const left = Math.min(...rs.map((r) => r.left)), top = Math.min(...rs.map((r) => r.top));
  const right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

// Clicking a named part of a picture opens a small note beside it: the part's name and a line or two
// on what it does here, asked of main without touching the answer that is playing. "Ask more" asks a
// follow-up the usual way. While it is open the whole overlay takes the pointer, so a click anywhere
// else (or Esc) closes it; only one is open at a time.
export function watchPartCards({ bridge, lesson, onAsk, onChange }) {
  const card = el('aside', 'part-card hit');
  const name = el('h3', 'pc-name');
  const text = el('p', 'pc-text');
  const more = el('button', 'pc-more', 'Ask more');
  more.type = 'button';
  card.append(name, text, more);
  document.body.append(card);
  edge(card, { r: 12, key: 'part note' });
  pill(more, 'ask more');

  let open = null;
  let asked = 0;

  // Beside the picture (12 px clear of it) level with the part, on whichever side is free; only when
  // no side is, beside the part itself. Never on the pills, the part or its hover tag.
  function place() {
    if (!open) return;
    const r = rectOf(open.nodes) || open.rect;
    open.rect = r;
    const pic = open.svg.getBoundingClientRect();
    const w = card.offsetWidth, h = card.offsetHeight;
    const midX = r.left + r.width / 2 - w / 2, midY = r.top + r.height / 2 - h / 2;
    const grow = (b, k) => ({ left: b.left - k, top: b.top - k, right: b.right + k, bottom: b.bottom + k });
    const avoid = [...document.querySelectorAll('.pills .pill, .stage .photo')].map((p) => grow(p.getBoundingClientRect(), 12));
    const tag = document.querySelector('.name-tag.on');
    if (tag) avoid.push(grow(tag.getBoundingClientRect(), 8));
    const clearPic = grow(pic, EDGE);
    const spots = [
      [pic.right + EDGE, midY], [pic.left - EDGE - w, midY], [midX, pic.top - EDGE - h], [midX, pic.bottom + EDGE],
      [r.right + GAP, midY], [r.left - GAP - w, midY], [midX, r.top - GAP - h], [midX, r.bottom + GAP],
    ].map(([x, y]) => {
      const cx = Math.max(EDGE, Math.min(innerWidth - EDGE - w, x));
      const cy = Math.max(EDGE, Math.min(innerHeight - EDGE - h, y));
      const box = { left: cx, top: cy, right: cx + w, bottom: cy + h };
      const onAvoid = avoid.reduce((s, p) => s + overlap(box, p), 0);
      return { x: cx, y: cy, cost: 50 * onAvoid + 40 * overlap(box, grow(r, GAP)) + 2 * overlap(box, clearPic) + Math.hypot(cx - x, cy - y) * h * 0.2 };
    });
    const best = spots.reduce((a, b) => (b.cost < a.cost ? b : a));
    card.style.transform = `translate3d(${Math.round(best.x)}px, ${Math.round(best.y)}px, 0)`;
  }

  function close() {
    if (!open) return;
    open.nodes.forEach((n) => n.classList.remove('picked-part'));
    holdLayers(open.svg, false);
    open = null;
    asked = 0;
    card.classList.remove('on');
    bridge.send('part-card', { open: false });
    onChange?.();
  }

  function show(svg, part) {
    const label = part.dataset.name;
    const view = part.closest('[data-layer]');
    if (open && open.svg === svg && open.label === label && open.view === view) return;
    close();
    const nodes = [...svg.querySelectorAll(PARTS)].filter((n) => n.dataset.name === label && n.closest('[data-layer]') === view);
    open = { svg, label, view, nodes, rect: rectOf(nodes) };
    nodes.forEach((n) => n.classList.add('picked-part'));
    holdLayers(svg, true);
    name.textContent = label;
    text.textContent = '…';
    text.hidden = false;
    text.classList.add('waiting');
    const { subject = '', says = [] } = lesson() || {};
    asked = Date.now() % 1e9 + 1;
    bridge.send('part-info', { id: asked, subject, part: label, context: contextFor(label, says) });
    card.classList.add('on');
    place();
    bridge.send('part-card', { open: true });
    onChange?.();
  }

  bridge.on('part-info', (reply) => {
    const { id, text: said } = reply || {};
    if (!open || id !== asked) return;
    text.classList.remove('waiting');
    text.textContent = said || '';
    text.hidden = !said;
    place();
  });

  more.addEventListener('click', () => {
    const label = open?.label;
    close();
    if (label) onAsk(`Tell me more about the ${label}`);
  });

  addEventListener('click', (e) => {
    if (card.contains(e.target)) return;
    const svg = e.target.closest?.('.pic-svg');
    // The part the hover tag is naming, so the note always says the same name.
    const part = svg && (svg.querySelector('.lit-part') || e.target.closest(PARTS));
    const quiet = svg ? (svg.dataset.quiet || '').split('|') : [];
    if (part && !quiet.includes(part.dataset.name.toLowerCase())) show(svg, part);
    else close();
  });
  // Before the overlay's own Esc, which would stop the answer.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open || e.target.closest?.('.typing')) return;
    e.stopImmediatePropagation();
    close();
  }, true);
  addEventListener('resize', place);

  return { close, get isOpen() { return !!open; } };
}
