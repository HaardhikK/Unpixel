import { boxCenter, boxDist, boxGap, boxSize, dist, inBox, makeTrack, rootBox, rootMatrix, roundCorners, simplify, unionBox } from './geom.js';
import { centreLine, massNear, rasterize, traceGap } from './raster.js';
import { hsl } from './palette.js';

// Drawings redrawn from a figure: every component is one filled path, named by a comment, in
// back-to-front paint order. Arrows are filled bands; blocks may arrive as several pieces with
// the residual loops left as white gaps between them.

const ARROWISH = /(^|\s)(arrow|connection|connector|line|link|edge|wire)s?($|\s)/;
const BLOCKISH = /block|stack|module|layer|group|container/;

const commentOf = (g) => {
  const c = document.createTreeWalker(g, NodeFilter.SHOW_COMMENT).nextNode();
  return c ? c.nodeValue : '';
};

// `memo` holds what the rasters said about this same drawing before (per component, per residual
// walk): when it is filled, the analysis is pure geometry and needs no raster at all.
export function* parseFigure(svg, { u, setAttr, memo }) {
  const comps = [...svg.querySelectorAll('[data-component-id]')].map((g) => {
    const el = g.querySelector('path');
    return el && { g, el, name: (g.getAttribute('data-name') || commentOf(g)).trim().toLowerCase(), box: rootBox(svg, el) };
  }).filter(Boolean);
  yield;
  const content = unionBox(comps.map((c) => c.box));
  if (!content || comps.length > 180) throw new Error('Figure exceeds motion analysis budget');
  const extent = boxSize(content);
  const scale = Math.min(2, 1600 / Math.max(1, extent.w, extent.h));
  const pixels = comps.reduce((sum, c) => { const b = boxSize(c.box); return sum + b.w * b.h; }, 0) * scale * scale;
  if (!Number.isFinite(pixels) || pixels > 12000000) throw new Error('Figure exceeds raster budget');
  const T = 0.0115 * Math.max(boxSize(content).w, boxSize(content).h);
  for (const [i, c] of comps.entries()) {
    c.memo = memo.comps[i] ||= {};
    if (c.memo.area == null) {
      c.raster = rasterize(svg, [c.el], c.box, scale);
      c.memo.area = c.raster.count / scale / scale;
      yield;
    }
    c.thick = (2 * c.memo.area) / Math.max(1, c.el.getTotalLength());
    c.long = Math.max(boxSize(c.box).w, boxSize(c.box).h);
    const arrowish = ARROWISH.test(c.name);
    const thin = c.thick < T && c.long > 3 * c.thick && c.long > 1.2 * T;
    c.type = !c.name ? (c.long < 2.5 * T ? 'head' : 'stage')
      : thin && (arrowish || c.long > 4 * c.thick) ? 'band'
      : arrowish ? (c.long < 2.5 * T ? 'head' : 'stage')
      : 'node';
  }
  const of = (type) => comps.filter((c) => c.type === type);

  const groups = findContainers(svg, comps, T);
  yield;
  const nodes = namedNodes(svg, of('node'), setAttr);
  yield;
  const chains = yield* chainBands(svg, of('band'), nodes, T, u, scale);
  const flowDir = orient(chains, nodes);
  const implicit = columnLinks(nodes, chains, flowDir, content, u);
  yield;
  const residuals = yield* traceResiduals(svg, comps, nodes, [...chains, ...implicit].filter((c) => c.from), groups, flowDir, T, u, scale, memo.walks);

  const lineW = Math.max(1.4 * u, Math.min(...chains.map((c) => c.thick), T) * 0.55);
  const edges = [...chains, ...implicit, ...residuals];
  for (const e of edges) e.items = itemsOf(e, lineW);

  // Silent leftovers (unused heads, unnamed pieces, pieces outside any block) keep their place
  // and arrive with the stage.
  const used = new Set([...groups.flatMap((g) => g.comps), ...residuals.map((r) => r.headComp).filter(Boolean)]);
  const leftovers = comps.filter((c) => (c.type === 'stage' || c.type === 'head') && !used.has(c));
  if (leftovers.length) {
    (groups[0] || groups[groups.push({ id: 'base', name: 'Base', kind: 'group', comps: [], items: [] }) - 1]).comps.push(...leftovers);
  }
  for (const g of groups) {
    g.items = g.comps.map((c) => ({ el: c.el, role: 'fade' }));
    for (const c of g.comps) c.el.classList.add('flow-el', ...(leftovers.includes(c) ? [] : ['flow-stage']));
  }
  for (const r of residuals) if (r.headComp) r.headComp.el.classList.add('flow-el', 'flow-band');
  for (const c of chains) for (const s of c.segments) s.el.classList.add('flow-el', 'flow-band');
  return { nodes, edges, groups, flowDir, lineW };
}

