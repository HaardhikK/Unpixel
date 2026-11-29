import { el, grow, nextFrame, reducedMotion } from '../motion.js';
import { opaqueBox } from '../drawing.js';
import { sanitizeSvg } from './svg-clean.js';
import { createApartSlider } from './apart-slider.js';

// Extra F13 pictures of the same object that can sit under a drawing: `interior` (the same view, cut
// away) shows through a soft lens that follows the pointer; `exploded` (the same object taken apart
// along its axis) comes in when two fingers spread on the touchpad. Both wake only once the drawing
// is complete (activateLayers); a drawing without them stays as it is.

const NS = 'http://www.w3.org/2000/svg';
const LEAVES = 'path, polygon, polyline, rect, circle, ellipse';
// The glass's diameter in screen pixels: a share of the picture's size, within these bounds.
const LENS_MIN_PX = 150;
const LENS_MAX_PX = 260;
// Inside this share of the lens radius the interior is fully clear; beyond it the edge fades out.
const CLEAR = 0.8;
const EDGE = [[CLEAR, 1], [0.87, 0.82], [0.93, 0.45], [0.97, 0.15], [1, 0]];
// Seen through the glass, the inside is a touch larger.
const MAGNIFY = 1.06;
const FOLLOW = 18;
const OPEN_RATE = 9;
const CLOSE_RATE = 6;
const WIDEN_RATE = 6;
const SPREAD_STEP = 0.012;
const MAX_DELTA = 40;
const SNAP_MS = 260;
const SNAP_AT = 0.35;
const EXPLODE_RATE = 6;
const LEAVE_MS = 1500;
// Taken-apart parts start this close together along the axis and ease out to where F13 put them.
const START = 0.86;

const states = new WeakMap();
const byId = new Map();
const waiting = new Map();
let ids = 0;
let hovered = null;
let shift = false;
// The hint pill shows until the first time someone looks inside or takes a picture apart.
let used = false;

const node = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const union = (boxes) => {
  const bs = boxes.filter((b) => b && b.width > 0 && b.height > 0);
  if (!bs.length) return null;
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, width: Math.max(...bs.map((b) => b.x + b.width)) - x, height: Math.max(...bs.map((b) => b.y + b.height)) - y };
};
const area = (v) => {
  const n = String(v || '').trim().split(/[\s,]+/).map(Number);
  return n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? { x: n[0], y: n[1], width: n[2], height: n[3] } : null;
};
// Named parts come as drawing components (data-component-id) or diagram parts (data-part).
const PART = '[data-component-id], [data-part]';
const topLevel = (root) => [...root.querySelectorAll(PART)].filter((n) => !n.parentElement.closest(PART));
const sameArea = (a, b) => { const p = area(a), q = area(b); return !!p && !!q && ['x', 'y', 'width', 'height'].every((k) => Math.abs(p[k] - q[k]) < 0.5); };
const iou = (a, b) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  const both = Math.max(0, w) * Math.max(0, h);
  return both / (a.width * a.height + b.width * b.height - both || 1);
};
// Below this overlap an interior does not line up with the outside well enough to look through.
const MIN_IOU = 0.85;

// Seen through the lens the inside reads as an X-ray: 38% less colour, a cool cast (a GPU filter, so
// nothing is recomputed on the CPU when the layer arrives).
const XRAY = [
  '0.6826 0.2085 0.0389 0 0',
  '0.1117 0.8273 0.0410 0 0',
  '0.1208 0.2377 0.7015 0 0.0235',
  '0 0 0 1 0',
].join(' ');

// Where the drawing itself is painted, in its own units: the opaque area of its shaded picture, else
// the extent of its parts.
async function paintedRect(svg, outer) {
  const image = svg.querySelector(':scope > image:not(.pic-edge)');
  if (image) {
    const box = await opaqueBox(image.getAttribute('href')).catch(() => null);
    if (box) {
      const x = +image.getAttribute('x'), y = +image.getAttribute('y');
      const k = +image.getAttribute('width') / box.W;
      return { x: x + box.x * k, y: y + box.y * k, width: box.w * k, height: box.h * k };
    }
  }
  return union(outer.map((n) => n.getBBox())) || svg.getBBox();
}

