// Turns the F13 arrows kept from test_outputs/arrows/ into assets/arrows/arrow-<n>.svg and index.json.
// Per arrow: only the arrow's paths, ink as currentColor, turned and scaled so the tail sits at (5, 0) and the head
// tip at (95, 0); the centre-line comes from thinning the filled shape on a small raster.
// Usage: node scripts/clean-arrows.mjs
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'test_outputs', 'arrows');
const OUT = path.join(ROOT, 'assets', 'arrows');

// Which F13 answers are kept, and which of their paths are the arrow (by part comment; all when omitted).
// Left out: 3 (a loop with a head at both ends: no direction), 4 (an archery arrow with fletching),
// 8 (near copy of 6).
const KEEP = [
  { n: 1, weight: 'thin' },
  { n: 2, weight: 'thick' },
  { n: 5, weight: 'thin' },
  { n: 6, weight: 'thick', parts: ['arrow shaft', 'arrowhead'] },
  { n: 7, weight: 'thick' },
];

// ---- path data: absolute M/L/H/V/C/Q/Z and their relative forms, kept as M/L/C/Z ----
function parsePath(d) {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) || [];
  const subs = [];
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, cur = null;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === 'Z') { if (cur) cur.closed = true; x = sx; y = sy; continue; }
    if (C === 'M') {
      x = ox + num(); y = oy + num(); sx = x; sy = y;
      cur = { segs: [{ t: 'M', p: [[x, y]] }], closed: false }; subs.push(cur);
      cmd = rel ? 'l' : 'L';
    } else if (C === 'L') { x = ox + num(); y = oy + num(); cur.segs.push({ t: 'L', p: [[x, y]] }); }
    else if (C === 'H') { x = ox + num(); cur.segs.push({ t: 'L', p: [[x, y]] }); }
    else if (C === 'V') { y = oy + num(); cur.segs.push({ t: 'L', p: [[x, y]] }); }
    else if (C === 'C') {
      const p = [[ox + num(), oy + num()], [ox + num(), oy + num()], [ox + num(), oy + num()]];
      [x, y] = p[2]; cur.segs.push({ t: 'C', p });
    } else if (C === 'Q') {
      const q = [ox + num(), oy + num()], e = [ox + num(), oy + num()];
      const p = [[x + (2 / 3) * (q[0] - x), y + (2 / 3) * (q[1] - y)], [e[0] + (2 / 3) * (q[0] - e[0]), e[1] + (2 / 3) * (q[1] - e[1])], e];
      [x, y] = e; cur.segs.push({ t: 'C', p });
    } else throw new Error(`path command ${cmd} not handled`);
  }
  return subs;
}

const f2 = (v) => String(Math.round(v * 100) / 100);
const writePath = (subs) => subs.map((s) => s.segs.map((g) => g.t + g.p.map((q) => `${f2(q[0])} ${f2(q[1])}`).join(' ')).join('') + (s.closed ? 'Z' : '')).join('');
const mapPath = (subs, fn) => subs.map((s) => ({ ...s, segs: s.segs.map((g) => ({ ...g, p: g.p.map(fn) })) }));

function flatten(subs, steps = 10) {
  return subs.map((s) => {
    const pts = [];
    let last = null;
    for (const g of s.segs) {
      if (g.t !== 'C') { pts.push(g.p[0]); last = g.p[0]; continue; }
      const [a, b, c] = g.p;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps, u = 1 - t;
        pts.push([u * u * u * last[0] + 3 * u * u * t * a[0] + 3 * u * t * t * b[0] + t * t * t * c[0],
          u * u * u * last[1] + 3 * u * u * t * a[1] + 3 * u * t * t * b[1] + t * t * t * c[1]]);
      }
      last = c;
    }
    return pts;
  });
}

// ---- raster: nonzero fill, Zhang-Suen thinning, distance to the edge ----
function rasterise(polys, box, W, H) {
  const grid = new Uint8Array(W * H);
  const sc = (W - 4) / box.w;
  const P = polys.map((pl) => pl.map(([x, y]) => [(x - box.x) * sc + 2, (y - box.y) * sc + 2]));
  for (let r = 0; r < H; r++) {
    const yy = r + 0.5;
    const hits = [];
    for (const pl of P) for (let k = 0; k < pl.length; k++) {
      const a = pl[k], b = pl[(k + 1) % pl.length];
      if ((a[1] <= yy) === (b[1] <= yy)) continue;
      hits.push([a[0] + ((yy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]), b[1] > a[1] ? 1 : -1]);
    }
    hits.sort((p, q) => p[0] - q[0]);
    let wind = 0;
    for (let k = 0; k < hits.length - 1; k++) {
      wind += hits[k][1];
      if (!wind) continue;
      for (let c = Math.max(0, Math.ceil(hits[k][0] - 0.5)); c < Math.min(W, hits[k + 1][0] - 0.5); c++) grid[r * W + c] = 1;
    }
  }
  return { grid, sc };
}

