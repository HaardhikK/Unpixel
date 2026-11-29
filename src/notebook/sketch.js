// Hand-drawn marks as inline SVG, shared by the notebook and the overlay (no imports; pair with theme.css).
// Path data (strings, in a w×h box, deterministic per `key`):
//   roughRect(w, h, { r, key, passes, wobble }) → [d, d]   two pencil passes; r = h / 2 makes a pill
//   stroke(x1, y1, x2, y2, { key, bow, wobble }) → d       one slightly bowed pen/pencil line
//   hatch(w, h, { key, gap, angle, inset }) → d            short parallel strokes filling the box
//   arrow(x1, y1, x2, y2, { key, bend }) → [shaft, head]   thin curved arrow with an open head
//   tick(size, { key }) → d · cross(size, { key }) → d · loop(w, h, { key }) → d   (loose circle)
//   rng(key) → () => number in [0, 1)                       the seeded generator behind them
// Elements: svg(attrs) and path(d, class) (pathLength 1, stroke from CSS, currentColor);
//   sketch(host, (w, h) => [[d, class], …], { key, cls }) lays an SVG over a positioned host and redraws
//   only when its size changes; with `key` it draws on once (class sk-draw), never again.
//   inkButton(label, onclick, { key, cls }) the one action button; annotation(text, { cls, box, from, to }).
// Stroke classes (theme.css): sk-pencil, sk-light, sk-pen, sk-blue, sk-fill, sk-right, sk-wrong.
const NS = 'http://www.w3.org/2000/svg';
const still = matchMedia('(prefers-reduced-motion: reduce)');

function hash(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return h >>> 0;
}

// A small seeded generator (mulberry32): the same key gives the same numbers.
export function rng(key) {
  let a = hash(key);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n) => Math.round(n * 10) / 10;

// A smooth path through points (Catmull-Rom as cubic curves).
function smooth(pts) {
  if (pts.length < 2) return '';
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] ?? pts[i], pts[i], pts[i + 1], pts[i + 2] ?? pts[i + 1]];
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d;
}

// A point at distance `s` along a rounded rectangle's edge (clockwise from the top-left straight),
// with the outward normal there.
function along(w, h, r, s) {
  const lw = w - 2 * r, lh = h - 2 * r, q = (Math.PI * r) / 2;
  const segs = [
    [lw, (t) => [r + t, 0, 0, -1]],
    [q, (t) => { const a = -Math.PI / 2 + (t / q) * (Math.PI / 2); return [w - r + r * Math.cos(a), r + r * Math.sin(a), Math.cos(a), Math.sin(a)]; }],
    [lh, (t) => [w, r + t, 1, 0]],
    [q, (t) => { const a = (t / q) * (Math.PI / 2); return [w - r + r * Math.cos(a), h - r + r * Math.sin(a), Math.cos(a), Math.sin(a)]; }],
    [lw, (t) => [w - r - t, h, 0, 1]],
    [q, (t) => { const a = Math.PI / 2 + (t / q) * (Math.PI / 2); return [r + r * Math.cos(a), h - r + r * Math.sin(a), Math.cos(a), Math.sin(a)]; }],
    [lh, (t) => [0, h - r - t, -1, 0]],
    [q, (t) => { const a = Math.PI + (t / q) * (Math.PI / 2); return [r + r * Math.cos(a), r + r * Math.sin(a), Math.cos(a), Math.sin(a)]; }],
  ];
  const total = segs.reduce((n, [len]) => n + len, 0);
  let t = ((s % total) + total) % total;
  for (const [len, at] of segs) {
    if (t <= len) return at(t);
    t -= len;
  }
  return segs[0][1](0);
}

// A rough outline of a w×h box with corner radius r: two passes, each starting somewhere near the
// top-left and running a little past where it began, the way a hand closes a shape.
export function roughRect(w, h, { r = 8, key = '', passes = 2, wobble = 0.9 } = {}) {
  const rand = rng(`rect:${key}`);
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const perimeter = 2 * (w + h - 4 * r) + 2 * Math.PI * r;
  const out = [];
  for (let p = 0; p < passes; p++) {
    const start = rand() * 18 - 6;
    const over = 6 + rand() * 10;
    const amp = wobble * (p ? 1.15 : 0.8);
    const phase = rand() * 6.28, freq = 0.018 + rand() * 0.012;
    const drift = (rand() - 0.5) * 1.2;
    const step = 10;
    const pts = [];
    for (let s = 0; s <= perimeter + over; s += step) {
      const [x, y, nx, ny] = along(w, h, r, start + s);
      const k = amp * Math.sin((start + s) * freq + phase) + (rand() - 0.5) * 0.5 + drift;
      pts.push([x + nx * k, y + ny * k]);
    }
    out.push(smooth(pts));
  }
  return out;
}