function create(svg) {
  const n = ++ids;
  const vb = svg.viewBox.baseVal;
  const frame = { x: vb.x, y: vb.y, width: vb.width, height: vb.height };
  const big = { x: frame.x - frame.width, y: frame.y - frame.height, width: frame.width * 3, height: frame.height * 3 };
  const defs = node('defs');
  const showCircle = node('circle', { fill: `url(#lens-g-${n})`, r: 0 });
  const show = node('mask', { id: `lens-show-${n}`, maskUnits: 'userSpaceOnUse', x: big.x, y: big.y, width: big.width, height: big.height });
  show.append(showCircle);
  const fade = node('radialGradient', { id: `lens-g-${n}` });
  for (const [at, v] of EDGE) fade.append(node('stop', { offset: String(at), 'stop-color': '#fff', 'stop-opacity': String(v) }));
  fade.prepend(node('stop', { offset: '0', 'stop-color': '#fff' }));
  const inCircle = node('circle', { r: 0 });
  const inClip = node('clipPath', { id: `lens-in-${n}` });
  inClip.append(inCircle);
  const outPath = node('path', { 'clip-rule': 'evenodd' });
  const outClip = node('clipPath', { id: `lens-out-${n}` });
  outClip.append(outPath);
  const tint = node('filter', { id: `lens-xray-${n}`, 'color-interpolation-filters': 'sRGB' });
  tint.append(node('feColorMatrix', { type: 'matrix', values: XRAY }));
  defs.append(fade, show, inClip, outClip, tint);
  svg.append(defs);
  const outer = topLevel(svg);
  const s = {
    n, svg, frame, big, defs, outer, showCircle, inCircle, outPath,
    box: svg.closest('.pic-box'),
    image: svg.querySelector(':scope > image:not(.pic-edge)'),
    layers: {},
    lens: { x: 0, y: 0, tx: 0, ty: 0, o: 0, to: 0, r: 0, wide: 0, pinch: 0, size: 1, sizeGoal: 1 },
    ex: { a: 0, goal: 0, rate: EXPLODE_RATE, snap: 0 },
    ready: false, held: false, inside: false, leaveTimer: 0, anim: 0, last: 0, clipped: false, pill: null,
  };
  s.painted = paintedRect(svg, outer);
  return s;
}

const stateOf = (svg) => {
  if (!svg) return null;
  if (!states.has(svg)) states.set(svg, create(svg));
  return states.get(svg);
};