function thin(src, W, H) {
  const g = src.slice();
  const at = (c, r) => (c < 0 || r < 0 || c >= W || r >= H ? 0 : g[r * W + c]);
  for (let changed = true; changed;) {
    changed = false;
    for (const pass of [0, 1]) {
      const drop = [];
      for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
        if (!g[r * W + c]) continue;
        const n = [at(c, r - 1), at(c + 1, r - 1), at(c + 1, r), at(c + 1, r + 1), at(c, r + 1), at(c - 1, r + 1), at(c - 1, r), at(c - 1, r - 1)];
        const B = n.reduce((s, v) => s + v, 0);
        let A = 0;
        for (let k = 0; k < 8; k++) if (!n[k] && n[(k + 1) % 8]) A++;
        const ok = pass === 0 ? !(n[0] && n[2] && n[4]) && !(n[2] && n[4] && n[6]) : !(n[0] && n[2] && n[6]) && !(n[0] && n[4] && n[6]);
        if (B >= 2 && B <= 6 && A === 1 && ok) drop.push(r * W + c);
      }
      for (const i of drop) g[i] = 0;
      if (drop.length) changed = true;
    }
  }
  return g;
}

function distanceToEdge(grid, W, H) {
  const D = new Float32Array(W * H).fill(1e9);
  for (let i = 0; i < W * H; i++) if (!grid[i]) D[i] = 0;
  const pass = (order) => {
    for (const [r, c] of order()) {
      const i = r * W + c;
      if (!D[i]) continue;
      for (const [dr, dc, w] of [[-1, 0, 1], [0, -1, 1], [-1, -1, 1.414], [-1, 1, 1.414], [1, 0, 1], [0, 1, 1], [1, 1, 1.414], [1, -1, 1.414]]) {
        const rr = r + dr, cc = c + dc;
        const v = rr < 0 || cc < 0 || rr >= H || cc >= W ? 0 : D[rr * W + cc];
        if (v + w < D[i]) D[i] = v + w;
      }
    }
  };
  pass(function* () { for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) yield [r, c]; });
  pass(function* () { for (let r = H - 1; r >= 0; r--) for (let c = W - 1; c >= 0; c--) yield [r, c]; });
  return D;
}

function dilate(src, W, H, rad) {
  const g = new Uint8Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    if (!src[r * W + c]) continue;
    for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) {
      const rr = r + dr, cc = c + dc;
      if (dr * dr + dc * dc <= rad * rad && rr >= 0 && cc >= 0 && rr < H && cc < W) g[rr * W + cc] = 1;
    }
  }
  return g;
}

// Shortest paths through the skeleton from one pixel; returns distances and parents.
function walk(sk, W, H, from) {
  const dist = new Int32Array(W * H).fill(-1), par = new Int32Array(W * H).fill(-1);
  const q = [from];
  dist[from] = 0;
  for (let h = 0; h < q.length; h++) {
    const i = q[h], r = (i / W) | 0, c = i % W;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc, j = rr * W + cc;
      if ((dr || dc) && rr >= 0 && cc >= 0 && rr < H && cc < W && sk[j] && dist[j] < 0) { dist[j] = dist[i] + 1; par[j] = i; q.push(j); }
    }
  }
  return { dist, par };
}

function resample(pts, n) {
  const acc = [0];
  for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const out = [];
  for (let k = 0, j = 0; k < n; k++) {
    const s = (acc.at(-1) * k) / (n - 1);
    while (j < pts.length - 2 && acc[j + 1] < s) j++;
    const t = (s - acc[j]) / (acc[j + 1] - acc[j] || 1);
    out.push([pts[j][0] + t * (pts[j + 1][0] - pts[j][0]), pts[j][1] + t * (pts[j + 1][1] - pts[j][1])]);
  }
  return out;
}

