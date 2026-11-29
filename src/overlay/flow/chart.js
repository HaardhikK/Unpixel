import { boxCenter, boxDist, dist, makeTrack, rootBox, samplePath, unionBox } from './geom.js';
import { hsl } from './palette.js';

// Charts and structured diagrams: items are <g data-part> groups (one item may span several
// groups), arrows are an open stroked path plus a separate small filled triangle.

const FRAME = new Set(['axis', 'axis-title', 'grid', 'tick']);
const STRIP = '[data-role="title"], [data-role="caption"], [data-role="legend"], [data-role="source"], [data-role="background"]';
const DRAWN = 'path, rect, circle, ellipse, line, polyline, polygon, text';

const nameOf = (el) => el.getAttribute('data-name')
  || [...el.children].find((c) => c.localName === 'title')?.textContent.trim() || '';

function kindOf(el, u) {
  if (el.localName === 'text') return 'text';
  const fill = el.getAttribute('fill');
  if (el.localName === 'line' || el.localName === 'polyline' || fill === 'none') {
    return el.hasAttribute('stroke-dasharray') ? 'dotted' : 'stroke';
  }
  const b = el.getBBox(), stroke = el.getAttribute('stroke');
  if (el.localName === 'path' && (!stroke || stroke === 'none') && Math.max(b.width, b.height) < 12 * u) return 'head';
  return 'shape';
}

// The head vertex furthest from where its line ends: the arrow's true tip.
function tipOf(svg, head, from) {
  return samplePath(svg, head, 1).reduce((a, p) => (dist(p, from) > dist(a, from) ? p : a));
}

