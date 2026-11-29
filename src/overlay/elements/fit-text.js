const NS = 'http://www.w3.org/2000/svg';
const MAX_GROWTH = 2.6;
const FLOOR = 0.75;
const ORIGINS = [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];
const SHAPES = 'path, line, polyline, polygon, rect, circle, ellipse';
const HOLDERS = 'path, polygon, rect, circle, ellipse';

const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const within = (a, b) => a.x0 >= b.x0 && a.x1 <= b.x1 && a.y0 >= b.y0 && a.y1 <= b.y1;

function rootBox(m, b) {
  const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
    .map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

// Text in F13's charts is set for a 640-unit page and shrinks with it. Each block of text (a label
// and its wrapped lines) may grow about an edge or its centre, as far as it stays clear of the other
// blocks and shapes, and inside the box it sits in. `limit` is the largest common growth.
// `settle()` is the guardrail: any block still outside its box or the picture is shrunk until it
// fits; what it returns is whatever still does not.
export function prepareText(svg) {
  const texts = [...svg.querySelectorAll('text')].filter((t) => !t.hasAttribute('transform'));
  if (!texts.length) return { smallest: Infinity, limit: 1, apply() {}, settle: () => [] };
  const toRoot = () => svg.getScreenCTM().inverse();
  const matrix = (n) => toRoot().multiply(n.getScreenCTM());
  const unit = (n) => Math.hypot(matrix(n).a, matrix(n).b);

  const blocks = [];
  for (const t of texts) {
    const size = parseFloat(getComputedStyle(t).fontSize) || 10;
    const x = t.getAttribute('x'), y = +t.getAttribute('y');
    const prev = blocks.at(-1);
    if (prev && prev.parent === t.parentElement && prev.x === x && y > prev.lastY && y - prev.lastY < size * 1.8) {
      prev.texts.push(t);
      prev.lastY = y;
    } else {
      blocks.push({ parent: t.parentElement, x, lastY: y, texts: [t], size: size * unit(t), cap: MAX_GROWTH });
    }
  }
  for (const b of blocks) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of b.texts) {
      const r = t.getBBox();
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
    }
    b.local = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    b.m = matrix(b.texts[0]);
    b.wrap = document.createElementNS(NS, 'g');
    b.texts[0].before(b.wrap);
    b.wrap.append(...b.texts);
  }

  const content = svg.getBBox();
  const big = content.width * content.height * 0.2;
  const shapes = [...svg.querySelectorAll(SHAPES)].filter((n) => !n.closest('defs, clipPath, mask, pattern'));
  const boxes = new Map(shapes.map((n) => [n, rootBox(matrix(n), n.getBBox())]));
  const obstacles = shapes.filter((n) => { const r = n.getBBox(); return r.width * r.height <= big; })
    .map((n) => boxes.get(n)).filter((r) => r.x1 - r.x0 > 0.01);

  const grown = (b, g, [ox, oy]) => {
    const l = b.local;
    const cx = l.x + l.width * (ox + 1) / 2, cy = l.y + l.height * (oy + 1) / 2;
    return {
      origin: { x: cx, y: cy },
      box: rootBox(b.m, { x: cx + (l.x - cx) * g, y: cy + (l.y - cy) * g, width: l.width * g, height: l.height * g }),
    };
  };
  const base = blocks.map((b) => grown(b, 1, [0, 0]).box);
  // The smallest shape a block sits inside (a node, a bar, a region), inset a little: its box.
  const holders = base.map((r) => {
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2, h = r.y1 - r.y0;
    let best = null, area = Infinity;
    for (const n of shapes) {
      if (!n.matches(HOLDERS)) continue;
      const c = boxes.get(n);
      if (cx <= c.x0 || cx >= c.x1 || cy <= c.y0 || cy >= c.y1 || c.y1 - c.y0 <= h) continue;
      const a = (c.x1 - c.x0) * (c.y1 - c.y0);
      if (a < area) { area = a; best = c; }
    }
    if (!best) return null;
    const inset = Math.min(3, (best.y1 - best.y0) * 0.12);
    return { x0: best.x0 + inset, y0: best.y0 + inset, x1: best.x1 - inset, y1: best.y1 - inset };
  });
  const clearOf = blocks.map((b, i) => obstacles.filter((o) => !overlap(base[i], o)));

  // Every block at growth g, or null when one of them cannot grow that far.
  function arrange(g) {
    const placed = [];
    for (const [i, b] of blocks.entries()) {
      const fit = ORIGINS.map((o) => grown(b, g, o)).find(({ box }) =>
        clearOf[i].every((o) => !overlap(box, o))
        && (!holders[i] || within(box, holders[i]))
        && placed.every((p, j) => overlap(base[i], base[j]) || !overlap(box, p.box)));
      if (!fit) return null;
      placed.push(fit);
    }
    return placed;
  }

  let limit = 1, plan = null;
  for (let g = MAX_GROWTH; g > 1.001; g -= 0.1) {
    plan = arrange(g);
    if (plan) { limit = g; break; }
  }
  const origins = plan ? plan.map((p) => p.origin) : blocks.map((b) => grown(b, 1, [0, 0]).origin);
  let applied = 1;

  function scaleBlock(b, i, k) {
    const { x, y } = origins[i];
    b.wrap.setAttribute('transform', Math.abs(k - 1) < 0.001 ? '' : `translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${k.toFixed(3)}) translate(${(-x).toFixed(2)} ${(-y).toFixed(2)})`);
  }

  function escapes() {
    const vb = svg.viewBox.baseVal;
    const frame = vb && vb.width ? { x0: vb.x, y0: vb.y, x1: vb.x + vb.width, y1: vb.y + vb.height } : null;
    return blocks.map((b, i) => {
      const r = rootBox(matrix(b.wrap), b.wrap.getBBox());
      const slack = { x0: r.x0 + 0.5, y0: r.y0 + 0.5, x1: r.x1 - 0.5, y1: r.y1 - 0.5 };
      return (holders[i] && !within(slack, holders[i])) || (frame && !within(slack, frame)) ? i : -1;
    }).filter((i) => i >= 0);
  }

  return {
    smallest: Math.min(...blocks.map((b) => b.size)),
    limit,
    apply(g) {
      applied = Math.max(FLOOR, Math.min(limit, g));
      blocks.forEach((b, i) => scaleBlock(b, i, Math.min(applied, b.cap)));
    },
    settle() {
      let bad = escapes();
      for (let round = 0; bad.length && round < 12; round++) {
        for (const i of bad) {
          const b = blocks[i];
          b.cap = Math.max(FLOOR, Math.min(b.cap, applied) * 0.92);
          scaleBlock(b, i, b.cap);
        }
        bad = escapes();
      }
      return bad.map((i) => blocks[i].texts.map((t) => t.textContent).join(' '));
    },
  };
}