function centreLine(polys) {
  const xs = polys.flat().map((p) => p[0]), ys = polys.flat().map((p) => p[1]);
  const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  const W = 360, H = Math.ceil((box.h / box.w) * (W - 4)) + 4;
  const { grid, sc } = rasterise(polys, box, W, H);
  // Every kept arrow points right: the head tip is the rightmost ink, the tail the ink in the leftmost columns.
  // Small gaps (a brush shaft lifted before the head) are closed before thinning.
  const D = distanceToEdge(grid, W, H);
  const sk = thin(dilate(grid, W, H, 3), W, H);
  const tipPt = polys.flat().reduce((b, p) => (p[0] > b[0] ? p : b));
  const tipPx = [(tipPt[0] - box.x) * sc + 2, (tipPt[1] - box.y) * sc + 2];
  let tx = 0, ty = 0, tn = 0;
  for (let r = 0; r < H; r++) for (let c = 0; c < W * 0.04; c++) if (grid[r * W + c]) { tx += c; ty += r; tn++; }
  const nearest = ([x, y]) => {
    let best = -1, bd = Infinity;
    for (let i = 0; i < W * H; i++) if (sk[i]) { const d = (i % W - x) ** 2 + (((i / W) | 0) - y) ** 2; if (d < bd) { bd = d; best = i; } }
    return best;
  };
  const tailIdx = nearest([tx / tn, ty / tn]);
  const fromTail = walk(sk, W, H, tailIdx);
  let pts = [];
  for (let j = nearest(tipPx); j >= 0; j = fromTail.par[j]) pts.unshift([j % W, (j / W) | 0]);
  // Smooth the pixel staircase, then run the tail out to the edge of the ink and end exactly on the tip.
  pts = pts.map((_, k) => { const w = pts.slice(Math.max(0, k - 3), k + 4); return [w.reduce((s, p) => s + p[0], 0) / w.length, w.reduce((s, p) => s + p[1], 0) / w.length]; });
  const extend = (p, q) => {
    const d = norm([p[0] - q[0], p[1] - q[1]]);
    let e = p;
    for (let k = 0; k < 40; k++) {
      const n = [e[0] + d[0], e[1] + d[1]];
      if (!grid[Math.round(n[1]) * W + Math.round(n[0])]) break;
      e = n;
    }
    return e;
  };
  // The first pixels hook toward a corner of a slanted tail cut; drop them and run straight out instead.
  pts = pts.slice(Math.round(pts.length * 0.06));
  pts.unshift(extend(pts[0], pts[Math.min(6, pts.length - 1)]));
  pts.push(tipPx);
  const toUser = ([c, r]) => [(c - 2) / sc + box.x, (r - 2) / sc + box.y];
  // Shaft thickness: twice the median edge distance along the middle of the centre-line.
  const mid = pts.slice(Math.floor(pts.length * 0.3), Math.ceil(pts.length * 0.6)).map(([c, r]) => D[Math.round(r) * W + Math.round(c)]).sort((p, q) => p - q);
  return { line: pts.map(toUser), thickness: (2 * mid[mid.length >> 1]) / sc };
}

const norm = ([x, y]) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

// ---- per arrow ----
const index = [];
await mkdir(OUT, { recursive: true });
for (const [k, { n, weight, parts }] of KEEP.entries()) {
  const svg = readFileSync(path.join(SRC, `${n}.svg`), 'utf8');
  const found = [...svg.matchAll(/<!--([^>]*?)-->\s*<path[^>]*?\sd="([^"]+)"/g)].map((m) => ({ name: m[1].trim(), d: m[2] }));
  const kept = found.filter((p) => !parts || parts.includes(p.name));
  const subs = kept.flatMap((p) => parsePath(p.d));
  const { line, thickness } = centreLine(flatten(subs));
  const tail = line[0], head = line.at(-1);
  // Turn so tail → head runs along +x, scale the chord to 90, tail at (5, 0); flip so the artwork bows upward.
  const ang = Math.atan2(head[1] - tail[1], head[0] - tail[0]);
  const s = 90 / Math.hypot(head[0] - tail[0], head[1] - tail[1]);
  const cos = Math.cos(-ang), sin = Math.sin(-ang);
  const turn = ([x, y]) => [5 + s * ((x - tail[0]) * cos - (y - tail[1]) * sin), s * ((x - tail[0]) * sin + (y - tail[1]) * cos)];
  const bow = line.map(turn).reduce((acc, p) => acc + p[1], 0);
  const flip = bow > 0;
  const fn = ([x, y]) => { const [u, v] = turn([x, y]); return [u, flip ? -v : v]; };
  const outSubs = mapPath(subs, fn);
  const ys = flatten(outSubs).flat().map((p) => p[1]), xs = flatten(outSubs).flat().map((p) => p[0]);
  const half = Math.ceil(Math.max(Math.abs(Math.min(...ys)), Math.abs(Math.max(...ys))) + 2);
  const x0 = Math.floor(Math.min(0, Math.min(...xs) - 1)), x1 = Math.ceil(Math.max(100, Math.max(...xs) + 1));
  const id = `arrow-${k + 1}`;
  const file = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${-half} ${x1 - x0} ${2 * half}" width="${x1 - x0}" height="${2 * half}">` +
    `<path fill="currentColor" d="${writePath(outSubs)}"/></svg>\n`;
  await writeFile(path.join(OUT, `${id}.svg`), file);
  const cl = resample(line.map(fn), 12).map(([x, y]) => [+f2(x), +f2(y)]);
  index.push({
    id, file: `${id}.svg`, weight, source: { request: JSON.parse(readFileSync(path.join(SRC, `${n}.json`), 'utf8')).request, n, parts: kept.map((p) => p.name) },
    transform: { rotateDeg: +((-ang * 180) / Math.PI).toFixed(1), flipY: flip, scale: +s.toFixed(4) },
    viewBox: [x0, -half, x1 - x0, 2 * half], tail: cl[0], head: cl.at(-1), thickness: +f2(thickness * s), centreLine: cl,
  });
  console.log(id, weight, 'from', n, flip ? 'flipped' : '', 'thickness', f2(thickness * s));
}
await writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n');
