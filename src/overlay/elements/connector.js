// Hand-drawn connector arrows (F13 artwork from assets/arrows/) from one element to another.
//   const c = connect(fromEl, toEl, { layer, weight: 'thin' | 'thick', seed, color });
//   c.update() re-anchors (call it while dragging); c.remove() fades it out; c.el is its <g>.
// The artwork is bent along a gentle curve that keeps clear of both elements; its ink stays the same
// thickness at any length. At most MAX connectors per layer: a new one replaces the oldest.
import { EASE_DRAW, reducedMotion, whenDone } from '../motion.js';
import { sanitizeSvg } from './svg-clean.js';

const NS = 'http://www.w3.org/2000/svg';
const BASE = new URL('../../../assets/arrows/', import.meta.url);
const MAX = 3;
const GAP = 8;
const INK = { thin: 2.2, thick: 5 }; // on-screen shaft width, px
const HEAD = { thin: 1.35, thick: 2.3 }; // head drawn larger than the shaft's scale: a 5 px shaft needs a bold head
const DRAW_MS = 520;

let variants = null;
const layers = new WeakMap();
let uid = 0;

// ---- artwork: loaded once, each SVG through the sanitiser, then measured against its centre-line ----
function load() {
  variants ??= fetch(new URL('index.json', BASE))
    .then((r) => r.json())
    .then((index) => Promise.all(index.map(async (a) => {
      const svg = sanitizeSvg(await (await fetch(new URL(a.file, BASE))).text());
      const ds = svg ? [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d') || '') : [];
      return ds.length ? measure(a, ds.flatMap(flatten)) : null;
    })))
    .then((list) => list.filter(Boolean))
    .catch(() => []);
  return variants;
}

// Absolute M/L/C/Z (what scripts/clean-arrows.mjs writes) to polygons.
function flatten(d) {
  const t = d.match(/[MLCZ]|-?[\d.]+(?:e[-+]?\d+)?/gi) || [];
  const polys = [];
  let cur = null, i = 0, cmd = '';
  const n = () => Number(t[i++]);
  while (i < t.length) {
    if (/[MLCZ]/i.test(t[i])) cmd = t[i++].toUpperCase();
    if (cmd === 'Z') { cur = null; continue; }
    if (cmd === 'M') { cur = [[n(), n()]]; polys.push(cur); cmd = 'L'; }
    else if (cmd === 'L') cur.push([n(), n()]);
    else if (cmd === 'C') {
      const p0 = cur.at(-1), a = [n(), n()], b = [n(), n()], c = [n(), n()];
      for (let k = 1; k <= 8; k++) {
        const s = k / 8, u = 1 - s;
        cur.push([u * u * u * p0[0] + 3 * u * u * s * a[0] + 3 * u * s * s * b[0] + s * s * s * c[0],
          u * u * u * p0[1] + 3 * u * u * s * a[1] + 3 * u * s * s * b[1] + s * s * s * c[1]]);
      }
    } else break;
  }
  return polys;
}

// Every outline point as (s, d): distance along the centre-line and signed offset from it.
function measure(a, polys) {
  const dense = [];
  const cl = a.centreLine;
  for (let k = 0; k < cl.length - 1; k++) for (let j = 0; j < 20; j++) {
    const f = j / 20;
    dense.push([cl[k][0] + f * (cl[k + 1][0] - cl[k][0]), cl[k][1] + f * (cl[k + 1][1] - cl[k][1])]);
  }
  dense.push(cl.at(-1));
  const acc = [0];
  for (let k = 1; k < dense.length; k++) acc.push(acc[k - 1] + Math.hypot(dense[k][0] - dense[k - 1][0], dense[k][1] - dense[k - 1][1]));
  const tan = (k) => unit(sub(dense[Math.min(k + 1, dense.length - 1)], dense[Math.max(k - 1, 0)]));
  const len = acc.at(-1);
  const half = a.thickness / 2;
  let headStart = len;
  const sd = polys.map((poly) => poly.map((p) => {
    let best = 0, bd = Infinity;
    for (let k = 0; k < dense.length; k++) {
      const dd = (p[0] - dense[k][0]) ** 2 + (p[1] - dense[k][1]) ** 2;
      if (dd < bd) { bd = dd; best = k; }
    }
    const t = tan(best), v = sub(p, dense[best]);
    const along = best === 0 || best === dense.length - 1 ? v[0] * t[0] + v[1] * t[1] : 0;
    const s = acc[best] + along, d = t[0] * v[1] - t[1] * v[0];
    if (Math.abs(d) > half * 1.7 && s > len * 0.45) headStart = Math.min(headStart, s);
    return [s, d];
  }));
  return { id: a.id, weight: a.weight, thickness: a.thickness, len, headStart, sd };
}

const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
const unit = ([x, y]) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function hash(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return h >>> 0;
}

// ---- geometry on the stage ----
function rectIn(el, origin) {
  if (!el?.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return { l: r.left - origin.left, t: r.top - origin.top, r: r.right - origin.left, b: r.bottom - origin.top };
}

// Points on the two rectangles' facing edges, `gap` px out.
function anchors(A, B, gap) {
  const gx = Math.max(B.l - A.r, A.l - B.r), gy = Math.max(B.t - A.b, A.t - B.b);
  // Overlapping or touching elements: no way between them that stays clear of both, so no arrow.
  if (Math.max(gx, gy) < gap * 2 + 6) return [];
  const cy = (R) => (R.t + R.b) / 2, cx = (R) => (R.l + R.r) / 2;
  const inset = (lo, hi) => Math.min(24, (hi - lo) / 4);
  if (gx >= gy) {
    const right = cx(B) > cx(A);
    const ya = clamp(cy(B), A.t + inset(A.t, A.b), A.b - inset(A.t, A.b));
    const yb = clamp(cy(A), B.t + inset(B.t, B.b), B.b - inset(B.t, B.b));
    return [[right ? A.r + gap : A.l - gap, ya], [right ? B.l - gap : B.r + gap, yb]];
  }
  const down = cy(B) > cy(A);
  const xa = clamp(cx(B), A.l + inset(A.l, A.r), A.r - inset(A.l, A.r));
  const xb = clamp(cx(A), B.l + inset(B.l, B.r), B.r - inset(B.l, B.r));
  return [[xa, down ? A.b + gap : A.t - gap], [xb, down ? B.t - gap : B.b + gap]];
}

// Control points for a quadratic from p to q: the preferred bulge first, then the other side, then flatter.
function bends(p, q, side) {
  const c = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const n = unit([p[1] - q[1], q[0] - p[0]]);
  const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const h = Math.min(50, c * 0.13);
  const out = [];
  for (const f of [1, 0.5, 0.2]) for (const sd of [side, -side]) out.push([m[0] + n[0] * 2 * h * f * sd, m[1] + n[1] * 2 * h * f * sd]);
  out.push(m);
  return out;
}

// True when no ink point lies on either rectangle (2 px margin).
function clear(pts, rects) {
  for (let k = 0; k < pts.length; k += 2) {
    const x = pts[k], y = pts[k + 1];
    if (rects.some((R) => x > R.l - 2 && x < R.r + 2 && y > R.t - 2 && y < R.b + 2)) return false;
  }
  return true;
}

// Arc-length lookup along the quadratic: position and unit tangent at u px, straight beyond the ends.
function arc(p, ctrl, q) {
  const N = 48, pts = [], tans = [], acc = [0];
  for (let i = 0; i <= N; i++) {
    const t = i / N, u = 1 - t;
    pts.push([u * u * p[0] + 2 * u * t * ctrl[0] + t * t * q[0], u * u * p[1] + 2 * u * t * ctrl[1] + t * t * q[1]]);
    tans.push(unit([2 * u * (ctrl[0] - p[0]) + 2 * t * (q[0] - ctrl[0]), 2 * u * (ctrl[1] - p[1]) + 2 * t * (q[1] - ctrl[1])]));
    if (i) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const L = acc[N];
  let j = 0;
  const at = (s) => {
    if (s <= 0) return [[pts[0][0] + tans[0][0] * s, pts[0][1] + tans[0][1] * s], tans[0]];
    if (s >= L) return [[pts[N][0] + tans[N][0] * (s - L), pts[N][1] + tans[N][1] * (s - L)], tans[N]];
    while (j > 0 && acc[j] > s) j--;
    while (j < N - 1 && acc[j + 1] < s) j++;
    const f = (s - acc[j]) / (acc[j + 1] - acc[j] || 1);
    const pos = [pts[j][0] + f * (pts[j + 1][0] - pts[j][0]), pts[j][1] + f * (pts[j + 1][1] - pts[j][1])];
    return [pos, unit([tans[j][0] + f * (tans[j + 1][0] - tans[j][0]), tans[j][1] + f * (tans[j + 1][1] - tans[j][1])])];
  };
  return { L, at };
}

// The artwork bent along the curve: the shaft stretches, tail cap and head keep their drawn proportions.
function warp(v, path, ink, grow) {
  let k = ink / v.thickness;
  const head = v.len - v.headStart;
  if (head * k * grow * 2.5 > path.L) k = path.L / (head * grow * 2.5);
  const hk = k * grow;
  const headPx = head * hk, shaftPx = Math.max(0, path.L - headPx);
  const map = (s) => (s <= 0 ? s * k : s < v.headStart ? (s / v.headStart) * shaftPx : shaftPx + (s - v.headStart) * hk);
  const f = (n) => Math.round(n * 10) / 10;
  const pts = [];
  let d = '', reach = 0;
  for (const poly of v.sd) {
    poly.forEach(([s, off], i) => {
      const [pos, t] = path.at(map(s));
      const o = off * (s < v.headStart ? k : hk);
      const x = f(pos[0] - t[1] * o), y = f(pos[1] + t[0] * o);
      d += `${i ? 'L' : 'M'}${x} ${y}`;
      pts.push(x, y);
      reach = Math.max(reach, Math.abs(o));
    });
    d += 'Z';
  }
  return { d, reach, pts };
}

// ---- elements ----
function layerState(layer) {
  let st = layers.get(layer);
  if (!st || !st.svg.isConnected) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'connector-layer');
    svg.setAttribute('aria-hidden', 'true');
    layer.append(svg);
    st = { svg, list: [] };
    layers.set(layer, st);
  }
  return st;
}

const STUB = { update() {}, remove() {}, el: null };

export function connect(fromEl, toEl, { layer, weight, seed, color } = {}) {
  if (!layer?.isConnected) return STUB;
  const st = layerState(layer);
  while (st.list.length >= MAX) st.list[0].remove();

  const key = hash(seed ?? `connector-${++uid}`);
  const g = document.createElementNS(NS, 'g');
  const ink = document.createElementNS(NS, 'path');
  ink.setAttribute('class', 'connector__ink');
  g.append(ink);
  g.setAttribute('class', 'connector connector--hidden');
  st.svg.append(g);

  let variant = null, mask = null, wipe = null, gone = false;

  function update() {
    if (gone || !variant) return;
    const origin = st.svg.getBoundingClientRect();
    const A = rectIn(fromEl, origin), B = rectIn(toEl, origin);
    const w = variant.weight === 'thick' ? 'thick' : 'thin';
    // The first bend and gap whose ink (head barbs included) stays off both elements.
    let path = null, out = null;
    search: for (const gap of [GAP, GAP + 6, GAP + 14]) {
      const [p, q] = A && B ? anchors(A, B, gap) : [];
      if (!p || Math.hypot(q[0] - p[0], q[1] - p[1]) < 6) break;
      for (const ctrl of bends(p, q, key & 1 ? 1 : -1)) {
        path = arc(p, ctrl, q);
        out = warp(variant, path, INK[w], HEAD[w]);
        if (clear(out.pts, [A, B])) break search;
      }
    }
    if (!out) { g.classList.add('connector--hidden'); return; }
    const { d, reach } = out;
    ink.setAttribute('d', d);
    g.classList.remove('connector--hidden');
    if (wipe) {
      const line = [];
      for (let u = -8; u <= path.L + 8; u += Math.max(4, path.L / 40)) line.push(path.at(u)[0]);
      line.push(path.at(path.L + 8)[0]);
      wipe.setAttribute('d', 'M' + line.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L'));
      wipe.setAttribute('stroke-width', String(Math.ceil(reach * 2 + 10)));
    }
  }

  function draw() {
    if (reducedMotion()) {
      update();
      g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, fill: 'backwards' });
      return;
    }
    const id = `connector-wipe-${++uid}`;
    mask = document.createElementNS(NS, 'mask');
    mask.id = id;
    for (const [k, v] of [['maskUnits', 'userSpaceOnUse'], ['x', '-5000'], ['y', '-5000'], ['width', '20000'], ['height', '20000']]) mask.setAttribute(k, v);
    wipe = document.createElementNS(NS, 'path');
    for (const [k, v] of [['fill', 'none'], ['stroke', '#fff'], ['stroke-linecap', 'butt'], ['stroke-linejoin', 'round'], ['pathLength', '1'], ['stroke-dasharray', '1 1'], ['stroke-dashoffset', '0']]) wipe.setAttribute(k, v);
    mask.append(wipe);
    st.svg.prepend(mask);
    g.setAttribute('mask', `url(#${id})`);
    update();
    const anim = wipe.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: DRAW_MS, easing: EASE_DRAW, fill: 'backwards' });
    whenDone(anim, () => {
      g.removeAttribute('mask');
      mask.remove();
      mask = wipe = null;
    });
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => update()) : null;
  for (const el of [fromEl, toEl, layer]) if (el instanceof Element) ro?.observe(el);

  const handle = {
    el: g,
    update,
    remove() {
      if (gone) return;
      gone = true;
      ro?.disconnect();
      st.list.splice(st.list.indexOf(handle) >>> 0, 1);
      const anim = g.animate([{ opacity: getComputedStyle(g).opacity }, { opacity: 0 }], { duration: reducedMotion() ? 120 : 220, fill: 'forwards' });
      whenDone(anim, () => { g.remove(); mask?.remove(); });
    },
  };
  st.list.push(handle);

  load().then((all) => {
    if (gone || !all.length) return;
    const pool = all.filter((v) => !weight || v.weight === weight);
    variant = (pool.length ? pool : all)[(key >>> 1) % (pool.length || all.length)];
    g.classList.add(`connector--${variant.weight}`);
    g.dataset.variant = variant.id;
    if (color) g.style.color = color;
    draw();
  });
  return handle;
}