// Places one layer's picture and named parts over the drawing: an interior on the painted area of
// the drawing, an exploded view on the whole frame, each scaled to fit and centred.
export async function addLayer(svg, name, data) {
  if (!svg?.isConnected || !['interior', 'exploded'].includes(name) || !data) return;
  const s = stateOf(svg);
  if (s.layers[name]) return;
  s.layers[name] = 'loading';
  const g = node('g', { class: 'pic-layer', 'data-layer': name, display: 'none' });
  const inner = node('g');
  g.append(inner);
  // Cleaned and placed in their own frames, never in the frame that is drawing the picture.
  await nextFrame();
  if (!svg.isConnected) { s.layers[name] = null; return; }
  const clean = data.svg ? sanitizeSvg(data.svg) : null;
  await nextFrame();
  if (!svg.isConnected) { s.layers[name] = null; return; }
  const parts = clean ? topLevel(clean) : [];
  for (const p of parts) {
    p.removeAttribute('id');
    p.querySelectorAll('text').forEach((t) => t.remove());
    if (data.png) p.querySelectorAll(LEAVES).forEach((l) => { l.style.opacity = '0'; });
    inner.append(p);
  }
  g.classList.toggle('painted', !!data.png);
  g.setAttribute('opacity', '0');
  g.removeAttribute('display');
  s.defs.before(g);
  const own = parts.length ? inner.getBBox() : null;
  let drawn = own;
  if (data.png) {
    const box = await opaqueBox(data.png).catch(() => null);
    if (!box || !svg.isConnected) { g.remove(); s.layers[name] = null; return; }
    const given = area(data.pngViewBox || data.viewBox);
    let rect;
    if (given) rect = given;
    else if (own) {
      const k = (own.width / box.w + own.height / box.h) / 2;
      rect = { x: own.x - box.x * k, y: own.y - box.y * k, width: box.W * k, height: box.H * k };
    } else rect = { x: 0, y: 0, width: box.W, height: box.H };
    const k = rect.width / box.W;
    const image = node('image', { href: data.png, x: rect.x, y: rect.y, width: rect.width, height: rect.height, preserveAspectRatio: 'xMidYMid meet' });
    if (name === 'interior') image.setAttribute('filter', `url(#lens-xray-${s.n})`);
    inner.prepend(image);
    drawn = { x: rect.x + box.x * k, y: rect.y + box.y * k, width: box.w * k, height: box.h * k };
  }
  if (!drawn) { g.remove(); s.layers[name] = null; return; }
  const f = s.frame;
  const pad = 0.02;
  const inFrame = { x: f.x + f.width * pad, y: f.y + f.height * pad, width: f.width * (1 - 2 * pad), height: f.height * (1 - 2 * pad) };
  const painted = await s.painted;
  let k = 1, tx = 0, ty = 0;
  // Drawn by F13 in the drawing's own frame: it already sits where it belongs.
  if (clean && sameArea(clean.getAttribute('viewBox'), svg.dataset.frame)) {
    const out = drawn.x < f.x || drawn.y < f.y || drawn.x + drawn.width > f.x + f.width || drawn.y + drawn.height > f.y + f.height;
    if (name === 'exploded' && out) k = Math.min(1, inFrame.width / drawn.width, inFrame.height / drawn.height);
    if (k < 1) {
      tx = inFrame.x + inFrame.width / 2 - k * (drawn.x + drawn.width / 2);
      ty = inFrame.y + inFrame.height / 2 - k * (drawn.y + drawn.height / 2);
    }
  } else {
    const target = name === 'interior' ? painted : inFrame;
    k = Math.min(target.width / drawn.width, target.height / drawn.height);
    tx = target.x + target.width / 2 - k * (drawn.x + drawn.width / 2);
    ty = target.y + target.height / 2 - k * (drawn.y + drawn.height / 2);
  }
  const at = { x: tx + k * drawn.x, y: ty + k * drawn.y, width: k * drawn.width, height: k * drawn.height };
  if (name === 'interior' && iou(at, painted) < MIN_IOU) {
    // Not lined up: offered as the other view instead (a crossfade on a spread), if that is free.
    if (s.layers.exploded) { g.remove(); s.layers[name] = null; return; }
    s.layers[name] = null;
    name = 'exploded';
    s.layers.exploded = 'loading';
  }
  const cx = at.x + at.width / 2, cy = at.y + at.height / 2;
  const placed = `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${k.toFixed(5)})`;
  g.dataset.layer = name;
  inner.setAttribute('transform', placed);
  g.setAttribute('display', 'none');
  g.setAttribute('opacity', name === 'exploded' ? '0' : '1');
  const long = drawn.width / drawn.height;
  const layer = { g, inner, placed, cx, cy, axis: long > 1.3 ? 'x' : long < 1 / 1.3 ? 'y' : 'both' };
  if (name === 'interior') {
    g.setAttribute('mask', `url(#lens-show-${s.n})`);
    g.setAttribute('clip-path', `url(#lens-in-${s.n})`);
  }
  s.layers[name] = layer;
  hint(s);
  controls(s);
}

// Once the drawing is complete and a layer is in, a quiet pill says what it can do; a layer that
// arrives later adds its line to it. Nothing opens by itself: the lens appears only on a real hover.
function hint(s) {
  if (used || !s.ready || !s.box) return;
  const inside = !!s.layers.interior?.g, apart = !!s.layers.exploded?.g;
  const text = [inside && 'hover to look inside', apart && 'spread to take apart'].filter(Boolean).join(' · ');
  if (!text) return;
  if (s.pill) { s.pill.textContent = text; return; }
  const pill = el('span', 'layer-hint', text);
  // In the slider's row when there is one, else just under the picture.
  if (s.slider) s.slider.root.prepend(pill);
  else s.box.after(pill);
  // A page without the overlay's styles (the notebook) keeps the picture plain.
  if (getComputedStyle(pill).whiteSpace !== 'nowrap') return pill.remove();
  if (!s.slider) grow(pill);
  s.pill = pill;
  requestAnimationFrame(() => pill.classList.add('on'));
}

