const SHAPES = 'path, line, polyline, polygon, rect, circle, ellipse';
const LEAVES = SHAPES + ', text';

const words = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (s) => words(s).split(' ').filter(Boolean);
const topMost = (list, selector) => list.filter((n) => !n.parentElement.closest(selector));
export const leavesOf = (nodes) => nodes.flatMap((n) => (n.matches(LEAVES) ? [n] : [...n.querySelectorAll(LEAVES)]));

function newStep(name) {
  return { name: words(name), search: words(name), nodes: [], labels: [], shown: false };
}

const boxArea = (nodes) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) {
    const b = n.getBBox();
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
  }
  return x1 > x0 ? (x1 - x0) * (y1 - y0) : 0;
};

// Drawings: <g data-component-id> grouped by part name. Unnamed components form the base, then
// named parts follow largest first (silhouette, then detail), so nothing small floats in mid-air.
// Each label joins the step of the part it names.
function drawingSteps(svg, labels) {
  const comps = topMost([...svg.querySelectorAll('g[data-component-id]')], 'g[data-component-id]');
  const byName = new Map();
  const base = newStep('base');
  for (const g of comps) {
    const name = g.dataset.name;
    if (!name) { base.nodes.push(g); continue; }
    if (!byName.has(name)) byName.set(name, newStep(name));
    byName.get(name).nodes.push(g);
  }
  const named = [...byName.values()];
  const areas = new Map(named.map((s) => [s, boxArea(s.nodes)]));
  named.sort((a, b) => areas.get(b) - areas.get(a));
  const steps = base.nodes.length ? [base, ...named] : named;
  attachLabels(steps, labels);
  return steps;
}

// Maps: each shape follows a comment naming it (copied to data-name). Land and borders come first,
// then one step per place, joining its area, anchor and label through the map-anchor names.
function mapSteps(svg) {
  const tagged = topMost([...svg.querySelectorAll('[data-name]')], '[data-name]');
  const english = new Map();
  for (const n of tagged) {
    const parts = n.dataset.name.split('|').map((s) => s.trim());
    if (parts[0] === 'map-anchor' && parts[3]) english.set(parts[4] || parts[3], parts[3]);
  }
  const land = newStep('land'), borders = newStep('borders');
  const places = new Map();
  const place = (name) => {
    if (!places.has(name)) places.set(name, newStep(name));
    return places.get(name);
  };
  for (const n of tagged) {
    const name = n.dataset.name;
    const parts = name.split('|').map((s) => s.trim());
    let step;
    if (parts[0] === 'map-anchor') step = place(parts[3] || parts[4] || 'place');
    else if (/ label$/.test(name)) step = place(english.get(name.slice(0, -6)) || name.slice(0, -6));
    else if (/border|coast/i.test(name)) step = borders;
    else if (/paper|outline|sea|shore|land|water|lake|river/i.test(name)) step = land;
    else step = place(english.get(name) || name);
    step.nodes.push(n);
    step.search += ' ' + words(name);
  }
  const loose = leavesOf([...svg.children]).filter((n) => !n.closest('[data-name], defs, clipPath, mask, marker, pattern'));
  land.nodes.unshift(...loose);
  return [land, borders, ...places.values()].filter((s) => s.nodes.length);
}

// Each label joins the step of the part it names (by name, else by where its leader points).
export function attachLabels(steps, labels) {
  for (const label of labels) {
    const text = words(label.text);
    const step = steps.find((x) => x.name === text)
      || steps.find((x) => x.name && (x.name.includes(text) || text.includes(x.name)))
      || stepAt(steps, label.tip)
      || steps.at(-1);
    step.labels.push(label);
    step.search += ' ' + text;
  }
}

// The smallest step whose box holds the point (in the root's user space).
function stepAt(steps, p) {
  let best = null, area = Infinity;
  for (const s of steps) {
    for (const n of s.nodes) {
      const b = n.getBBox();
      if (p.x < b.x || p.x > b.x + b.width || p.y < b.y || p.y > b.y + b.height) continue;
      if (b.width * b.height < area) { area = b.width * b.height; best = s; }
    }
  }
  return best;
}

// Diagrams, charts and maps: everything sharing a data-part is one step. Captions come last, and a part whose name contains other parts' names (an arrow
// "a.b", a region "x-only") follows them.
function partSteps(svg) {
  const parts = topMost([...svg.querySelectorAll('[data-part]')], '[data-part]');
  const byName = new Map();
  const captions = [];
  for (const n of parts) {
    const key = n.dataset.part;
    let step = byName.get(key);
    if (!step) {
      step = newStep(key.replace(/[-_.]+/g, ' '));
      step.key = key;
      byName.set(key, step);
    }
    step.nodes.push(n);
    step.search += ' ' + words(n.dataset.name) + ' ' + words(n.textContent);
    if (n.dataset.role === 'caption') step.caption = true;
  }
  const loose = leavesOf([...svg.children]).filter((n) => !n.closest('[data-part], defs, clipPath, mask, marker, pattern'));
  const base = loose.length ? [Object.assign(newStep('base'), { nodes: loose })] : [];
  const main = [...byName.values()].filter((s) => !s.caption);
  for (const s of byName.values()) if (s.caption) captions.push(s);
  return [...base, ...orderByContainment(main), ...captions];
}

function orderByContainment(steps) {
  const toks = steps.map((s) => s.key.split(/[-_.]+/).filter(Boolean));
  const contains = (big, small) => {
    if (small.length >= big.length) return false;
    for (let i = 0; i + small.length <= big.length; i++) {
      if (small.every((t, j) => big[i + j] === t)) return true;
    }
    return false;
  };
  const deps = steps.map((_, i) => steps.map((__, j) => j).filter((j) => j !== i && contains(toks[i], toks[j])));
  const out = [], done = new Set();
  while (out.length < steps.length) {
    let next = steps.findIndex((_, i) => !done.has(i) && deps[i].every((j) => done.has(j)));
    if (next < 0) next = steps.findIndex((_, i) => !done.has(i));
    done.add(next);
    out.push(steps[next]);
  }
  return out;
}

// Anything else: the top-level shapes in paint order, in up to eight steps.
function plainSteps(svg) {
  let nodes = [...svg.children].filter((n) => n.matches('g, ' + LEAVES));
  while (nodes.length === 1 && nodes[0].localName === 'g') nodes = [...nodes[0].children];
  const count = Math.min(8, nodes.length);
  const steps = [];
  nodes.forEach((n, i) => {
    const k = Math.floor(i * count / nodes.length);
    if (!steps[k]) steps[k] = newStep('part ' + (k + 1));
    steps[k].nodes.push(n);
    steps[k].search += ' ' + words(n.textContent);
  });
  return steps;
}

export function buildSteps(svg, labels = []) {
  if (svg.querySelector('g[data-component-id]')) return { kind: 'drawing', steps: drawingSteps(svg, labels) };
  if (svg.querySelector('[data-part]')) return { kind: 'parts', steps: partSteps(svg) };
  if (svg.querySelector('[data-name]')) return { kind: 'map', steps: mapSteps(svg) };
  return { kind: 'plain', steps: plainSteps(svg) };
}

export function score(step, match) {
  const q = words(match);
  if (!q) return 0;
  if (step.name === q) return 100;
  if (step.name && (step.name.includes(q) || q.includes(step.name))) return 60;
  const want = tokens(q), have = new Set(tokens(step.search));
  const hits = want.filter((t) => have.has(t) || (t.length > 3 && [...have].some((h) => h.startsWith(t.slice(0, -1))))).length;
  return want.length ? (hits / want.length) * 50 : 0;
}

