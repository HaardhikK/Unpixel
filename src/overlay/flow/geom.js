// Geometry in the root SVG's user space (viewBox units), whatever the camera is doing.

export const rootMatrix = (svg, el) => svg.getScreenCTM().inverse().multiply(el.getScreenCTM());

export function rootBox(svg, el) {
  const b = el.getBBox(), m = rootMatrix(svg, el);
  const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
    .map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export const unionBox = (boxes) => boxes.reduce((a, b) => (!b ? a : !a ? { ...b } : {
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
}), null);

export const boxCenter = (b) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
export const boxSize = (b) => ({ w: b.x1 - b.x0, h: b.y1 - b.y0 });
export const boxDist = (b, p) => Math.hypot(Math.max(b.x0 - p.x, 0, p.x - b.x1), Math.max(b.y0 - p.y, 0, p.y - b.y1));
export const boxGap = (a, b) => Math.hypot(Math.max(a.x0 - b.x1, 0, b.x0 - a.x1), Math.max(a.y0 - b.y1, 0, b.y0 - a.y1));
export const inBox = (b, p) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1;
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Points along an element's outline or stroke, in root coordinates (at most `cap` + 1 of them).
export function samplePath(svg, el, step = 1.5, cap = 240) {
  const m = rootMatrix(svg, el), length = el.getTotalLength();
  const n = Math.max(2, Math.min(cap, Math.ceil(length / step)));
  return Array.from({ length: n + 1 }, (_, i) => {
    const p = el.getPointAtLength((length * i) / n);
    const q = new DOMPoint(p.x, p.y).matrixTransform(m);
    return { x: q.x, y: q.y };
  });
}

// Ramer-Douglas-Peucker.
export function simplify(points, tol) {
  if (points.length < 3) return points;
  const a = points[0], b = points.at(-1);
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  let far = 0, at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = Math.abs((points[i].x - a.x) * dy - (points[i].y - a.y) * dx) / len;
    if (d > far) { far = d; at = i; }
  }
  if (far <= tol) return [a, b];
  return [...simplify(points.slice(0, at + 1), tol).slice(0, -1), ...simplify(points.slice(at), tol)];
}

// Replace sharp interior corners with short quadratic arcs, so motion along them stays smooth.
export function roundCorners(points, radius) {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], a = points[i - 1], b = points[i + 1];
    const r = Math.min(radius, dist(a, p) / 2, dist(p, b) / 2);
    const p0 = { x: p.x + ((a.x - p.x) * r) / dist(a, p), y: p.y + ((a.y - p.y) * r) / dist(a, p) };
    const p1 = { x: p.x + ((b.x - p.x) * r) / dist(b, p), y: p.y + ((b.y - p.y) * r) / dist(b, p) };
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, s = 1 - t;
      out.push({ x: s * s * p0.x + 2 * s * t * p.x + t * t * p1.x, y: s * s * p0.y + 2 * s * t * p.y + t * t * p1.y });
    }
  }
  out.push(points.at(-1));
  return out;
}

// A polyline with arc-length lookup: what signal dots ride on and what wipes follow.
export function makeTrack(input) {
  const points = input.filter((p, i) => i === 0 || dist(p, input[i - 1]) > 1e-4);
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + dist(points[i - 1], points[i]));
  const length = cum.at(-1) || 0;
  function at(s) {
    s = Math.max(0, Math.min(length, s));
    let lo = 0, hi = points.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    const a = points[lo], b = points[hi] || a, seg = cum[hi] - cum[lo] || 1, t = (s - cum[lo]) / seg;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }
  function nearest(p) {
    let best = { s: 0, dist: Infinity };
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      const d = Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
      if (d < best.dist) best = { s: cum[i - 1] + Math.sqrt(l2) * t, dist: d };
    }
    return best;
  }
  const slice = (s0, s1) => {
    const inner = points.filter((_, i) => cum[i] > s0 && cum[i] < s1);
    return [at(s0), ...inner, at(s1)].map(({ x, y }) => ({ x, y }));
  };
  const d = points.length ? 'M' + points.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join('L') : '';
  return { points, length, at, nearest, slice, d, start: points[0], end: points.at(-1) };
}
