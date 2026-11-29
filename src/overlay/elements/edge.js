import { rng, roughRect, svg, path } from '../../notebook/sketch.js';

// A box resizing shows its plain 1 px line; once its size has held this long, the pencil outline is
// drawn for that size and crossfades in (the CSS fades it, 150 ms).
const SETTLE_MS = 160;
const hosts = new WeakMap();
const sizes = new ResizeObserver((entries) => entries.forEach((e) => hosts.get(e.target)?.()));
// Only on the overlay's own page: elsewhere (the notebook reuses some of these elements) nothing is added.
const ours = () => !!getComputedStyle(document.documentElement).getPropertyValue('--card-w');

// The one confident edge of a paper box: a rough pencil pass and a slightly darker pen-weight pass,
// generated once per settled size (never per frame), seeded by `key` so the same box keeps its hand.
// `r` is the corner radius, or a function of (w, h). Static once drawn.
// `inset` pulls the line inside a host that clips its overflow.
export function edge(host, { r = 10, key = '', wobble = 0.7, inset = 0 } = {}) {
  if (!ours()) return null;
  const layer = svg({ class: 'edge', preserveAspectRatio: 'none', width: '100%', height: '100%', fill: 'none' });
  // Out of the flow even before the stylesheet applies.
  Object.assign(layer.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', overflow: 'visible' });
  host.append(layer);
  let drawn = '', timer = 0;
  const draw = () => {
    const w = host.offsetWidth, h = host.offsetHeight;
    if (!w || !h) return;
    if (drawn !== `${w}x${h}`) {
      drawn = `${w}x${h}`;
      const i = inset;
      layer.setAttribute('viewBox', `${-i} ${-i} ${w} ${h}`);
      // One pencil line; the pen pass follows it within a pixel, so it reads as one confident edge.
      const [pencil] = roughRect(w - 2 * i, h - 2 * i, { r: Math.max(0, (typeof r === 'function' ? r(w, h) : r) - i), key, wobble, passes: 1 });
      const pen = path(pencil, 'edge-pen');
      pen.setAttribute('transform', 'translate(0.6 0.5)');
      layer.replaceChildren(path(pencil, 'edge-pencil'), pen);
    }
    host.classList.add('edged');
  };
  hosts.set(host, () => {
    if (host.classList.contains('edged')) host.classList.remove('edged');
    clearTimeout(timer);
    timer = setTimeout(draw, SETTLE_MS);
  });
  sizes.observe(host);
  return layer;
}

export const pill = (host, key, inset = 0) => edge(host, { r: (w, h) => h / 2, key, wobble: 0.3, inset });

// A small hand-drawn bullet: the same kind of mark for a whole card (a tiny pencil square or a pen
// dot), each one drawn a little differently.
export function bullet(size, cardKey, i) {
  const square = rng(`bullet:${cardKey}`)() < 0.5;
  const mark = svg({ class: 'p-mark', viewBox: `0 0 ${size} ${size}`, width: size, height: size });
  const rand = rng(`mark:${cardKey}:${i}`);
  const j = (n) => (rand() - 0.5) * size * n;
  const f = (n) => n.toFixed(2);
  if (square) {
    // Four quick sides, the last running a little past the first corner.
    const a = size * 0.18, b = size * 0.82;
    const pts = [[a + j(0.08), a + j(0.08)], [b + j(0.08), a + j(0.08)], [b + j(0.08), b + j(0.08)], [a + j(0.08), b + j(0.08)]];
    const over = [pts[0][0] + (pts[1][0] - pts[0][0]) * 0.3, pts[0][1] + j(0.06)];
    mark.append(path(`M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}L${f(pts[0][0])} ${f(pts[0][1])}L${f(over[0])} ${f(over[1])}`, 'p-box'));
  } else {
    // A small dot pressed in with a little turn of the pencil.
    const c = size / 2, k = size * 0.2;
    mark.append(path(`M${f(c - k)} ${f(c + j(0.1))}C${f(c - k)} ${f(c - k * 1.4)} ${f(c + k * 1.3)} ${f(c - k * 1.2)} ${f(c + k)} ${f(c + j(0.1))}S${f(c - k * 0.5)} ${f(c + k * 1.4)} ${f(c - k * 0.3)} ${f(c)}`, 'p-dot'));
  }
  return mark;
}
