// Checks on F13's pictures (right subject, real part names, the right kind of picture) and SVG geometry helpers.
import { decide } from '../partners/gemini.mjs';
import { CHECK_MS } from '../timing.mjs';

// Measured: good photos and drawings scored 0.58 to 0.83, wrong subjects 0.11 to 0.22.
const PICTURE_PASS = 0.4;
// Real part names scored 0.39 and up; names from another object or generic fittings 0.35 and below.
const LABEL_PASS = 0.37;
const MAX_LABELS = 30;

// Asks whether a returned picture (PNG) really shows what was requested.
export async function checkPicture({ png, request, signal }) {
  const answers = await decide(`A picture drawn for a teaching app. It was requested as: "${request}".`, {
    correct: {
      type: 'noul',
      instructions: 'Does this picture clearly and correctly show the requested thing, with no obvious factual error such as a wrong object, a wrong number of major parts or parts in impossible places? Style and simplification do not matter.',
    },
  }, { image: png, signal, timeoutMs: CHECK_MS });
  const p = Number(answers.correct?.noul) || 0;
  return { ok: p >= PICTURE_PASS, reason: `p=${p.toFixed(2)}` };
}

// Thresholds for the per-picture decision. A realistic picture is dropped only when the model is fairly sure its
// subject is not a real, visible thing; a chart only when realistic pictures remain to carry the answer.
const REAL_PASS = 0.35;
const CHART_PASS = 0.4;

// One decision call for all pictures of an answer: realistic (a real, visible thing, drawn by F13 from a reference
// photo) or chart (abstract structure, steps, figures, time). Returns the ids to drop and a line for the trace.
export async function vetPictures({ assets, question, subject, signal }) {
  // A figure (a published diagram redrawn by F13) is abstract by design and is not asked about.
  const realistic = assets.filter((a) => a.kind === 'drawing' && !a.figure);
  const figures = assets.filter((a) => a.figure);
  const questions = {};
  for (const a of realistic) {
    questions[`real_${a.id}`] = {
      type: 'noul',
      instructions: `Is "${a.request.split(',')[0]}" a real, physical, visible thing (an object, machine, part, organism, building or place) that could be photographed? Software, AI models, algorithms, papers, theories, ideas and processes are not.`,
    };
  }
  for (const a of assets.filter((x) => x.kind !== 'drawing')) {
    questions[`chart_${a.id}`] = {
      type: 'noul',
      instructions: `Does the chart "${a.request.slice(0, 160)}" teach something real pictures of real things cannot: a genuine sequence of steps, an abstract structure, figures to compare or dates? Answer no if the subject is a visible thing whose pictures already explain it, or if it repeats the structure a planned figure already shows${realistic.length + figures.length ? ` (pictures planned: ${[...figures, ...realistic].map((r) => r.request.split(',')[0]).join('; ')})` : ''}.`,
    };
  }
  if (!Object.keys(questions).length) return { drop: [], detail: '' };
  const answers = await decide(`Pictures planned for a teaching answer. Question: "${question}".${subject ? ` Subject: ${subject}.` : ''}`, questions, { signal, timeoutMs: CHECK_MS });
  const p = (key) => Number(answers[key]?.noul) || 0;
  const drop = [];
  const notes = [];
  for (const a of realistic) {
    const v = p(`real_${a.id}`);
    notes.push(`${a.id} realistic ${v.toFixed(2)}`);
    if (v < REAL_PASS) drop.push(a.id);
  }
  const realisticLeft = realistic.filter((a) => !drop.includes(a.id)).length + figures.length;
  for (const a of assets.filter((x) => x.kind !== 'drawing')) {
    const v = p(`chart_${a.id}`);
    notes.push(`${a.id} chart ${v.toFixed(2)}`);
    if (v < CHART_PASS && realisticLeft > 0) drop.push(a.id);
  }
  return { drop, detail: `${notes.join(', ')}${drop.length ? `; dropped ${drop.join(', ')}` : ''}` };
}

// The points a path passes through or bends towards (end and control points), in absolute coordinates.
// Control points can lie outside the curve, so the box is a slight over-estimate, the same for both drawings.
function pathPoints(d) {
  const tokens = String(d).match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? [];
  const pts = [];
  let i = 0;
  let cmd = '';
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  const num = () => Number(tokens[i++]);
  const arity = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7, Z: 0 };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const up = cmd.toUpperCase();
    const rel = cmd !== up;
    if (!(up in arity)) return pts;
    if (up === 'Z') {
      [x, y] = [sx, sy];
      continue;
    }
    if (i + arity[up] > tokens.length || tokens.slice(i, i + arity[up]).some((t) => /[a-zA-Z]/.test(t))) return pts;
    const bx = rel ? x : 0;
    const by = rel ? y : 0;
    if (up === 'H') x = bx + num();
    else if (up === 'V') y = by + num();
    else if (up === 'A') {
      i += 5;
      x = bx + num();
      y = by + num();
    } else {
      for (let k = 0; k < arity[up]; k += 2) {
        const px = bx + num();
        const py = by + num();
        pts.push([px, py]);
        if (k === arity[up] - 2) [x, y] = [px, py];
      }
    }
    pts.push([x, y]);
    if (up === 'M') {
      [sx, sy] = [x, y];
      cmd = rel ? 'l' : 'L';
    }
  }
  return pts;
}