// One pen or pencil stroke from a to b, slightly bowed and uneven.
export function stroke(x1, y1, x2, y2, { key = '', bow = 1.2, wobble = 0.6 } = {}) {
  const rand = rng(`line:${key}`);
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
  const n = Math.max(2, Math.round(len / 18));
  const b = (rand() - 0.5) * 2 * bow;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const k = b * Math.sin(Math.PI * t) + (i && i < n ? (rand() - 0.5) * wobble : 0);
    pts.push([x1 + (x2 - x1) * t + nx * k, y1 + (y2 - y1) * t + ny * k]);
  }
  return smooth(pts);
}

// Short parallel strokes filling a w×h area (inset by `inset`), at `angle` degrees, `gap` apart.
export function hatch(w, h, { key = '', gap = 4, angle = 58, inset = 2 } = {}) {
  const rand = rng(`hatch:${key}`);
  const a = (angle * Math.PI) / 180, dx = Math.cos(a), dy = -Math.sin(a);
  const x0 = inset, y0 = inset, x1 = w - inset, y1 = h - inset;
  const lead = (y1 - y0) / Math.tan(a);
  let d = '';
  for (let c = -lead + gap / 2; c < x1 - x0; c += gap * (0.85 + rand() * 0.3)) {
    // A line from (x0 + c, y1) going up and right, clipped to the box.
    const px = x0 + c;
    const t0 = Math.max(0, (x0 - px) / dx), t1 = Math.min((y0 - y1) / dy, (x1 - px) / dx);
    const t = t1 - t0;
    if (!(t > 0)) continue;
    const cut0 = t0 + rand() * 0.12 * t, cut1 = rand() * 0.12 * t;
    const ax = px + dx * cut0, ay = y1 + dy * cut0;
    const bx = px + dx * (t1 - cut1), by = y1 + dy * (t1 - cut1);
    if (Math.hypot(bx - ax, by - ay) < 2) continue;
    d += `M${f(ax)} ${f(ay)}L${f(bx + (rand() - 0.5) * 0.6)} ${f(by + (rand() - 0.5) * 0.6)}`;
  }
  return d;
}

// A thin curved pen arrow from a to b, bending to one side, with a small open head at b.
export function arrow(x1, y1, x2, y2, { key = '', bend = 0.3 } = {}) {
  const rand = rng(`arrow:${key}`);
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
  const k = bend * len;
  const cx = (x1 + x2) / 2 + nx * k, cy = (y1 + y2) / 2 + ny * k;
  const shaft = `M${f(x1)} ${f(y1)}Q${f(cx)} ${f(cy)} ${f(x2)} ${f(y2)}`;
  // The head follows the curve's direction where it arrives.
  const tx = x2 - cx, ty = y2 - cy, tl = Math.hypot(tx, ty) || 1;
  const ux = tx / tl, uy = ty / tl, size = 6 + rand() * 1.5;
  const wing = (s) => {
    const a = s * (0.5 + rand() * 0.12);
    const wx = -(ux * Math.cos(a) - uy * Math.sin(a)) * size, wy = -(ux * Math.sin(a) + uy * Math.cos(a)) * size;
    return `M${f(x2 + wx)} ${f(y2 + wy)}L${f(x2)} ${f(y2)}`;
  };
  return [shaft, wing(1) + wing(-1)];
}

// A quick tick inside a size×size square: short down-stroke, long up-stroke.
export function tick(size, { key = '' } = {}) {
  const rand = rng(`tick:${key}`), j = () => (rand() - 0.5) * size * 0.06;
  const a = [size * 0.12 + j(), size * 0.55 + j()], b = [size * 0.4 + j(), size * 0.84 + j()], c = [size * 0.9 + j(), size * 0.14 + j()];
  return `M${f(a[0])} ${f(a[1])}Q${f(a[0] + size * 0.12)} ${f(a[1] + size * 0.1)} ${f(b[0])} ${f(b[1])}Q${f(b[0] + size * 0.14)} ${f(b[1] - size * 0.36)} ${f(c[0])} ${f(c[1])}`;
}