export function* parseChart(svg, { u, setAttr }) {
  for (const n of svg.querySelectorAll(STRIP)) n.remove();
  for (const n of svg.querySelectorAll(':scope > rect')) {
    if (/^(#fff(fff)?|white)$/i.test(n.getAttribute('fill') || '')) n.remove();
  }
  const parts = new Map();
  for (const el of svg.querySelectorAll('[data-part]')) {
    if (el.parentElement.closest('[data-part]')) continue;
    const id = el.getAttribute('data-part');
    let part = parts.get(id);
    if (!part) parts.set(id, (part = { id, name: nameOf(el) || id, roles: new Set(), els: [] }));
    if (el.dataset.role) part.roles.add(el.dataset.role);
    part.els.push(...(el.matches(DRAWN) ? [el] : el.querySelectorAll(DRAWN)));
  }
  for (const t of svg.querySelectorAll('title, desc, metadata')) t.remove();
  yield;

  const items = (part, kind) => part.els.filter((e) => e.kindOf === kind);
  for (const part of parts.values()) {
    for (const el of part.els) el.kindOf = kindOf(el, u);
    const roles = [...part.roles];
    part.type = roles.length && roles.every((r) => FRAME.has(r)) ? 'frame'
      : !items(part, 'shape').length && items(part, 'stroke').length ? 'edge'
      : part.els.length ? 'node' : 'none';
  }
  const all = [...parts.values()];
  const lineOf = (el) => ({ el, pts: samplePath(svg, el) });

  // Heads are matched to the line whose end they sit on, not to their group's name: the picture
  // model sometimes files a head under a neighbouring edge.
  function pairHeads(lines, heads) {
    for (const h of heads) {
      const c = boxCenter(rootBox(svg, h.el));
      const best = lines.reduce((a, l) => (!a || dist(l.pts.at(-1), c) < dist(a.pts.at(-1), c) ? l : a), null);
      if (best && dist(best.pts.at(-1), c) < 10 * u && !best.head) best.head = h;
    }
  }

  const edgeParts = all.filter((p) => p.type === 'edge');
  const edgeLines = [];
  for (const p of edgeParts) {
    const strokes = items(p, 'stroke').map(lineOf);
    edgeLines.push(Object.assign(strokes.reduce((a, s) => (s.el.getTotalLength() > a.el.getTotalLength() ? s : a)), { part: p }));
    yield;
  }
  pairHeads(edgeLines, edgeParts.flatMap((p) => items(p, 'head').map((el) => ({ el, part: p }))));

  const nodes = all.filter((p) => p.type === 'node').map((p) => {
    const shapes = items(p, 'shape'), texts = items(p, 'text');
    const box = unionBox((shapes.length ? shapes : texts).map((e) => rootBox(svg, e)));
    const body = shapes.reduce((a, s) => (!a || area(svg, s) > area(svg, a) ? s : a), null);
    return { id: p.id, name: p.name, kind: 'node', part: p, shapes, texts, box, body, bar: p.roles.has('series') };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const edges = edgeLines.map((l) => {
    const pts = l.head ? [...l.pts, tipOf(svg, l.head.el, l.pts.at(-1))] : l.pts;
    return {
      id: l.part.id, name: l.part.name, kind: 'edge', line: l.el, linePts: l.pts, head: l.head?.el || null,
      texts: items(l.part, 'text'), track: makeTrack(pts), from: null, to: null,
    };
  });
  resolveEnds(nodes, edges, byId, u);
  yield;

  const frameParts = all.filter((p) => p.type === 'frame');
  const frame = frameParts.map((p) => {
    const lines = items(p, 'stroke').map(lineOf);
    pairHeads(lines, items(p, 'head').map((el) => ({ el })));
    return { part: p, lines };
  });

  restyle(svg, nodes, edges, frame, { u, setAttr });
  yield;

  const group = frameParts.length ? {
    id: 'axes', name: 'Axes', kind: 'group',
    items: frame.flatMap(({ part, lines }) => [
      ...lines.map((l) => ({ el: l.el, role: 'line', head: l.head?.el, track: makeTrack(l.pts) })),
      ...part.els.filter((e) => e.kindOf === 'dotted' || e.kindOf === 'shape').map((el) => ({ el, role: 'fade' })),
      ...items(part, 'text').map((el) => ({ el, role: 'text' })),
    ]),
  } : null;

  for (const n of nodes) {
    n.items = [
      ...n.shapes.map((el) => ({ el, role: n.bar ? 'bar' : el.classList.contains('flow-dot') ? 'dot' : 'outline' })),
      ...n.texts.map((el) => ({ el, role: 'text' })),
    ];
  }
  for (const e of edges) {
    e.items = [{ el: e.line, role: 'line', head: e.head, track: makeTrack(e.linePts) },
      ...e.texts.map((el) => ({ el, role: 'text', late: true }))];
  }
  return { nodes, edges: edges.filter((e) => e.from || e.to), groups: group ? [group] : [], rail: railOf(svg, nodes, frame, edges) };
}

const area = (svg, el) => { const b = rootBox(svg, el); return (b.x1 - b.x0) * (b.y1 - b.y0); };

// An edge joins the node nearest each end of its path. An end that lies on another edge's line
// (a branch leaving a line, or a line merging into one) takes that edge's node. When the part's
// own slug names two known nodes ("a.b"), that is taken as the truth.
function resolveEnds(nodes, edges, byId, u) {
  const near = (p) => nodes.reduce((a, n) => {
    const d = boxDist(n.box, p);
    return d < a.d ? { n, d } : a;
  }, { n: null, d: Infinity });
  const onLine = (p, self) => edges.find((e) => e !== self && e.track.nearest(p).dist < 2 * u);
  for (const e of edges) {
    for (const [end, p] of [['from', e.track.start], ['to', e.track.end]]) {
      const n = near(p), other = n.d > 3 * u ? onLine(p, e) : null;
      e[end] = other ? { via: other } : n.d < 40 * u ? n.n : null;
    }
  }
  for (const e of edges) {
    for (const end of ['from', 'to']) {
      let ref = e[end];
      for (let hop = 0; ref && ref.via && hop < 8; hop++) ref = ref.via[end];
      e[end] = ref && !ref.via ? ref : null;
    }
    const dot = [...e.id.matchAll(/\./g)].map((m) => m.index)
      .map((i) => [byId.get(e.id.slice(0, i)), byId.get(e.id.slice(i + 1))]).find(([a, b]) => a && b);
    if (dot) [e.from, e.to] = dot;
  }
}

// Consistent weights, rounded joins, and fills re-toned from the accent: white boxes get a whisper
// of tint, greys become graded tints (keeping groups apart), the saturated highlight becomes the accent.
function restyle(svg, nodes, edges, frame, { u, setAttr }) {
  const fills = new Map();
  for (const n of nodes) for (const s of n.shapes) fills.set(s, s.getAttribute('fill') || '#000000');
  const greys = [...new Set([...fills.values()].filter((f) => { const c = hsl(f); return c && c.s <= 0.35 && c.l < 0.97; }))]
    .sort((a, b) => hsl(b).l - hsl(a).l);
  const toneOf = (f) => {
    const c = hsl(f);
    if (!c || c.l >= 0.97) return '0';
    if (c.s > 0.35) return 'key';
    return String(Math.min(3, 1 + greys.indexOf(f)));
  };
  for (const n of nodes) {
    for (const s of n.shapes) {
      const b = rootBox(svg, s), small = Math.max(b.x1 - b.x0, b.y1 - b.y0) < 16 * u;
      s.classList.add('flow-el', 'flow-shape', ...(n.bar ? ['flow-bar'] : small ? ['flow-dot'] : []));
      s.dataset.flowTone = toneOf(fills.get(s));
      if (s.localName === 'rect' && !n.bar && !small && !s.hasAttribute('rx')) {
        setAttr(s, 'rx', Math.min(4 * u, (b.y1 - b.y0) * 0.2).toFixed(2));
      }
    }
    const keyBoxes = n.shapes.filter((s) => s.dataset.flowTone === 'key').map((s) => rootBox(svg, s));
    for (const t of n.texts) {
      const c = boxCenter(rootBox(svg, t));
      const on = keyBoxes.some((b) => c.x > b.x0 && c.x < b.x1 && c.y > b.y0 && c.y < b.y1);
      t.classList.add('flow-el', 'flow-text', ...(on ? ['flow-text-on'] : []));
    }
  }
  for (const e of edges) {
    e.line.classList.add('flow-el', 'flow-line');
    if (e.head) e.head.classList.add('flow-el', 'flow-head');
    for (const t of e.texts) t.classList.add('flow-el', 'flow-text');
  }
  for (const { part, lines } of frame) {
    for (const el of part.els) el.classList.add('flow-el');
    for (const l of lines) {
      l.el.classList.add('flow-axis');
      if (l.head) l.head.el.classList.add('flow-head', 'flow-axis-head');
    }
    for (const el of part.els) {
      if (el.kindOf === 'dotted') el.classList.add('flow-grid');
      if (el.kindOf === 'text') el.classList.add('flow-text', 'flow-text-quiet');
    }
  }
}

// With no edges, signal rides the axis the items are laid out along (a timeline's line, a bar
// chart's baseline); each item sits at the point of the rail nearest its centre.
function railOf(svg, nodes, frame, edges) {
  if (edges.some((e) => e.from && e.to) || nodes.length < 2) return null;
  const cs = nodes.map((n) => boxCenter(n.box));
  const spreadX = Math.max(...cs.map((c) => c.x)) - Math.min(...cs.map((c) => c.x));
  const spreadY = Math.max(...cs.map((c) => c.y)) - Math.min(...cs.map((c) => c.y));
  const lines = frame.flatMap((f) => f.lines).map((l) => ({ ...l, track: makeTrack(l.pts) }))
    .filter((l) => {
      const dx = Math.abs(l.track.end.x - l.track.start.x), dy = Math.abs(l.track.end.y - l.track.start.y);
      return spreadX >= spreadY ? dx > dy : dy > dx;
    });
  if (!lines.length) return null;
  const rail = lines.reduce((a, l) => (l.track.length > a.track.length ? l : a)).track;
  const stops = nodes.map((n, i) => ({ node: n, s: rail.nearest(cs[i]).s })).sort((a, b) => a.s - b.s);
  return { track: rail, stops };
}