// Blocks: a low-saturation named shape whose cluster of block pieces (shapes within a small gap of
// each other) holds two or more other named items. Named "...block" also counts.
function findContainers(svg, comps, T) {
  const pieces = comps.filter((c) => c.type === 'stage');
  const named = comps.filter((c) => c.type === 'node');
  const groups = [];
  for (const c of named) {
    const tone = hsl(c.el.getAttribute('fill'));
    if (!BLOCKISH.test(c.name) && !(tone && tone.s < 0.12)) continue;
    const cluster = [c];
    for (let grew = true; grew;) {
      grew = false;
      for (const p of pieces) {
        if (!cluster.includes(p) && cluster.some((q) => boxGap(q.box, p.box) < 1.2 * T)) { cluster.push(p); grew = true; }
      }
    }
    const box = unionBox(cluster.map((q) => q.box));
    const inside = named.filter((n) => n !== c && inBox(box, boxCenter(n.box))).length;
    if (inside < 2 && !BLOCKISH.test(c.name)) continue;
    c.type = 'container';
    for (const q of cluster) pieces.splice(pieces.indexOf(q), 1);
    groups.push({ id: slug(c.name), name: c.name, kind: 'group', comps: cluster, caption: c.name, box });
  }
  return groups.sort((a, b) => a.box.x0 - b.box.x0);
}

const slug = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'item';

function namedNodes(svg, comps, setAttr) {
  const fills = new Map(), seen = new Map();
  return comps.map((c) => {
    if (!fills.has(c.name)) fills.set(c.name, c.el.getAttribute('fill'));
    setAttr(c.el, 'fill', fills.get(c.name));
    c.el.classList.add('flow-el', 'flow-fig-node');
    const k = (seen.get(c.name) || 0) + 1;
    seen.set(c.name, k);
    return {
      id: slug(c.name) + (k > 1 ? '-' + k : ''), name: c.name, kind: 'node', comp: c,
      body: c.el, shapes: [c.el], texts: [], box: c.box, round: Math.abs(boxSize(c.box).w - boxSize(c.box).h) < 0.2 * boxSize(c.box).w,
    };
  });
}

