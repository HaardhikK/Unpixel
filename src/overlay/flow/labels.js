import { make } from './build.js';
import { boxCenter, boxSize, unionBox } from './geom.js';

// Labels for a redrawn figure, each set as large as its box allows (up to a common ceiling, so the
// boxes still read as one family); small round items get a glyph inside and, when they need words,
// a quiet caption beside them. Returns the smallest box label size, in picture units.

const SMALL = new Set(['a', 'an', 'and', 'of', 'over', 'the', 'to', 'in', 'on', 'for', 'with', 'by']);
const LINE = 1.1;
// Box labels may grow to this many times the base size (2% of the figure) when their box has room.
const CEILING = 1.85;

const titleCase = (s) => s.split(/\s+/).map((w, i) => (i && SMALL.has(w) ? w
  : w.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-'))).join(' ');

// Every way of breaking the words into one to three lines.
function splits(words) {
  const out = [[words.join(' ')]];
  for (let i = 1; i < words.length; i++) {
    out.push([words.slice(0, i).join(' '), words.slice(i).join(' ')]);
    for (let j = i + 1; j < words.length; j++) out.push([words.slice(0, i), words.slice(i, j), words.slice(j)].map((w) => w.join(' ')));
  }
  return out;
}

// Label widths at size 1, by family and words: measuring is the slow part, and the same figure
// (or the next one) asks for the same words again.
const widths = new Map();

export function* labelFigure(svg, model, u) {
  const layer = make('g', 'flow-labels flow-added');
  svg.append(layer);
  const probe = make('text', 'flow-label', { 'font-size': 100 });
  layer.append(probe);
  const family = getComputedStyle(probe).fontFamily + getComputedStyle(probe).fontWeight;
  const width = (s) => {
    const key = family + '|' + s;
    if (!widths.has(key)) { probe.textContent = s; widths.set(key, probe.getComputedTextLength() / 100); }
    return widths.get(key);
  };
  const content = unionBox(model.nodes.map((n) => n.box));
  const middle = boxCenter(unionBox([content, ...model.groups.filter((g) => g.box).map((g) => g.box)]));
  const cap = 0.02 * Math.max(boxSize(content).w, boxSize(content).h);

  // A single line may stand taller in its box than a stack: its ink is only about 0.7 of its size.
  const fit = (lines, inner) => Math.min(inner.w / Math.max(...lines.map(width)), (lines.length > 1 ? inner.h : inner.h * 1.12) / ((lines.length - 1) * LINE + 1));
  const innerOf = (n) => { const s = boxSize(n.box); return { w: s.w * 0.92, h: s.h * 0.93 }; };
  const boxed = model.nodes.filter((n) => !n.round);
  // Each box takes its largest size, on the fewest lines that come within 5% of it.
  const setting = new Map();
  for (const n of boxed) {
    const options = splits(titleCase(n.name).split(' ')).map((lines) => ({ lines, fs: 0.96 * fit(lines, innerOf(n)) }));
    const target = Math.min(CEILING * cap, Math.max(...options.map((o) => o.fs)));
    const pick = options.filter((o) => o.fs >= 0.95 * target).sort((a, b) => a.lines.length - b.lines.length || b.fs - a.fs)[0];
    setting.set(n, { lines: pick.lines, fs: Math.min(target, pick.fs) });
    yield;
  }
  const sorted = [...setting.values()].map((v) => v.fs).sort((a, b) => a - b);
  // Captions and edge names follow the middle box label.
  const size = sorted.length ? sorted[Math.floor(sorted.length / 2)] : cap;

  function block(lines, x, y, fs, cls, anchor = 'middle') {
    return lines.map((line, i) => {
      const t = make('text', cls, { x, y: y + (i - (lines.length - 1) / 2) * fs * LINE + fs * 0.35, 'font-size': fs, 'text-anchor': anchor });
      t.textContent = line;
      layer.append(t);
      return t;
    });
  }
  const outward = (box) => (boxCenter(box).x < middle.x ? -1 : 1);
  const besides = (box, words, fs) => {
    const side = outward(box), c = boxCenter(box);
    return block(words, side < 0 ? box.x0 - fs * 0.8 : box.x1 + fs * 0.8, c.y, fs, 'flow-el flow-text flow-caption', side < 0 ? 'end' : 'start');
  };

  for (const n of model.nodes) {
    const c = boxCenter(n.box), words = titleCase(n.name).split(' ');
    n.glyphs = [];
    if (n.round) {
      const r = Math.min(boxSize(n.box).w, boxSize(n.box).h) / 2;
      const glyph = /add|sum|plus/.test(n.name) ? plus(c, r * 0.46) : /posit|encod|wave|sin/.test(n.name) ? wave(c, r * 0.56) : '';
      if (glyph) {
        const g = make('path', 'flow-el flow-glyph', { d: glyph, 'stroke-width': Math.max(1.2 * u, r * 0.09) });
        layer.append(g);
        n.glyphs.push(g);
      }
      n.texts = /add|sum|plus/.test(n.name) ? [] : besides(n.box, words.length > 1 ? words : [words[0]], size);
      continue;
    }
    const { lines, fs } = setting.get(n);
    n.texts = block(lines, c.x, c.y, fs, 'flow-el flow-text flow-label');
  }
  for (const g of model.groups) if (g.caption) g.texts = besides(g.box, [titleCase(g.caption)], size);
  for (const e of model.edges) {
    if (!e.label || (e.from && e.to)) continue;
    const end = e.to ? e.track.start : e.track.end, other = e.to ? e.track.at(Math.min(e.track.length, 12 * u)) : e.track.at(e.track.length - 12 * u);
    const d = Math.hypot(end.x - other.x, end.y - other.y) || 1, k = size * 0.9;
    const dx = (end.x - other.x) / d, dy = (end.y - other.y) / d;
    const words = titleCase(e.label).split(' ');
    const lines = words.length > 1 && width(words.join(' ')) * size > 9 * size ? [words.slice(0, -1).join(' '), words.at(-1)] : [words.join(' ')];
    const h = (lines.length - 1) * LINE * size;
    e.texts = block(lines, end.x + dx * k * 1.4, end.y + dy * (k * 1.4 + h / 2 + size * 0.4), size, 'flow-el flow-text flow-caption');
  }
  probe.remove();
  for (const n of model.nodes) n.items = [{ el: n.body, role: 'outline' }, ...n.glyphs.map((el) => ({ el, role: 'line' })), ...n.texts.map((el) => ({ el, role: 'text' }))];
  for (const g of model.groups) if (g.texts) g.items.push(...g.texts.map((el) => ({ el, role: 'text' })));
  for (const e of model.edges) if (e.texts) e.items.push(...e.texts.map((el) => ({ el, role: 'text', late: true })));
  return sorted[0] ?? null;
}

const plus = (c, r) => `M${c.x - r} ${c.y}L${c.x + r} ${c.y}M${c.x} ${c.y - r}L${c.x} ${c.y + r}`;
const wave = (c, r) => {
  const h = r * 0.5;
  return `M${c.x - r} ${c.y}C${c.x - r * 0.62} ${c.y - h * 1.6} ${c.x - r * 0.38} ${c.y - h * 1.6} ${c.x} ${c.y}`
    + `C${c.x + r * 0.38} ${c.y + h * 1.6} ${c.x + r * 0.62} ${c.y + h * 1.6} ${c.x + r} ${c.y}`;
};
