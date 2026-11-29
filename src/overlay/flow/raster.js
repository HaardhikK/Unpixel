import { rootMatrix } from './geom.js';

// Small offscreen rasters of filled shapes, for what outlines alone do not say: how thick a shape
// is, where a filled arrow's centre-line runs, and which white gaps between shapes form a line.
// The long passes are generators: each `yield` is a point where the analysis may pause.

export function rasterize(svg, els, box, scale) {
  const pad = 3;
  const w = Math.ceil((box.x1 - box.x0) * scale) + pad * 2, h = Math.ceil((box.y1 - box.y0) * scale) + pad * 2;
  // Read back right away: kept on the CPU, not uploaded to the GPU and read back per shape.
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { willReadFrequently: true });
  for (const el of els) {
    const m = rootMatrix(svg, el);
    ctx.setTransform(scale, 0, 0, scale, pad - box.x0 * scale, pad - box.y0 * scale);
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.fill(new Path2D(el.getAttribute('d') || ''), el.getAttribute('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero');
  }
  const rgba = ctx.getImageData(0, 0, w, h).data, mask = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0, j = 3; i < mask.length; i++, j += 4) if (rgba[j] > 127) { mask[i] = 1; count++; }
  return {
    w, h, mask, count,
    toRoot: (x, y) => ({ x: box.x0 + (x - pad) / scale, y: box.y0 + (y - pad) / scale }),
    toPx: (p) => ({ x: (p.x - box.x0) * scale + pad, y: (p.y - box.y0) * scale + pad }),
    at(x, y) { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]; },
  };
}

// Zhang-Suen thinning, then the longest path through the skeleton (two breadth-first passes).
export function* centreLine(r) {
  const { w, h } = r, m = Uint8Array.from(r.mask), kill = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const pass of [0, 1]) {
      kill.length = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
          if (!m[i]) continue;
          const p0 = m[i - w], p1 = m[i - w + 1], p2 = m[i + 1], p3 = m[i + w + 1];
          const p4 = m[i + w], p5 = m[i + w - 1], p6 = m[i - 1], p7 = m[i - w - 1];
          const b = p0 + p1 + p2 + p3 + p4 + p5 + p6 + p7;
          if (b < 2 || b > 6) continue;
          const a = (!p0 && p1) + (!p1 && p2) + (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p0);
          if (a !== 1) continue;
          if (pass === 0 ? p0 * p2 * p4 || p2 * p4 * p6 : p0 * p2 * p6 || p0 * p4 * p6) continue;
          kill.push(i);
        }
      }
      if (kill.length) changed = true;
      for (const i of kill) m[i] = 0;
      yield;
    }
  }
  let first = -1;
  for (let i = 0; i < m.length && first < 0; i++) if (m[i]) first = i;
  if (first < 0) return [];
  const bfs = (start) => {
    const prev = new Map([[start, -1]]), queue = [start];
    let last = start;
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], x = i % w, y = (i - x) / w;
      last = i;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = (y + dy) * w + x + dx;
        if ((dx || dy) && m[j] && !prev.has(j)) { prev.set(j, i); queue.push(j); }
      }
    }
    return { last, prev };
  };
  const a = bfs(first).last, { last: b, prev } = bfs(a);
  const path = [];
  for (let i = b; i !== -1; i = prev.get(i)) path.push(r.toRoot(i % w, Math.floor(i / w)));
  return path;
}

// How much of the shape lies within `radius` of a point: compares an arrow's two ends.
export function massNear(r, p, radius) {
  const c = r.toPx(p), rr = radius * (r.toPx({ x: 1, y: 0 }).x - r.toPx({ x: 0, y: 0 }).x);
  let n = 0;
  for (let y = Math.floor(c.y - rr); y <= c.y + rr; y++) for (let x = Math.floor(c.x - rr); x <= c.x + rr; x++) {
    if ((x - c.x) ** 2 + (y - c.y) ** 2 <= rr * rr && r.at(x, y)) n++;
  }
  return n;
}

// Follow a white channel between filled shapes (in raster pixels), from `start` heading along
// `dir`, until a point just ahead is one `stop` accepts. At each step the heading turns towards
// the longest clear run ahead (preferring straight on) and the walker keeps to the channel's middle,
// so straight runs, rounded corners and long loops are all followed.
export function* traceGap(r, start, dir, stop, { maxSteps = 4000 } = {}) {
  const { w, h, mask } = r;
  const gap = (x, y) => x > 0 && y > 0 && x < w - 1 && y < h - 1 && !mask[Math.round(y) * w + Math.round(x)];
  const run = (p, a, cap) => {
    const dx = Math.cos(a), dy = Math.sin(a);
    let k = 0;
    while (k < cap && gap(p.x + dx * (k + 1), p.y + dy * (k + 1))) k++;
    return k;
  };
  let heading = Math.atan2(dir.y, dir.x), p = null, far = -1;
  // Start from the nearby open pixel with the longest clear run in the starting direction.
  for (let dy = -10; dy <= 10; dy++) for (let dx = -4; dx <= 16; dx++) {
    const q = { x: start.x + dir.x * dx - dir.y * dy, y: start.y + dir.y * dx + dir.x * dy };
    if (!gap(q.x, q.y)) continue;
    const len = run(q, heading, 36) - Math.abs(dy) * 0.5;
    if (len > far) { far = len; p = q; }
  }
  if (!p) return null;
  const points = [{ ...p }];
  for (let step = 0; step < maxSteps; step++) {
    if (step % 120 === 119) yield;
    const hx = Math.cos(heading), hy = Math.sin(heading);
    for (let k = 1; k <= 18; k++) {
      const q = { x: p.x + hx * k, y: p.y + hy * k };
      if (stop(q)) { points.push(q); return { points }; }
      if (!gap(q.x, q.y)) break;
    }
    let best = null;
    for (const fan of [90, 150]) {
      for (let d = -fan; d <= fan; d += 10) {
        const a = heading + (d * Math.PI) / 180, len = run(p, a, 36), score = len - Math.abs(d) * 0.04;
        if (!best || score > best.score) best = { a, len, score };
      }
      if (best.len >= 2) break;
    }
    if (best.len < 2) {
      for (let d = -60; d <= 60; d += 15) {
        const a = heading + (d * Math.PI) / 180, q = { x: p.x + Math.cos(a) * 3, y: p.y + Math.sin(a) * 3 };
        if (!gap(q.x, q.y) && stop(q)) { points.push(q); return { points }; }
      }
      return null;
    }
    heading += Math.max(-0.6, Math.min(0.6, Math.atan2(Math.sin(best.a - heading), Math.cos(best.a - heading))));
    const nx = -Math.sin(heading), ny = Math.cos(heading);
    const left = run(p, heading + Math.PI / 2, 30), right = run(p, heading - Math.PI / 2, 30);
    const shift = left + right < 28 ? Math.max(-0.5, Math.min(0.5, (left - right) / 2)) : 0;
    p = { x: p.x + Math.cos(heading) + nx * shift, y: p.y + Math.sin(heading) + ny * shift };
    if (step % 4 === 0) points.push({ ...p });
  }
  return null;
}