// Each band's centre-line from its skeleton; bands whose ends meet (an arrow cut in two where it
// crosses a block's edge) are chained; chain ends go to the nearest node, or stay free (an input).
function* chainBands(svg, bands, nodes, T, u, scale) {
  for (const b of bands) {
    if (!b.memo.pts) {
      const r = b.raster || rasterize(svg, [b.el], b.box, scale);
      let pts = simplify(yield* centreLine(r), 0.6 * u);
      if (pts.length < 2) pts = [boxCenter(b.box), boxCenter(b.box)];
      const ext = (p, q) => { const d = dist(p, q) || 1, k = b.thick / 2; return { x: p.x + ((p.x - q.x) / d) * k, y: p.y + ((p.y - q.y) / d) * k }; };
      if (dist(pts[0], pts.at(-1)) > 0) pts = [ext(pts[0], pts[1]), ...pts.slice(1, -1), ext(pts.at(-1), pts.at(-2))];
      // Heads here are tapered tips and tails are cut square: the head is the end with less ink near it.
      const m0 = massNear(r, pts[0], b.thick), m1 = massNear(r, pts.at(-1), b.thick);
      Object.assign(b.memo, { pts, headAt: m0 > m1 * 1.2 ? 1 : m1 > m0 * 1.2 ? 0 : -1 });
      yield;
    }
    b.pts = b.memo.pts;
    b.headAt = b.memo.headAt;
  }
  const nearest = (p) => nodes.reduce((a, n) => { const d = boxDist(n.box, p); return d < a.d ? { n, d } : a; }, { n: null, d: Infinity });
  const ends = bands.flatMap((b) => [{ b, i: 0 }, { b, i: 1 }]).map((e) => ({ ...e, p: e.i ? e.b.pts.at(-1) : e.b.pts[0] }));
  const link = new Map();
  const pairs = [];
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    if (ends[i].b !== ends[j].b) pairs.push([dist(ends[i].p, ends[j].p), ends[i], ends[j]]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  for (const [d, a, b] of pairs) {
    if (d > 1.2 * T || link.has(a) || link.has(b) || d > nearest(a.p).d || d > nearest(b.p).d) continue;
    link.set(a, b); link.set(b, a);
  }
  const endOf = (b, i) => ends.find((e) => e.b === b && e.i === i);
  const done = new Set(), chains = [];
  for (const start of ends) {
    if (done.has(start.b) || link.has(start)) continue;
    const segments = [];
    let cur = start;
    while (cur && !done.has(cur.b)) {
      done.add(cur.b);
      segments.push({ el: cur.b.el, comp: cur.b, pts: cur.i ? [...cur.b.pts].reverse() : cur.b.pts, headAt: cur.b.headAt < 0 ? -1 : cur.b.headAt === cur.i ? 0 : 1 });
      cur = link.get(endOf(cur.b, 1 - cur.i));
    }
    chains.push(segments);
  }
  for (const b of bands) if (!done.has(b)) chains.push([{ el: b.el, comp: b, pts: b.pts, headAt: b.headAt }]);

  return chains.map((segments) => {
    const pts = segments.flatMap((s) => s.pts);
    const a = nearest(pts[0]), z = nearest(pts.at(-1)), tol = 28 * u;
    let from = a.d < tol ? a.n : null, to = z.d < tol ? z.n : null;
    if (from && from === to) { if (a.d < z.d) to = null; else from = null; }
    const vote = segments.reduce((s, g) => s + (g.headAt === 1 ? 1 : g.headAt === 0 ? -1 : 0), 0);
    const label = segments.map((s) => s.comp.name).find((n) => n && !ARROWISH.test(n)) || '';
    return { kind: 'edge', segments, pts, from, to, vote, label, thick: Math.min(...segments.map((s) => s.comp.thick)) };
  });
}

// Direction of every chain: its arrowhead when there is one; otherwise a tail leaves its node on
// the downstream side and a head enters on the upstream side, with "downstream" learned from the
// chains whose heads are clear. A node joined by nothing else is a source.
function orient(chains, nodes) {
  let fx = 0, fy = 0;
  for (const c of chains) {
    if (!c.vote) continue;
    const [p, q] = c.vote > 0 ? [c.pts[0], c.pts.at(-1)] : [c.pts.at(-1), c.pts[0]];
    const d = dist(p, q) || 1;
    fx += (q.x - p.x) / d; fy += (q.y - p.y) / d;
  }
  // Block diagrams run along an axis: snap the learned direction to the nearest one.
  const f = Math.hypot(fx, fy) < 0.3 ? { x: 0, y: -1 }
    : Math.abs(fx) > Math.abs(fy) ? { x: Math.sign(fx), y: 0 } : { x: 0, y: Math.sign(fy) };
  const degree = (n) => chains.filter((c) => c.from === n || c.to === n).length;
  const side = (n, p, sign) => {
    if (!n) return 0;
    const c = boxCenter(n.box), s = boxSize(n.box), half = Math.abs(f.x) * s.w / 2 + Math.abs(f.y) * s.h / 2 || 1;
    return (sign * ((p.x - c.x) * f.x + (p.y - c.y) * f.y)) / half;
  };
  for (const c of chains) {
    const p0 = c.pts[0], p1 = c.pts.at(-1);
    let score = 3 * Math.sign(c.vote);
    if (c.from && c.to) score += side(c.from, p0, 1) + side(c.to, p1, -1) + (degree(c.from) === 1 ? 1 : 0) - (degree(c.to) === 1 ? 1 : 0);
    else score += Math.sign((p1.x - p0.x) * f.x + (p1.y - p0.y) * f.y) * (c.from || c.to ? 1 : 0) + (c.from ? 0.25 : -0.25) * (c.to ? 0 : 1);
    if (score < 0) {
      [c.from, c.to] = [c.to, c.from];
      c.pts = [...c.pts].reverse();
      c.segments = [...c.segments].reverse().map((s) => ({ ...s, pts: [...s.pts].reverse() }));
    }
    c.track = makeTrack(roundCorners(c.pts, 7));
    const a = c.from?.name, b = c.to?.name;
    c.name = a && b ? `${a} → ${b}` : c.label || (a ? `${a} →` : `→ ${b}`);
  }
  const seen = new Map();
  for (const c of chains) {
    const base = slug(c.label || `${c.from?.id || 'in'}-to-${c.to?.id || 'out'}`);
    const k = (seen.get(base) || 0) + 1;
    seen.set(base, k);
    c.id = base + (k > 1 ? '-' + k : '');
  }
  return f;
}

// Boxes stacked in one column along the flow, with nothing between them and no arrow joining
// them, are joined anyway: a sublayer sitting on its "add & norm", or a trunk drawn as a white gap.
function columnLinks(nodes, chains, f, content, u) {
  const along = (p) => p.x * f.x + p.y * f.y;
  const linked = (a, b) => chains.some((c) => (c.from === a && c.to === b) || (c.from === b && c.to === a));
  const links = [];
  const maxGap = 0.13 * Math.max(boxSize(content).w, boxSize(content).h);
  for (const a of nodes) {
    let best = null;
    for (const b of nodes) {
      if (a === b) continue;
      const sa = boxSize(a.box), sb = boxSize(b.box);
      const across = Math.abs(f.y) > Math.abs(f.x)
        ? Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0) - 0.6 * Math.min(sa.w, sb.w)
        : Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0) - 0.6 * Math.min(sa.h, sb.h);
      const gap = along(boxCenter(b.box)) - along(boxCenter(a.box)) - (Math.abs(f.x) * (sa.w + sb.w) + Math.abs(f.y) * (sa.h + sb.h)) / 2;
      if (across < 0 || gap < -2 * u || gap > maxGap) continue;
      if (!best || gap < best.gap) best = { b, gap };
    }
    if (!best || linked(a, best.b) || chains.some((c) => c.from === a)) continue;
    const p = edgePoint(a.box, f, 1), q = edgePoint(best.b.box, f, -1);
    links.push({
      kind: 'edge', id: `${a.id}-to-${best.b.id}`, name: `${a.name} → ${best.b.name}`, from: a, to: best.b,
      track: makeTrack([p, q]), drawn: best.gap > 10 * u,
    });
  }
  return links;
}