function firstUse() {
  if (used) return;
  used = true;
  document.querySelectorAll('.layer-hint').forEach((p) => {
    p.classList.remove('on');
    setTimeout(() => p.remove(), 600);
  });
}

// A drawing that comes apart gets the tick slider under it once it is complete: another way to drive
// the same take-apart, which stays where it is let go.
function controls(s) {
  if (!s.ready || s.slider || !s.layers.exploded?.g || !s.box?.parentElement) return;
  const figure = s.box.parentElement, before = figure.offsetHeight;
  s.slider = createApartSlider(figure, {
    onInput(v) {
      const X = s.ex;
      X.goal = v;
      s.pinned = v > 0;
      s.scrub = true;
      if (v > 0) { s.lens.to = 0; firstUse(); }
      clearTimeout(X.snap);
      run(s);
    },
  });
  s.slider.root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, easing: 'ease-out' });
  if (s.pill) s.slider.root.prepend(s.pill);
  // The picture's figure eases to its new height, so nothing under it jumps.
  const after = figure.offsetHeight;
  if (Math.abs(after - before) > 1 && !reducedMotion()) {
    figure.animate([{ height: before + 'px', overflow: 'hidden' }, { height: after + 'px', overflow: 'hidden' }], { duration: 320, easing: 'cubic-bezier(.2, .7, .2, 1)' });
  }
}

// The drawing is complete (every part inked in, or it arrived whole and its beats are over): its
// layers start answering the pointer.
export function activateLayers(svg) {
  if (!svg?.isConnected) return;
  const s = stateOf(svg);
  if (s.ready) return;
  s.ready = true;
  hint(s);
  controls(s);
}

function lensRadius(s) {
  const m = s.svg.getScreenCTM();
  const perPx = m && m.a ? 1 / Math.hypot(m.a, m.b) : 1;
  const r = s.box ? s.box.getBoundingClientRect() : { width: 400, height: 300 };
  const short = Math.min(r.width, r.height), long = Math.max(r.width, r.height);
  const d = Math.max(LENS_MIN_PX, Math.min(LENS_MAX_PX, (0.4 * short + 0.15 * long) * s.lens.size));
  const px = d / 2;
  const wide = Math.hypot(s.frame.width, s.frame.height) / 2 / CLEAR;
  const w = Math.max(s.lens.wide, 0);
  return { r: px * perPx + (wide - px * perPx) * w, perPx };
}

// The lens centre is kept where the whole glass stays inside the picture.
function inside(s, x, y) {
  const f = s.frame, r = s.lens.r || 0;
  const fit = (v, lo, span) => (span > 2 * r ? Math.max(lo + r, Math.min(lo + span - r, v)) : lo + span / 2);
  return { x: fit(x, f.x, f.width), y: fit(y, f.y, f.height) };
}