const SHAPES = {
  rect: (a) => [[+a.x || 0, +a.y || 0], [(+a.x || 0) + (+a.width || 0), (+a.y || 0) + (+a.height || 0)]],
  circle: (a) => [[a.cx - a.r, a.cy - a.r], [+a.cx + +a.r, +a.cy + +a.r]],
  ellipse: (a) => [[a.cx - a.rx, a.cy - a.ry], [+a.cx + +a.rx, +a.cy + +a.ry]],
  line: (a) => [[+a.x1, +a.y1], [+a.x2, +a.y2]],
  polygon: (a) => (String(a.points).match(/-?[\d.]+/g) ?? []).map(Number).reduce((acc, v, k, all) => (k % 2 ? acc : [...acc, [v, all[k + 1]]]), []),
};
SHAPES.polyline = SHAPES.polygon;

// The inside of the group whose opening tag ends at `from`, up to its own closing tag (nested groups counted).
function groupBody(svg, from) {
  const tag = /<g\b[^>]*?(\/)?>|<\/g>/g;
  tag.lastIndex = from;
  let depth = 1;
  for (let m; (m = tag.exec(svg));) {
    if (m[0] === '</g>') depth--;
    else if (!m[1]) depth++;
    if (!depth) return svg.slice(from, m.index);
  }
  return svg.slice(from);
}

// Bounding box [x, y, w, h] of each component, from the geometry of its shapes (F13 writes absolute
// coordinates and no transforms on parts). Labels added after the parts are outside every component.
function componentBoxes(svg) {
  const boxes = new Map();
  for (const m of svg.matchAll(/<g\b[^>]*\bdata-component-id="([^"]+)"[^>]*>/g)) {
    const body = groupBody(svg, m.index + m[0].length);
    const pts = [];
    for (const el of body.matchAll(/<(path|rect|circle|ellipse|line|polygon|polyline)\b([^>]*)>/g)) {
      const attrs = Object.fromEntries([...el[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
      const found = el[1] === 'path' ? pathPoints(attrs.d ?? '') : SHAPES[el[1]](attrs);
      pts.push(...found.filter(([px, py]) => Number.isFinite(px) && Number.isFinite(py)));
    }
    if (!pts.length) continue;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    const before = boxes.get(m[1]);
    // The same part may come in several groups: their boxes are joined.
    if (!before) boxes.set(m[1], box);
    else {
      const x0 = Math.min(before[0], box[0]);
      const y0 = Math.min(before[1], box[1]);
      boxes.set(m[1], [x0, y0, Math.max(before[0] + before[2], box[0] + box[2]) - x0, Math.max(before[1] + before[3], box[1] + box[3]) - y0]);
    }
  }
  return boxes;
}

const BOX_TOLERANCE = 2;

// Whether a labelled SVG is the same drawing as the one whose PNG is on screen: the same parts, each with its
// box (position and size) within a couple of units, for at least nine parts in ten.
export function sameDrawing(plainSvg, labelledSvg) {
  const a = componentBoxes(plainSvg);
  const b = componentBoxes(labelledSvg);
  if (!a.size || a.size !== b.size) return false;
  let same = 0;
  for (const [id, box] of a) {
    const o = b.get(id);
    if (o && box.every((v, k) => Math.abs(o[k] - v) <= BOX_TOLERANCE)) same++;
  }
  return same / a.size >= 0.9;
}

// Part names in a labelled drawing: one comment per component carries its name.
export function labelNames(svg) {
  const names = new Set();
  for (const m of svg.matchAll(/<!--\s*([^<>]{2,60}?)\s*-->/g)) names.add(m[1].toLowerCase().replace(/\s+/g, ' '));
  return [...names].slice(0, MAX_LABELS);
}

// Names that are not real parts of the requested thing. Whether a label points at the right part
// cannot be judged from the names, so placement errors pass this check.
export async function wrongLabels({ names, request, signal }) {
  if (!names.length) return [];
  const questions = Object.fromEntries(names.map((n, i) => [`p${i}`, { type: 'noul', instructions: `Is "${n}" the name of a real, visible part of this thing?` }]));
  const answers = await decide(`A labelled drawing for a teaching app, requested as: "${request}".`, questions, { signal, timeoutMs: CHECK_MS });
  return names.filter((_, i) => (Number(answers[`p${i}`]?.noul) || 0) < LABEL_PASS);
}