// A small cross: two strokes, each slightly bowed.
export function cross(size, { key = '' } = {}) {
  const m = size * 0.16;
  return stroke(m, m, size - m, size - m, { key: `${key}a`, bow: size * 0.06, wobble: 0 })
    + stroke(size - m, m * 1.2, m * 0.9, size - m, { key: `${key}b`, bow: size * 0.06, wobble: 0 });
}

// A loose ellipse round a w×h box that goes round a little more than once and does not quite meet.
export function loop(w, h, { key = '' } = {}) {
  const rand = rng(`loop:${key}`);
  const cx = w / 2, cy = h / 2, rx = w / 2, ry = h / 2;
  const start = -2.2 + rand() * 0.4, turn = Math.PI * 2 * (1.08 + rand() * 0.06);
  const pts = [];
  for (let i = 0; i <= 28; i++) {
    const t = start + (turn * i) / 28;
    const grow = 1 + (i / 28) * 0.07 + (rand() - 0.5) * 0.02;
    pts.push([cx + Math.cos(t) * rx * grow, cy + Math.sin(t) * ry * grow * (1 - (i / 28) * 0.04)]);
  }
  return smooth(pts);
}

// ---- in the page ---------------------------------------------------------------------------------

const drawnOnce = new Set();
const redraws = new WeakMap();
const sizes = new ResizeObserver((entries) => {
  for (const e of entries) redraws.get(e.target)?.();
});

export function svg(attrs = {}) {
  const n = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ 'aria-hidden': 'true', focusable: 'false', ...attrs })) n.setAttribute(k, String(v));
  return n;
}

export function path(d, cls) {
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  if (cls) p.setAttribute('class', cls);
  p.setAttribute('pathLength', '1');
  return p;
}

// Lays a sketch over `host` (sized to it, redrawn only when its size changes). `draw(w, h)` returns
// [d, class] pairs. With `key`, the strokes draw themselves on the first time that key is shown.
export function sketch(host, draw, { key = null, cls = 'sk' } = {}) {
  const layer = svg({ class: cls });
  host.prepend(layer);
  let last = '';
  const paint = () => {
    const w = host.offsetWidth, h = host.offsetHeight;
    if (!w || !h || `${w}x${h}` === last) return;
    last = `${w}x${h}`;
    layer.setAttribute('viewBox', `0 0 ${w} ${h}`);
    layer.setAttribute('width', w);
    layer.setAttribute('height', h);
    layer.replaceChildren(...draw(w, h).filter(([d]) => d).map(([d, c]) => path(d, c)));
    if (key != null && !drawnOnce.has(key)) {
      drawnOnce.add(key);
      if (!still.matches) layer.classList.add('sk-draw');
    }
  };
  redraws.set(host, paint);
  sizes.observe(host);
  return layer;
}

// The one action button: a rough pencil pill with pen-weight text. Hover and focus darken the
// pencil; a press fills it with hatching for a moment.
export function inkButton(label, onclick, { key = label, cls = '' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `ink ${cls}`.trim();
  const text = document.createElement('span');
  text.textContent = label;
  b.append(text);
  b.addEventListener('click', onclick);
  b.addEventListener('pointerdown', () => {
    b.classList.add('pressed');
    setTimeout(() => b.classList.remove('pressed'), 120);
  });
  sketch(b, (w, h) => [
    [hatch(w, h, { key, gap: 3.2, inset: 4 }), 'sk-fill'],
    ...roughRect(w, h, { r: h / 2, key }).map((d, i) => [d, i ? 'sk-pencil sk-light' : 'sk-pencil']),
  ]);
  return b;
}

// A small handwritten blue-pen note with a curved arrow. `from`/`to` are the arrow's ends inside a
// w×h box placed by CSS (`cls`); it draws itself on once per `key`.
export function annotation(text, { cls, box: [w, h], from, to, bend = 0.35, key = text }) {
  const node = document.createElement('div');
  node.className = `ann ${cls}`;
  node.setAttribute('aria-hidden', 'true');
  const words = document.createElement('span');
  words.className = 'ann-text';
  words.textContent = text;
  const mark = svg({ class: 'ann-arrow', viewBox: `0 0 ${w} ${h}`, width: w, height: h });
  mark.append(...arrow(...from, ...to, { key, bend }).map((d) => path(d, 'sk-blue')));
  if (!drawnOnce.has(`ann:${key}`)) {
    drawnOnce.add(`ann:${key}`);
    if (!still.matches) node.classList.add('sk-draw');
  }
  node.append(words, mark);
  return node;
}
