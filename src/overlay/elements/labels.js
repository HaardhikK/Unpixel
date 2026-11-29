import { rem } from '../motion.js';

const NS = 'http://www.w3.org/2000/svg';
const GAP = 6;
const CELL = 3;
const AIR = 8;
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

const svgEl = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

// One small canvas for every coverage test, cleared and sized per use.
let canvas = null;
function scratch(w, h) {
  canvas ||= document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.setTransform(1, 0, 0, 1, 0, 0);
  return g;
}

const ends = (d) => {
  const nums = (d.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) || []).map(Number);
  return nums.length >= 4 ? { a: { x: nums[0], y: nums[1] }, b: { x: nums.at(-2), y: nums.at(-1) } } : null;
};

// F13's label layer on a drawing (halo, leaders, dots, text after the components) is drawn for
// its own scale and ends up a few pixels high in a card. Keep what each label says and the point
// on the part it names, and remove the layer; the app draws the labels itself at a readable size.
export function takeLabels(svg) {
  const outside = (n) => !n.closest('[data-component-id]');
  const texts = [...svg.querySelectorAll('text')].filter(outside);
  if (!texts.length) return [];
  const leaders = new Map();
  for (const p of svg.querySelectorAll('path')) {
    if (!outside(p)) continue;
    const e = ends(p.getAttribute('d') || '');
    if (e) leaders.set(p.getAttribute('d'), e);
  }
  const units = [];
  for (const t of texts) {
    const x = +t.getAttribute('x'), y = +t.getAttribute('y');
    const size = parseFloat(t.getAttribute('font-size') || t.closest('[font-size]')?.getAttribute('font-size')) || 20;
    const prev = units.at(-1);
    if (prev && Math.abs(prev.x - x) < 0.5 && y > prev.lastY && y - prev.lastY < size * 1.7) {
      prev.lines.push(t.textContent.trim());
      prev.lastY = y;
    } else {
      units.push({ x, y: y - size * 0.35, lastY: y, lines: [t.textContent.trim()] });
    }
  }
  const free = [...leaders.values()];
  const out = units.map((u) => {
    let best = -1, bestD = Infinity;
    free.forEach((l, i) => {
      const d = Math.hypot(l.a.x - u.x, l.a.y - u.y);
      if (d < bestD) { bestD = d; best = i; }
    });
    const leader = best >= 0 ? free.splice(best, 1)[0] : null;
    return { lines: u.lines.filter(Boolean), at: { x: u.x, y: u.y }, tip: leader ? leader.b : null };
  }).filter((u) => u.lines.length);

  const layer = [...svg.querySelectorAll('path, circle, text')].filter(outside);
  for (const n of layer) {
    let g = n.parentElement;
    n.remove();
    while (g && g !== svg && !g.children.length) {
      const up = g.parentElement;
      g.remove();
      g = up;
    }
  }
  return out;
}