const edgePoint = (b, f, sign) => {
  const c = boxCenter(b), s = boxSize(b);
  return { x: c.x + (sign * f.x * s.w) / 2, y: c.y + (sign * f.y * s.h) / 2 };
};

// Residual loops: a small head pressed against a box's side, at the end of a white channel that
// leaves the trunk below. The channel is walked from the head back to the trunk arrow it left.
function* traceResiduals(svg, comps, nodes, trunks, groups, f, T, u, scale, walks) {
  // Each segment's root-to-own matrix, worked out once: the gap walk asks for it at every step.
  const inverses = new Map();
  const inverseOf = (el) => {
    if (!inverses.has(el)) inverses.set(el, rootMatrix(svg, el).inverse());
    return inverses.get(el);
  };
  const near = (box, p, m) => p.x > box.x0 - m && p.x < box.x1 + m && p.y > box.y0 - m && p.y < box.y1 + m;
  const reach = new Map(trunks.filter((c) => !c.segments && c.drawn).map((c) => [c, unionBox(c.track.points.map((p) => ({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })))]));
  // The trunk a root point lies on: inside an arrow band, or on a trunk that is itself only a gap.
  const trunkAt = (p, filled) => trunks.find((c) => (c.segments
    ? filled && c.segments.some((s) => inBox(s.comp.box, p) && s.el.isPointInFill(new DOMPoint(p.x, p.y).matrixTransform(inverseOf(s.el))))
    : c.drawn && near(reach.get(c), p, 1.5 * u) && c.track.nearest(p).dist < 1.5 * u));
  const heads = comps.filter((c) => c.type === 'head');
  const vertical = Math.abs(f.y) >= Math.abs(f.x);
  const out = [];
  for (const [ni, n] of nodes.entries()) {
    const candidates = heads.map((h) => ({ h, c: boxCenter(h.box), d: boxGap(h.box, n.box) }))
      .filter(({ c, d }) => d < T && (vertical ? c.y > n.box.y0 && c.y < n.box.y1 && (c.x < n.box.x0 || c.x > n.box.x1)
        : c.x > n.box.x0 && c.x < n.box.x1 && (c.y < n.box.y0 || c.y > n.box.y1)));
    for (const sideSign of [-1, 1]) {
      const pick = candidates.filter(({ c }) => Math.sign(vertical ? c.x - (n.box.x0 + n.box.x1) / 2 : c.y - (n.box.y0 + n.box.y1) / 2) === sideSign)
        .sort((a, b) => a.d - b.d)[0];
      if (!pick) continue;
      const group = groups.find((g) => inBox(g.box, pick.c));
      if (!group) continue;
      const key = `${ni}:${sideSign}`;
      if (!(key in walks)) walks[key] = yield* walkResidual(svg, comps, group, pick, vertical, sideSign, u, scale, trunks, trunkAt);
      const found = walks[key];
      const hitChain = found && trunks[found.hit];
      if (!hitChain || hitChain.to === n) continue;
      const route = found.route.map((p) => ({ ...p }));
      const branch = hitChain.track.nearest(route[0]);
      const tip = vertical ? { x: sideSign > 0 ? n.box.x1 : n.box.x0, y: pick.c.y } : { x: pick.c.x, y: sideSign > 0 ? n.box.y1 : n.box.y0 };
      route[0] = hitChain.track.at(branch.s);
      const loop = [...simplify(route, 1.5 * u), tip];
      const head = loop.length - 1;
      out.push({
        kind: 'edge', id: `${hitChain.from.id}-residual-${n.id}`, name: `${hitChain.from.name} → ${n.name} (residual)`,
        from: hitChain.from, to: n, headComp: pick.h, residual: true,
        overlay: makeTrack(roundCorners(loop.slice(0, head), 6 * u)),
        track: makeTrack(roundCorners([...hitChain.track.slice(0, branch.s), ...loop.slice(1)], 6 * u)),
      });
      heads.splice(heads.indexOf(pick.h), 1);
    }
  }
  return out;
}

