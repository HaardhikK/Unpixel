import { boxCenter, boxSize, rootBox, rootMatrix, unionBox } from './geom.js';

// Chart text in one size and one family, laid out again for whatever size it is set at: words in a
// box wrap to fit it; a label beside a dot or bar keeps its side; on a timeline dates sit above the
// line and events below. When labels would touch each other or another item, the size steps down.

const NS = 'http://www.w3.org/2000/svg';
const LINE = 1.18;
const DATE = /^\s*(c\.\s*)?[-–]?\d{1,4}(s|\s*(bce?|ce|ad))?\s*$/i;
const overlap = (a, b, m = 0) => a.x0 < b.x1 + m && b.x0 < a.x1 + m && a.y0 < b.y1 + m && b.y0 < a.y1 + m;

export function createChartText(svg, model, { setAttr }) {
  // Each node's own shapes, measured once: the node boxes grow later to take in their text.
  const owners = new Map(), shapes = new Map();
  for (const n of model.nodes) {
    for (const t of n.texts) owners.set(t, n);
    shapes.set(n, unionBox(n.shapes.map((el) => rootBox(svg, el))) || n.box);
  }
  const all = [
    ...model.nodes.flatMap((n) => n.texts),
    ...model.edges.flatMap((e) => e.texts),
    ...model.groups.flatMap((g) => g.items.filter((i) => i.role === 'text').map((i) => i.el)),
  ];
  if (!all.length) return null;
  const contents = new Map(all.map((t) => [t, t.textContent]));

  // A block is the lines of one label: the texts of one group, one under the other.
  const blocks = [];
  for (const t of all) {
    const prev = blocks.at(-1);
    if (prev && prev.els[0].parentElement === t.parentElement && owners.get(t) === prev.owner
      && Math.abs(+t.getAttribute('x') - +prev.els[0].getAttribute('x')) < 0.5) prev.els.push(t);
    else blocks.push({ els: [t], owner: owners.get(t) || null });
  }
  const timeline = model.rail && Math.abs(model.rail.track.end.x - model.rail.track.start.x) > Math.abs(model.rail.track.end.y - model.rail.track.start.y);
  const railY = timeline ? model.rail.track.start.y : 0;
  const sizes = [];
  for (const b of blocks) {
    const [p] = b.els, m = rootMatrix(svg, p), k = Math.hypot(m.a, m.b) || 1;
    b.primary = p;
    b.lines = b.els.map((t) => t.textContent.trim()).filter(Boolean);
    b.words = b.lines.join(' ').split(/\s+/).filter(Boolean);
    b.weight = getComputedStyle(p).fontWeight;
    b.box = unionBox(b.els.map((t) => rootBox(svg, t)));
    b.anchor = { x: +p.getAttribute('x') || 0, y: +p.getAttribute('y') || 0, side: p.getAttribute('text-anchor') || 'start' };
    sizes.push((parseFloat(getComputedStyle(p).fontSize) || 11) * k);
    const n = b.owner, c = boxCenter(b.box), nb = n && shapes.get(n);
    const holder = n?.shapes.map((s) => rootBox(svg, s)).find((h) => c.x > h.x0 && c.x < h.x1 && c.y > h.y0 && c.y < h.y1 && h.y1 - h.y0 > (b.box.y1 - b.box.y0) / b.lines.length);
    if (holder) { b.place = 'in'; b.holder = holder; continue; }
    if (!n || !n.shapes.length) { b.place = 'fixed'; continue; }
    if (timeline && boxSize(nb).w < 24 && boxSize(nb).h < 24) { b.onRail = true; b.place = DATE.test(b.words.join(' ')) || p.dataset.role === 'value' ? 'above' : 'below'; continue; }
    const o = boxCenter(nb), dx = c.x - o.x, dy = c.y - o.y;
    b.place = Math.abs(dy) * 1.2 >= Math.abs(dx) ? (dy < 0 ? 'above' : 'below') : dx < 0 ? 'left' : 'right';
  }
  for (const t of all) if (!blocks.some((b) => b.primary === t)) t.textContent = '';
  const base = sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)];
  const others = model.nodes.map((n) => ({ n, box: shapes.get(n) }));
  // Room each timeline label has: most of the distance to its nearest neighbour.
  const stops = timeline ? model.nodes.map((n) => boxCenter(shapes.get(n)).x).sort((a, b) => a - b) : [];
  const roomAt = (x) => {
    const gaps = stops.map((s) => Math.abs(s - x)).filter((d) => d > 1);
    return gaps.length ? Math.min(...gaps) * 0.9 : Infinity;
  };

  const probe = document.createElementNS(NS, 'text');
  probe.setAttribute('class', 'flow-text flow-added');
  probe.setAttribute('font-size', '100');
  const widths = new Map();
  const width = (s, weight) => {
    const key = weight + '|' + s;
    if (!widths.has(key)) {
      probe.style.fontWeight = weight;
      probe.textContent = s;
      widths.set(key, probe.getComputedTextLength() / 100);
    }
    return widths.get(key);
  };
  // Words broken into the fewest lines no wider than `max` (at size 1).
  const wrap = (words, weight, max) => {
    const lines = [];
    for (const w of words) {
      const next = lines.length ? `${lines.at(-1)} ${w}` : w;
      if (lines.length && width(next, weight) <= max) lines[lines.length - 1] = next;
      else lines.push(w);
    }
    return lines;
  };
  // The largest size at which a block fits its box, over every way of breaking it into one to three lines.
  const inner = (h) => ({ w: (h.x1 - h.x0) * 0.88, h: (h.y1 - h.y0) * 0.8 });
  const largest = (b) => {
    const room = inner(b.holder);
    let best = 0;
    for (let n = 1; n <= Math.min(3, b.words.length); n++) {
      const lines = balanced(b.words, n, (s) => width(s, b.weight));
      best = Math.max(best, Math.min(room.w / Math.max(...lines.map((l) => width(l, b.weight))), room.h / ((n - 1) * LINE + 1)));
    }
    return best;
  };

  function write(b, lines, size, x, y, side) {
    const p = b.primary, m = rootMatrix(svg, p.parentElement).inverse(), k = Math.hypot(m.a, m.b) || 1;
    const at = new DOMPoint(x, y).matrixTransform(m);
    setAttr(p, 'font-size', (size * k).toFixed(2));
    setAttr(p, 'x', at.x.toFixed(2));
    setAttr(p, 'y', at.y.toFixed(2));
    setAttr(p, 'text-anchor', side);
    p.textContent = '';
    lines.forEach((line, i) => {
      const t = document.createElementNS(NS, 'tspan');
      t.setAttribute('x', at.x.toFixed(2));
      if (i) t.setAttribute('dy', (LINE * size * k).toFixed(2));
      t.textContent = line;
      p.append(t);
    });
  }

  function place(b, s) {
    const gap = 0.45 * s, nb = b.owner && shapes.get(b.owner), c = nb && boxCenter(nb);
    let lines = b.lines;
    if (b.place === 'in') {
      const room = inner(b.holder);
      lines = wrap(b.words, b.weight, room.w / s);
      if (lines.length > 3 || (lines.length - 1) * LINE * s + s > room.h) lines = balanced(b.words, Math.min(3, b.words.length), (w) => width(w, b.weight));
      const h = boxCenter(b.holder);
      return write(b, lines, s, h.x, h.y - ((lines.length - 1) / 2) * LINE * s + 0.35 * s, 'middle');
    }
    if (b.place === 'fixed') return write(b, lines, s, ...rootPoint(b), b.anchor.side);
    if (b.place === 'above' || b.place === 'below') {
      const room = b.onRail ? roomAt(c.x) : Infinity;
      lines = Number.isFinite(room) ? wrap(b.words, b.weight, room / s) : b.words.length > 1 && width(b.words.join(' '), b.weight) > 9 ? balanced(b.words, 2, (w) => width(w, b.weight)) : [b.words.join(' ')];
      const edge = b.onRail ? railY + (b.place === 'above' ? -1 : 1) * boxSize(nb).h / 2 : b.place === 'above' ? nb.y0 : nb.y1;
      const y = b.place === 'above' ? edge - gap - 0.25 * s - (lines.length - 1) * LINE * s : edge + gap + 0.8 * s;
      return write(b, lines, s, c.x, y, 'middle');
    }
    lines = b.words.length > 1 && width(b.words.join(' '), b.weight) > 9 ? balanced(b.words, 2, (w) => width(w, b.weight)) : [b.words.join(' ')];
    const x = b.place === 'left' ? nb.x0 - gap : nb.x1 + gap;
    return write(b, lines, s, x, c.y - ((lines.length - 1) / 2) * LINE * s + 0.35 * s, b.place === 'left' ? 'end' : 'start');
  }
  // A fixed label's own anchor point, in root units.
  const rootPoint = (b) => {
    const q = new DOMPoint(b.anchor.x, b.anchor.y).matrixTransform(rootMatrix(svg, b.primary.parentElement));
    return [q.x, q.y];
  };

  const clashes = () => {
    const boxes = blocks.map((b) => rootBox(svg, b.primary));
    return boxes.some((a, i) => boxes.some((o, j) => j > i && overlap(a, o, 1))
      || others.some(({ n, box }) => n !== blocks[i].owner && blocks[i].place !== 'fixed' && overlap(a, box)));
  };

  let size = base;
  return {
    get size() { return size; },
    base,
    // Every label at `target` (picture units), or smaller where boxes or neighbours demand it.
    layout(target) {
      svg.append(probe);
      const limit = Math.min(...blocks.filter((b) => b.place === 'in').map(largest));
      let s = Math.min(target, limit);
      for (let round = 0; round < 8; round++) {
        blocks.forEach((b) => place(b, s));
        if (!clashes()) break;
        s *= 0.92;
      }
      probe.remove();
      size = s;
    },
    destroy() {
      probe.remove();
      for (const [t, c] of contents) t.textContent = c;
    },
  };
}

// The words in `n` lines of as even a width as can be.
function balanced(words, n, width) {
  if (n <= 1 || words.length <= 1) return [words.join(' ')];
  let best = null;
  const go = (from, left, acc) => {
    if (left === 1) {
      const lines = [...acc, words.slice(from).join(' ')];
      const w = Math.max(...lines.map(width));
      if (!best || w < best.w) best = { w, lines };
      return;
    }
    for (let i = from + 1; i <= words.length - left + 1; i++) go(i, left - 1, [...acc, words.slice(from, i).join(' ')]);
  };
  go(0, Math.min(n, words.length), []);
  return best.lines;
}