// The app's own labels in pixel space over the picture box, at a fixed readable size. Each label
// sits just outside the drawing on the side nearest its part, its dot on the part's own edge and its
// leader short and straight. The drawing is scaled so drawing and labels fit the box together.
export function createLabelLayer(units, box, drawing) {
  const root = svgEl('svg', { class: 'pic-labels', 'aria-hidden': 'true' });
  box.append(root);
  const size = Math.max(13, rem() * 0.95);
  const line = Math.round(size * 1.3);

  const items = units.map((u) => {
    const g = svgEl('g');
    const halo = svgEl('path', { class: 'lb-halo' });
    const leader = svgEl('path', { class: 'lb-leader' });
    // Arrowhead from the bundled F13 timeline, with its tip moved to the origin.
    const dot = svgEl('path', { class: 'lb-dot', d: 'M0 0L-7 2.75L-7 -2.75Z' });
    const texts = u.lines.map((s) => {
      const t = svgEl('text', { class: 'lb-text', 'font-size': size.toFixed(1) });
      t.textContent = s;
      return t;
    });
    g.append(halo, leader, dot, ...texts);
    root.append(g);
    const widths = texts.map((t) => t.getComputedTextLength());
    return { ...u, halo, leader, dot, texts, widths, width: Math.max(...widths), height: texts.length * line };
  });

  const comps = [...drawing.querySelectorAll('g[data-component-id]')];
  const paths = (list) => list.flatMap((g) => [...g.querySelectorAll('path')]);
  const toUser = (n) => drawing.getScreenCTM().inverse().multiply(n.getScreenCTM());
  const named = new Map(items.map((it) => [it, comps.filter((g) => g.dataset.name === it.lines.join(' ').toLowerCase())]));

  // Which CELL-sized squares of the drawing rect the given paths cover; `hit` is the path under `tip`.
  function cover(list, s, v, dw, dh, tip) {
    const W = Math.max(1, Math.ceil(dw / CELL)), H = Math.max(1, Math.ceil(dh / CELL));
    const g = scratch(W, H);
    let hit = null;
    for (const p of list) {
      const m = toUser(p);
      g.setTransform(s / CELL, 0, 0, s / CELL, -v.x * s / CELL, -v.y * s / CELL);
      g.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      const shape = new Path2D(p.getAttribute('d') || '');
      const rule = p.getAttribute('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero';
      g.fill(shape, rule);
      if (tip && !hit) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.transform(m.a, m.b, m.c, m.d, m.e, m.f);
        if (g.isPointInPath(shape, tip.x, tip.y, rule)) hit = p;
      }
    }
    const a = g.getImageData(0, 0, W, H).data;
    const grid = new Uint8Array(W * H);
    for (let k = 0; k < grid.length; k++) grid[k] = a[k * 4 + 3] > 40 ? 1 : 0;
    return { grid, W, H, hit };
  }

  function place(s, v, x0, y0, dw, dh) {
    const all = cover(paths(comps), s, v, dw, dh);
    const at = (m, x, y) => x >= 0 && y >= 0 && x < m.W && y < m.H && m.grid[y * m.W + x] === 1;
    const boxes = [];
    for (const it of items) {
      const tip = it.tip || it.at;
      let own = named.get(it);
      if (!own.length && it.tip) {
        const found = cover(paths(comps), s, v, dw, dh, tip).hit;
        own = found ? [found.closest('g[data-component-id]')] : [];
      }
      const part = own.length ? cover(paths(own), s, v, dw, dh) : null;
      let cx = (tip.x - v.x) * s / CELL, cy = (tip.y - v.y) * s / CELL;
      if (part) {
        let n = 0, sx = 0, sy = 0;
        for (let y = 0; y < part.H; y++) for (let x = 0; x < part.W; x++) if (part.grid[y * part.W + x]) { n++; sx += x; sy += y; }
        if (n) { cx = sx / n; cy = sy / n; }
      }
      cx = Math.round(cx); cy = Math.round(cy);
      let best = null;
      for (const [dx, dy] of DIRS) {
        let x = cx, y = cy;
        if (part) while (at(part, x + dx, y + dy)) { x += dx; y += dy; }
        const edge = { x, y };
        let free = 0;
        while (free < 2 && x > -2 && y > -2 && x < all.W + 2 && y < all.H + 2) {
          x += dx; y += dy;
          free = at(all, x, y) ? 0 : free + 1;
        }
        const cost = Math.hypot(x - edge.x, y - edge.y) * CELL + (dy ? 10 : 0);
        if (!best || cost < best.cost) best = { cost, dx, dy, edge, out: { x, y } };
      }
      const E = { x: x0 + best.edge.x * CELL + CELL / 2, y: y0 + best.edge.y * CELL + CELL / 2 };
      const F = { x: x0 + best.out.x * CELL, y: y0 + best.out.y * CELL };
      let bx, by;
      if (best.dx < 0) { bx = F.x - AIR - it.width; by = E.y - it.height / 2; }
      else if (best.dx > 0) { bx = F.x + AIR; by = E.y - it.height / 2; }
      else if (best.dy < 0) { bx = E.x - it.width / 2; by = F.y - AIR - it.height; }
      else { bx = E.x - it.width / 2; by = F.y + AIR; }
      boxes.push({ it, dir: best, E, x: bx, y: by, w: it.width, h: it.height });
    }
    // Labels that would touch move apart along the side they share.
    for (let round = 0; round < 8; round++) {
      let moved = false;
      for (const a of boxes) for (const b of boxes) {
        if (a === b || a.x >= b.x + b.w + GAP || b.x >= a.x + a.w + GAP || a.y >= b.y + b.h + GAP || b.y >= a.y + a.h + GAP) continue;
        if (a.dir.dx) {
          const push = ((Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)) / 2 + GAP / 2) * (a.y <= b.y ? 1 : -1);
          a.y -= push; b.y += push;
        } else {
          const push = ((Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) / 2 + GAP / 2) * (a.x <= b.x ? 1 : -1);
          a.x -= push; b.x += push;
        }
        moved = true;
      }
      if (!moved) break;
    }
    return boxes;
  }

  // Lay drawing and labels out in a w × h box.
  function layout(w, h) {
    const v = drawing.viewBox.baseVal;
    let m = { left: 0, right: 0, top: 0, bottom: 0 }, boxes = [];
    for (let pass = 0; pass < 3; pass++) {
      const s = Math.max(0.01, Math.min((w - m.left - m.right) / v.width, (h - m.top - m.bottom) / v.height));
      const dw = v.width * s, dh = v.height * s;
      const x0 = m.left + (w - m.left - m.right - dw) / 2, y0 = m.top + (h - m.top - m.bottom - dh) / 2;
      Object.assign(drawing.style, { left: x0 + 'px', top: y0 + 'px', width: dw + 'px', height: dh + 'px' });
      boxes = place(s, v, x0, y0, dw, dh);
      const ext = (f) => Math.max(0, ...boxes.map(f)) + 2;
      m = {
        left: ext((b) => x0 - b.x),
        right: ext((b) => b.x + b.w - (x0 + dw)),
        top: ext((b) => y0 - b.y),
        bottom: ext((b) => b.y + b.h - (y0 + dh)),
      };
    }
    for (const b of boxes) {
      // Never outside the picture's box, not even by a few pixels.
      b.x = Math.max(0, Math.min(w - b.w, b.x));
      b.y = Math.max(0, Math.min(h - b.h, b.y));
      const { it, E } = b;
      it.texts.forEach((t, j) => {
        const x = b.dir.dx < 0 ? b.w - it.widths[j] : b.dir.dx > 0 ? 0 : (b.w - it.widths[j]) / 2;
        t.setAttribute('x', (b.x + x).toFixed(1));
        t.setAttribute('y', (b.y + line * (j + 0.78)).toFixed(1));
      });
      const mid = b.y + Math.min(b.h, line) / 2;
      const to = b.dir.dx < 0 ? { x: b.x + b.w + 3, y: mid } : b.dir.dx > 0 ? { x: b.x - 3, y: mid }
        : b.dir.dy < 0 ? { x: b.x + b.w / 2, y: b.y + b.h + 2 } : { x: b.x + b.w / 2, y: b.y - 2 };
      const d = `M${to.x.toFixed(1)} ${to.y.toFixed(1)}L${E.x.toFixed(1)} ${E.y.toFixed(1)}`;
      it.leader.setAttribute('d', d);
      it.halo.setAttribute('d', d);
      const angle = Math.atan2(E.y - to.y, E.x - to.x) * 180 / Math.PI;
      it.dot.setAttribute('transform', `translate(${E.x} ${E.y}) rotate(${angle})`);
      it.dot.style.display = it.tip ? '' : 'none';
    }
  }

  return {
    layout,
    // What the reveal needs to show each label with its part.
    labels: items.map((it) => ({
      text: it.lines.join(' '),
      tip: it.tip || it.at,
      leaders: [it.halo, it.leader],
      dots: it.tip ? [it.dot] : [],
      texts: it.texts,
    })),
  };
}