// One residual channel walked through a raster of its block: the route (trunk end first) and the
// index of the trunk it reached, or null.
function* walkResidual(svg, comps, group, pick, vertical, sideSign, u, scale, trunks, trunkAt) {
  const area = { x0: group.box.x0 - 4 * u, y0: group.box.y0 - 4 * u, x1: group.box.x1 + 4 * u, y1: group.box.y1 + 4 * u };
  const r = rasterize(svg, comps.filter((c) => boxGap(c.box, area) <= 0).map((c) => c.el), area, scale);
  yield;
  const dir = vertical ? { x: sideSign, y: 0 } : { x: 0, y: sideSign };
  const outer = vertical ? { x: sideSign > 0 ? pick.h.box.x1 : pick.h.box.x0, y: pick.c.y } : { x: pick.c.x, y: sideSign > 0 ? pick.h.box.y1 : pick.h.box.y0 };
  const start = r.toPx({ x: outer.x + dir.x * u, y: outer.y + dir.y * u });
  let hit = null;
  // Arrow bands are filled in the raster, so only filled pixels need the exact test against them.
  const stop = (px) => !!(hit = trunkAt(r.toRoot(px.x, px.y), r.at(px.x, px.y)));
  const walk = yield* traceGap(r, start, dir, stop);
  if (!walk || !hit) return null;
  return { route: walk.points.map((p) => r.toRoot(p.x, p.y)).reverse(), hit: trunks.indexOf(hit) };
}

function itemsOf(e, lineW) {
  if (e.segments) return [{ role: 'band', els: e.segments.map((s) => s.el), track: e.track, width: e.thick }];
  if (e.residual) return [{ role: 'overlay', track: e.overlay, width: lineW, head: e.headComp.el }];
  if (e.drawn) return [{ role: 'overlay', track: e.track, width: lineW, arrow: true }];
  return [];
}