// The glass itself over the inside: a soft shadow ring, a thin bright rim, a faint highlight arc.
function glass(s) {
  if (s.glass) return s.glass;
  const g = node('g', { class: 'lens-glass', 'pointer-events': 'none' });
  const ring = (attrs) => g.appendChild(node('circle', { fill: 'none', 'vector-effect': 'non-scaling-stroke', ...attrs }));
  s.glass = {
    g,
    shadow: ring({ stroke: '#0e1218', 'stroke-opacity': '.16', 'stroke-width': '5' }),
    rim: ring({ stroke: '#ffffff', 'stroke-opacity': '.9', 'stroke-width': '1.3' }),
    edge: ring({ stroke: '#0e1218', 'stroke-opacity': '.22', 'stroke-width': '.8' }),
    shine: g.appendChild(node('path', { fill: 'none', stroke: '#ffffff', 'stroke-opacity': '.55', 'stroke-width': '2', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' })),
  };
  return s.glass;
}

function drawGlass(s, open) {
  const G = glass(s), L = s.lens;
  if (!open) { G.g.setAttribute('display', 'none'); return; }
  // Always the top layer, above the inside it shows.
  if (G.g.nextSibling !== s.defs) s.defs.before(G.g);
  const r = L.r * 0.9 * (0.55 + 0.45 * L.o) * (1 - 0.15 * Math.max(0, L.wide));
  const cx = L.x.toFixed(2), cy = L.y.toFixed(2);
  G.g.setAttribute('display', 'inline');
  G.g.setAttribute('opacity', (L.o * (1 - Math.max(0, L.wide))).toFixed(3));
  const k = lensRadius(s).perPx;
  G.shadow.setAttribute('r', (r + 2.5 * k).toFixed(2));
  G.rim.setAttribute('r', r.toFixed(2));
  G.edge.setAttribute('r', (r + 1 * k).toFixed(2));
  for (const c of [G.shadow, G.rim, G.edge]) { c.setAttribute('cx', cx); c.setAttribute('cy', cy); }
  const a0 = (205 * Math.PI) / 180, a1 = (250 * Math.PI) / 180, rr = r * 0.84;
  const p = (a) => `${(L.x + rr * Math.cos(a)).toFixed(2)} ${(L.y + rr * Math.sin(a)).toFixed(2)}`;
  G.shine.setAttribute('d', `M${p(a0)}A${rr.toFixed(2)} ${rr.toFixed(2)} 0 0 1 ${p(a1)}`);
}

// While the lens is open the outside's (invisible) parts stop answering inside it, so hover names
// the inner part under the pointer. The painted outside stays whole: the inside is laid over it.
function setClipped(s, on) {
  if (s.clipped === on) return;
  s.clipped = on;
  for (const n of s.outer) on ? n.setAttribute('clip-path', `url(#lens-out-${s.n})`) : n.removeAttribute('clip-path');
}

function draw(s) {
  const L = s.lens, X = s.ex;
  const interior = s.layers.interior?.g ? s.layers.interior : null;
  if (interior) {
    const open = L.o > 0.002;
    const was = s.clipped;
    setClipped(s, open);
    interior.g.setAttribute('display', open ? 'inline' : 'none');
    drawGlass(s, open);
    if (open) {
      const m = reducedMotion() ? 1 : 1 + (MAGNIFY - 1) * L.o;
      interior.inner.setAttribute('transform', `translate(${L.x.toFixed(2)} ${L.y.toFixed(2)}) scale(${m.toFixed(4)}) translate(${(-L.x).toFixed(2)} ${(-L.y).toFixed(2)}) ${interior.placed}`);
      s.showCircle.setAttribute('cx', L.x.toFixed(2));
      s.showCircle.setAttribute('cy', L.y.toFixed(2));
      s.showCircle.setAttribute('r', (L.r * (0.55 + 0.45 * L.o)).toFixed(2));
      s.showCircle.setAttribute('opacity', L.o.toFixed(3));
      const hit = L.to > 0 ? L.r * CLEAR : 0;
      s.inCircle.setAttribute('cx', L.x.toFixed(2));
      s.inCircle.setAttribute('cy', L.y.toFixed(2));
      s.inCircle.setAttribute('r', hit.toFixed(2));
      const b = s.big;
      s.outPath.setAttribute('d', `M${b.x} ${b.y}h${b.width}v${b.height}h${-b.width}Z`
        + (hit > 0 ? `M${(L.x - hit).toFixed(2)} ${L.y.toFixed(2)}a${hit.toFixed(2)} ${hit.toFixed(2)} 0 1 0 ${(2 * hit).toFixed(2)} 0a${hit.toFixed(2)} ${hit.toFixed(2)} 0 1 0 ${(-2 * hit).toFixed(2)} 0Z` : ''));
    }
    if (open !== was) dispatchEvent(new Event('picture-view'));
  }
  const exploded = s.layers.exploded?.g ? s.layers.exploded : null;
  if (!exploded) return;
  // The taken-apart view comes in over the whole drawing first; only then does the whole one fade,
  // so the two never both stand half transparent on the white.
  // Held at any point by the slider, the two views meet early, so most of its travel shows the parts
  // drawing apart rather than two pictures at once.
  const come = s.scrub ? smooth(0.02, 0.22, X.a) : smooth(0.05, 0.55, X.a);
  const away = 1 - (s.scrub ? smooth(0.15, 0.32, X.a) : smooth(0.4, 0.85, X.a));
  // A frameless model's white edge goes with its picture.
  const edge = s.image && s.svg.querySelector(':scope > image.pic-edge');
  const painted = s.image ? [s.image, edge].filter(Boolean) : s.outer;
  for (const n of painted) n.style.opacity = X.a > 0.001 ? away.toFixed(3) : '';
  if (s.image) {
    const grow = reducedMotion() ? 1 : 1 + 0.05 * smooth(0, 0.7, X.a);
    s.imageBox ||= s.image.getBBox();
    const { x, y, width, height } = s.imageBox;
    const ox = x + width / 2, oy = y + height / 2;
    const sx = exploded.axis === 'y' ? 1 : grow, sy = exploded.axis === 'x' ? 1 : grow;
    for (const n of painted) {
      if (X.a > 0.001) n.setAttribute('transform', `translate(${ox} ${oy}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(${-ox} ${-oy})`);
      else n.removeAttribute('transform');
    }
  }
  exploded.g.setAttribute('display', X.a > 0.001 ? 'inline' : 'none');
  exploded.g.setAttribute('opacity', come.toFixed(3));
  const k = reducedMotion() ? 1 : START + (1 - START) * smooth(0.05, 1, X.a);
  const sx = exploded.axis === 'y' ? 1 : k, sy = exploded.axis === 'x' ? 1 : k;
  exploded.inner.setAttribute('transform', `translate(${exploded.cx} ${exploded.cy}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(${-exploded.cx} ${-exploded.cy}) ${exploded.placed}`);
  const apart = X.a > 0.6;
  if (apart !== !!s.apart) {
    s.apart = apart;
    s.svg.toggleAttribute('data-apart', apart);
    for (const n of s.outer) n.style.pointerEvents = apart ? 'none' : '';
    dispatchEvent(new Event('picture-view'));
  }
  s.box?.classList.toggle('taken-apart', X.a > 0.02);
  s.slider?.reflect(X.a);
}

function run(s) {
  if (s.anim) return;
  s.last = performance.now();
  const step = (now) => {
    // A late frame moves things on by at most two frames' worth, never in one visible jump.
    const dt = Math.max(0, Math.min(1 / 30, (now - s.last) / 1000));
    s.last = now;
    const quick = reducedMotion();
    // Reduced motion: the lens jumps to the pointer, but fades stay soft (they are not motion).
    const ease = (rate) => 1 - Math.exp(-dt * rate);
    const L = s.lens, X = s.ex;
    const wideGoal = Math.max(shift && hovered === s ? 1 : 0, L.pinch);
    L.wide += (wideGoal - L.wide) * ease(WIDEN_RATE);
    if (Math.abs(wideGoal - L.wide) < 0.002) L.wide = wideGoal;
    L.size += (L.sizeGoal - L.size) * ease(WIDEN_RATE);
    if (Math.abs(L.sizeGoal - L.size) < 0.002) L.size = L.sizeGoal;
    const { r, perPx } = lensRadius(s);
    L.r = r;
    if (L.o < 0.01 && L.to > 0) { L.x = L.tx; L.y = L.ty; }
    const following = L.x !== L.tx || L.y !== L.ty;
    L.x += (L.tx - L.x) * (quick ? 1 : ease(FOLLOW));
    L.y += (L.ty - L.y) * (quick ? 1 : ease(FOLLOW));
    if (Math.hypot(L.tx - L.x, L.ty - L.y) < 0.3 * perPx) { L.x = L.tx; L.y = L.ty; }
    // The lens caught up with a pointer that has stopped: what is under it may be an inner part now.
    const caught = following && L.x === L.tx && L.y === L.ty && L.o > 0.002;
    L.o += (L.to - L.o) * ease(L.to > L.o ? OPEN_RATE : CLOSE_RATE);
    if (Math.abs(L.to - L.o) < 0.004) L.o = L.to;
    X.a = Math.max(0, Math.min(1, X.a + (X.goal - X.a) * ease(X.rate)));
    if (Math.abs(X.goal - X.a) < 0.002) X.a = X.goal;
    draw(s);
    if (caught) dispatchEvent(new Event('picture-view'));
    const busy = L.o !== L.to || L.x !== L.tx || L.y !== L.ty || L.wide !== wideGoal || X.a !== X.goal || L.size !== L.sizeGoal;
    s.anim = busy && s.svg.isConnected ? requestAnimationFrame(step) : 0;
  };
  s.anim = requestAnimationFrame(step);
}

function settle(s) {
  clearTimeout(s.leaveTimer);
  s.leaveTimer = setTimeout(() => {
    if (s.held || s.inside) return;
    if (!s.pinned) s.ex.goal = 0;
    s.lens.pinch = 0;
    run(s);
  }, LEAVE_MS);
}

function enter(s, e) {
  if (hovered && hovered !== s) leave(hovered);
  hovered = s;
  s.inside = true;
  clearTimeout(s.leaveTimer);
  const L = s.lens;
  if (s.layers.interior?.g && e) {
    const m = s.svg.getScreenCTM();
    if (m) {
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      const q = inside(s, p.x, p.y);
      L.tx = q.x;
      L.ty = q.y;
    }
    L.to = s.ex.a > 0.05 || s.ex.goal > 0 ? 0 : 1;
    if (L.to) firstUse();
  }
  run(s);
}

function leave(s) {
  if (hovered === s) hovered = null;
  s.inside = false;
  if (!s.held) s.lens.to = 0;
  run(s);
  settle(s);
}

// While a note about one of its parts is open, the picture stays as it is (lens or taken apart).
export function holdLayers(svg, on) {
  const s = svg && states.get(svg);
  if (!s) return;
  s.held = on;
  if (!on && !s.inside) leave(s);
}

// Layers for asset `id`, from the bridge; they wait until that asset's drawing is on screen.
export function offerLayer(id, name, data) {
  if (!id || !data) return;
  const svg = byId.get(id);
  if (svg?.isConnected) return addLayer(svg, name, data);
  waiting.set(id, { ...waiting.get(id), [name]: data });
}

export function registerPicture(id, svg) {
  if (!id) return;
  byId.set(id, svg);
  const held = waiting.get(id);
  waiting.delete(id);
  for (const [name, data] of Object.entries(held || {})) addLayer(svg, name, data);
}

export function forgetLayers() {
  byId.clear();
  waiting.clear();
  hovered = null;
}

const pictureAt = (target) => {
  const box = target?.closest?.('.pic-box');
  const svg = box?.querySelector(':scope > .pic-svg');
  const s = svg && states.get(svg);
  return s && s.ready && (s.layers.interior?.g || s.layers.exploded?.g) ? s : null;
};

export function watchLayers() {
  addEventListener('pointermove', (e) => {
    // Shift is read from the pointer itself: a key-up the click-through window never received (after
    // a Ctrl+Shift hotkey) must not leave the glass open over the whole picture.
    shift = e.shiftKey;
    const s = pictureAt(e.target);
    if (!s) { if (hovered) leave(hovered); return; }
    enter(s, e);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { if (hovered) leave(hovered); });

  // A touchpad pinch reaches the page as a wheel with Ctrl held. Spreading takes the picture apart
  // (or, with only an interior, widens the lens); it settles fully open or closed once the fingers stop.
  // A plain wheel (a touchpad scroll) leaves the glass alone.
  addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    const s = pictureAt(e.target);
    if (!s) return;
    e.preventDefault();
    const delta = Math.max(-MAX_DELTA, Math.min(MAX_DELTA, e.deltaY)) * SPREAD_STEP;
    s.inside = true;
    hovered = s;
    clearTimeout(s.leaveTimer);
    if (delta < 0) firstUse();
    if (s.layers.exploded?.g) {
      const X = s.ex;
      s.pinned = false;
      if (X.a < 0.01 || X.a > 0.99) s.scrub = false;
      X.goal = Math.max(0, Math.min(1, X.goal - delta));
      if (X.goal > 0) s.lens.to = 0;
      clearTimeout(X.snap);
      X.snap = setTimeout(() => {
        X.goal = X.goal > SNAP_AT ? 1 : 0;
        if (!X.goal && s.inside && s.layers.interior?.g) s.lens.to = 1;
        run(s);
      }, SNAP_MS);
    } else {
      s.lens.pinch = Math.max(0, Math.min(1, s.lens.pinch - delta));
      s.lens.to = 1;
    }
    run(s);
  }, { passive: false });

  const onShift = (e) => {
    if (e.key !== 'Shift' || shift === (e.type === 'keydown')) return;
    shift = e.type === 'keydown';
    if (hovered) run(hovered);
  };
  addEventListener('keydown', onShift);
  addEventListener('keyup', onShift);
  addEventListener('blur', () => { shift = false; if (hovered) run(hovered); });
}
