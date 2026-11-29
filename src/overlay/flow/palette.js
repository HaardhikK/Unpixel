// One accent on white gives every colour the diagram uses.

const INK = '#1d1f23';
const WHITE = '#ffffff';

export function rgb(color) {
  const c = String(color || '').trim().toLowerCase();
  let m = c.match(/^#([0-9a-f]{3})$/);
  if (m) return [...m[1]].map((h) => parseInt(h + h, 16));
  m = c.match(/^#([0-9a-f]{6})/);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = c.match(/^rgba?\(([^)]+)\)/);
  if (m) return m[1].split(/[ ,/]+/).slice(0, 3).map(Number);
  if (c === 'white') return [255, 255, 255];
  if (c === 'black') return [0, 0, 0];
  return null;
}

const hex = (v) => '#' + v.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');

export function mix(a, b, t) {
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return a;
  return hex(x.map((v, i) => v + (y[i] - v) * t));
}

export function hsl(color) {
  const v = rgb(color);
  if (!v) return null;
  const [r, g, b] = v.map((x) => x / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

export function palette(accent) {
  const a = rgb(accent) ? accent : '#3d7bf2';
  return {
    accent: a,
    ink: INK,
    quiet: mix(INK, WHITE, 0.42),
    line: mix(INK, a, 0.3),
    outline: mix(INK, a, 0.42),
    axis: mix(INK, WHITE, 0.2),
    grid: mix(INK, WHITE, 0.74),
    fills: [0.055, 0.12, 0.2, 0.28].map((t) => mix(WHITE, a, t)),
    key: a,
    keyEdge: mix(a, INK, 0.28),
    beat: mix(WHITE, a, 0.34),
    band: mix(INK, WHITE, 0.52),
    stage: mix(mix(WHITE, a, 0.035), INK, 0.055),
  };
}
