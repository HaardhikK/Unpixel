import { EASE_DRAW, EASE_OUT, reducedMotion, whenDone } from './motion.js';
import { attachLabels, buildSteps, leavesOf, score } from './steps.js';

const GLOW = '#3d7bf2';
const BUILD_MS = 1100;
const LEADER_MS = 250;
const TEXT_MS = 180;
// Parts that come due together (a picture that arrived late) are named this far apart.
const STAGGER_MS = 220;
// Building part by part: the ghost's strength, how long it and each part take to come in, the
// feather and growth of a part's edge in screen pixels, and how long the rest takes at the end.
const MIN_PARTS = 4;
const GHOST = 0.12;
const GHOST_MS = 500;
const INK_MS = 650;
const FEATHER_PX = 1.3;
const GROW_PX = 3;
const REST_MS = 1100;
// After a part is drawn and named, the face waits this long beside it before it moves out of the way.
const REST_AFTER_MS = 1800;
let inks = 0;
const svgNode = (tag, attrs = {}) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

// The PNG's opaque area, in its own pixels, found on a small copy.
export async function opaqueBox(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const k = Math.min(1, 320 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const a = g.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (a[(y * w + x) * 4 + 3] < 24) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  return { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k, W: img.naturalWidth, H: img.naturalHeight };
}

// Place F13's shaded picture inside the drawing's own coordinates, so each vector part sits exactly
// on its painted counterpart: over `area` (the SVG area the PNG shows, "x y w h") when it is known,
// else by laying the PNG's opaque area over the components' extent.
export async function placeShading(svg, src, parts, area = '') {
  const given = String(area).trim().split(/[\s,]+/).map(Number);
  let rect;
  if (given.length === 4 && given.every(Number.isFinite) && given[2] > 0 && given[3] > 0) {
    rect = { x: given[0], y: given[1], w: given[2], h: given[3] };
    // Decoded before it is placed, so the picture never comes in half painted.
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => {});
  } else {
    const box = await opaqueBox(src).catch(() => null);
    if (!box) return null;
    const k = (parts.width / box.w + parts.height / box.h) / 2;
    rect = { x: parts.x - box.x * k, y: parts.y - box.y * k, w: box.W * k, h: box.H * k };
  }
  const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
  image.setAttribute('href', src);
  image.setAttribute('x', rect.x.toFixed(2));
  image.setAttribute('y', rect.y.toFixed(2));
  image.setAttribute('width', rect.w.toFixed(2));
  image.setAttribute('height', rect.h.toFixed(2));
  image.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.prepend(image);
  return image;
}

// A shaded drawing builds part by part: its whole picture first stands as a faint ghost, then each
// named part inks in at full strength where the voice names it (the part's own vector shape, feathered,
// masks the same picture: one aligned image, never cut apart), and at the end the rest inks in. With
// fewer than MIN_PARTS named parts it arrives whole instead (the shaded PNG with a soft wipe, or the
// vector built back to front in one quick pass). Every reveal that names a part also draws its label.
// `onComplete` runs once the picture is whole and final.
export function createDrawingReveal(svg, { pen = null, labels = [], quiet = [], image = null, complete = false, onComplete = null } = {}) {
  const { steps } = buildSteps(svg, labels);
  for (const s of steps) s.quiet = quiet.includes(s.name);
  const parts = leavesOf(steps.flatMap((s) => s.nodes));
  const marks = steps.flatMap((s) => s.labels.flatMap((l) => [...l.leaders, ...l.dots, ...l.texts]));
  // With the shaded picture shown, the vector parts are only invisible shapes for glows and hover.
  parts.forEach((n) => { n.style.opacity = image || !complete ? '0' : ''; });
  if (!complete) marks.forEach((n) => { n.style.opacity = '0'; });
  if (image && !complete) image.style.opacity = '0';
  const ink = image && !complete && steps.filter((s) => s.name !== 'base').length >= MIN_PARTS ? createInk(svg, image, steps) : null;

  const running = new Set();
  const timers = new Set();
  let appearing = Promise.resolve();
  let slot = 0;
  let shown = complete;
  let stopped = false;
  let whole = complete;
  const done = () => {
    if (whole) return;
    whole = true;
    onComplete?.();
  };

  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); };
  const wait = (ms) => new Promise((resolve) => later(resolve, ms));
  const track = (a) => { running.add(a); a.finished.catch(() => {}).then(() => running.delete(a)); return a; };
  const unitsPerPx = (n) => { const m = n.getScreenCTM(); return m && m.a ? 1 / Math.hypot(m.a, m.b) : 1; };
  const quick = () => reducedMotion();

  function appear() {
    shown = true;
    if (ink) {
      image.style.opacity = String(GHOST);
      track(image.animate([{ opacity: 0 }, { opacity: GHOST }], { duration: quick() ? 160 : GHOST_MS, easing: 'ease-out', fill: 'backwards' }));
      return wait(quick() ? 160 : GHOST_MS);
    }
    if (image) {
      image.style.opacity = '';
      const lift = 6 * unitsPerPx(svg);
      track(image.animate([
        { clipPath: 'inset(100% 0 0 0)', transform: `translate(0px, ${lift}px)`, opacity: 0.4 },
        { clipPath: 'inset(0 0 0 0)', transform: 'none', opacity: 1 },
      ], { duration: quick() ? 200 : 820, easing: EASE_OUT, fill: 'backwards' }));
      return wait(quick() ? 200 : 820);
    }
    // Back to front, each component fading in a moment after the one behind it.
    const span = quick() ? 0 : BUILD_MS - 320;
    parts.forEach((n, i) => {
      n.style.opacity = '';
      track(n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: quick() ? 200 : 320, delay: (i / Math.max(1, parts.length - 1)) * span, easing: EASE_OUT, fill: 'backwards' }));
    });
    return wait((quick() ? 0 : span) + 320);
  }

  function centreOf(nodes) {
    const boxes = nodes.map((n) => n.getBoundingClientRect()).filter((r) => r.width || r.height);
    if (!boxes.length) return null;
    const x0 = Math.min(...boxes.map((r) => r.left)), x1 = Math.max(...boxes.map((r) => r.right));
    const y0 = Math.min(...boxes.map((r) => r.top)), y1 = Math.max(...boxes.map((r) => r.bottom));
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  }

  // A soft glow over the part, drawn from its own vector shape.
  function glow(step) {
    for (const n of leavesOf(step.nodes)) {
      const g = n.cloneNode(false);
      g.setAttribute('fill', GLOW);
      g.setAttribute('stroke', 'none');
      g.style.opacity = '0';
      g.style.pointerEvents = 'none';
      svg.append(g);
      whenDone(track(g.animate([{ opacity: 0 }, { opacity: 0.32, offset: 0.35 }, { opacity: 0 }], { duration: 1100, easing: 'ease-in-out' })), () => g.remove());
    }
  }

  // The face as pen during a build never sits on the drawing: just outside the picture's box on the
  // side nearest the part (eyes on the part), then beside the label's words on the side away from the
  // picture; once the part is done and nothing else has moved it, it glides to the card's top-right
  // corner, clear of the content.
  const FACE = 24, CLEAR_PX = 8;
  function besidePicture(c) {
    const b = svg.getBoundingClientRect();
    const sides = [
      [c.x - b.left, { x: b.left - CLEAR_PX - FACE / 2, y: c.y }], [b.right - c.x, { x: b.right + CLEAR_PX + FACE / 2, y: c.y }],
      [c.y - b.top, { x: c.x, y: b.top - CLEAR_PX - FACE / 2 }], [b.bottom - c.y, { x: c.x, y: b.bottom + CLEAR_PX + FACE / 2 }],
    ].filter(([, p]) => p.x > FACE && p.x < innerWidth - FACE && p.y > FACE && p.y < innerHeight - FACE);
    return (sides.sort((a, b2) => a[0] - b2[0])[0] || [0, { x: b.right + CLEAR_PX + FACE / 2, y: c.y }])[1];
  }
  function cornerOfCard() {
    const card = svg.closest('.card');
    if (!card || card.classList.contains('bare')) return null;
    const r = card.getBoundingClientRect();
    return { x: r.right - FACE / 2 - 6, y: r.top + FACE / 2 + 2 };
  }
  let perch = null;
  function label(step, glowing = true) {
    const c = pen && centreOf(leavesOf(step.nodes));
    if (c) perch = pen.restAt(besidePicture(c), c);
    if (ink) ink.part(step);
    else if (glowing) glow(step);
    let end = 300;
    step.labels.forEach((l, i) => {
      const start = 300 + i * 200;
      l.dots.forEach((d) => {
        d.style.opacity = '';
        track(d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: start, fill: 'backwards' }));
      });
      // The leader draws out from the part, then the words fade in at its end.
      l.leaders.forEach((p) => {
        const len = p.getTotalLength();
        p.style.opacity = '';
        p.style.strokeDasharray = `${len} ${len}`;
        track(p.animate([{ strokeDashoffset: -len, opacity: 0 }, { opacity: 1, offset: 0.2 }, { strokeDashoffset: 0, opacity: 1 }], { duration: quick() ? 1 : LEADER_MS, delay: start + 60, easing: EASE_DRAW, fill: 'backwards' }))
          .finished.then(() => { p.style.strokeDasharray = ''; }, () => {});
      });
      const at = start + 60 + LEADER_MS;
      l.texts.forEach((t, j) => {
        t.style.opacity = '';
        track(t.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TEXT_MS, delay: at + j * 60, easing: 'ease-out', fill: 'backwards' }));
      });
      end = Math.max(end, at + TEXT_MS + l.texts.length * 60);
      if (c && l.texts.length) {
        later(() => {
          if (!pen.isAt(perch)) return;
          const boxes = l.texts.map((t) => t.getBoundingClientRect()).filter((r) => r.width);
          if (!boxes.length) return;
          const left = Math.min(...boxes.map((r) => r.left)), right = Math.max(...boxes.map((r) => r.right));
          const top = Math.min(...boxes.map((r) => r.top)), bottom = Math.max(...boxes.map((r) => r.bottom));
          const pic = svg.getBoundingClientRect();
          // On the outer side of the words: away from the picture's middle.
          const outer = (left + right) / 2 < pic.left + pic.width / 2 ? left - CLEAR_PX - FACE / 2 : right + CLEAR_PX + FACE / 2;
          perch = pen.restAt({ x: Math.max(FACE / 2, Math.min(innerWidth - FACE / 2, outer)), y: (top + bottom) / 2 }, c);
        }, at);
      }
    });
    if (c) {
      later(() => {
        const corner = pen.isAt(perch) && cornerOfCard();
        if (corner) perch = pen.restAt(corner, c);
      }, end + REST_AFTER_MS);
    }
    return wait(end);
  }

  function pick(match) {
    const open = steps.filter((s) => !s.shown && !s.quiet && s.name !== 'base');
    let best = null, top = 0;
    for (const s of open) {
      const v = score(s, match);
      if (v > top) { top = v; best = s; }
    }
    if (top < 25) return null;
    best.shown = true;
    return best;
  }

  // Each part is named when its sentence comes, never held behind the parts before it: only the
  // picture itself must be in first, and parts due together are named a moment apart.
  const whenFree = () => appearing.then(() => {
    const at = Math.max(performance.now(), slot);
    slot = at + STAGGER_MS;
    return wait(at - performance.now());
  });
  const show = () => { if (!shown) appearing = appear(); };

  return {
    // The first call shows the whole picture; later ones label the part the words name.
    reveal(match) {
      if (stopped) return;
      show();
      const step = match ? pick(match) : null;
      if (step) whenFree().then(() => (stopped ? null : label(step)));
    },
    // Labels that arrive after the picture: parts already named get theirs written in now.
    addLabels(more) {
      more.flatMap((l) => [...l.leaders, ...l.dots, ...l.texts]).forEach((n) => { n.style.opacity = '0'; });
      const before = new Map(steps.map((s) => [s, s.labels.length]));
      attachLabels(steps, more);
      for (const s of steps) {
        if (!s.shown || s.quiet) continue;
        const fresh = s.labels.slice(before.get(s));
        if (fresh.length) whenFree().then(() => (stopped ? null : label({ ...s, labels: fresh }, false)));
      }
    },
    // Only what the script named is labelled; the end makes sure the whole picture is there: the
    // parts still due ink in first, then the rest.
    revealAll() {
      if (stopped || whole) return;
      show();
      appearing
        .then(() => wait(Math.max(0, slot - performance.now())))
        .then(() => (stopped ? null : ink ? ink.rest(quick() ? 200 : REST_MS) : null))
        .then(() => { if (!stopped) done(); });
    },
    // Never leaves a drawing half there: whatever was still to come of the picture is put in place.
    stop() {
      stopped = true;
      if (!shown) {
        shown = true;
        if (image) image.style.opacity = '';
        else parts.forEach((p) => { p.style.opacity = ''; });
      }
      ink?.finish();
      timers.forEach(clearTimeout);
      timers.clear();
      for (const a of [...running]) a.finish();
      done();
    },
  };
}

// The ink for a picture that builds part by part: a second copy of the same picture over the ghost,
// shown only through a mask of the inked parts' shapes, slightly grown and feathered as one, so
// neighbours meet without a seam. Unnamed components ink with their nearest named neighbour.
function createInk(svg, image, steps) {
  const n = ++inks;
  const vb = svg.viewBox.baseVal;
  // The mask and its blur cover the drawing's own frame and a little more (the parts, grown and
  // feathered, never reach further): every frame of an ink-in re-renders this area, so it stays small.
  const mx = vb.width * 0.08, my = vb.height * 0.08;
  const region = { x: vb.x - mx, y: vb.y - my, width: vb.width + 2 * mx, height: vb.height + 2 * my };
  const defs = svgNode('defs');
  const soft = svgNode('filter', { id: `ink-soft-${n}`, filterUnits: 'userSpaceOnUse', ...region });
  const blur = svgNode('feGaussianBlur', { stdDeviation: '1' });
  soft.append(blur);
  const mask = svgNode('mask', { id: `ink-${n}`, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse', ...region });
  const shapes = svgNode('g', { filter: `url(#ink-soft-${n})` });
  mask.append(shapes);
  defs.append(soft, mask);
  svg.append(defs);
  const top = image.cloneNode(false);
  top.style.opacity = '';
  top.setAttribute('mask', `url(#ink-${n})`);
  top.style.pointerEvents = 'none';
  image.after(top);

  const named = steps.filter((s) => s.name !== 'base');
  const boxOf = (nodes) => {
    const bs = nodes.map((x) => x.getBBox()).filter((b) => b.width || b.height);
    if (!bs.length) return null;
    const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y));
    return { x0, y0, x1: Math.max(...bs.map((b) => b.x + b.width)), y1: Math.max(...bs.map((b) => b.y + b.height)) };
  };
  const boxes = new Map(named.map((s) => [s, boxOf(s.nodes)]));
  const extra = new Map(named.map((s) => [s, []]));
  for (const g of steps.find((s) => s.name === 'base')?.nodes || []) {
    const b = boxOf([g]);
    if (!b) continue;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    let best = null, bestD = Infinity;
    for (const [s, r] of boxes) {
      if (!r) continue;
      const d = Math.hypot(Math.max(r.x0 - cx, 0, cx - r.x1), Math.max(r.y0 - cy, 0, cy - r.y1));
      if (d < bestD) { bestD = d; best = s; }
    }
    if (best) extra.get(best).push(g);
  }

  let scaled = false;
  const perPx = () => { const m = svg.getScreenCTM(); return m && m.a ? 1 / Math.hypot(m.a, m.b) : 1; };
  const inked = new Set();

  return {
    part(step) {
      if (inked.has(step) || !top.isConnected) return;
      inked.add(step);
      const k = perPx();
      if (!scaled) { blur.setAttribute('stdDeviation', (FEATHER_PX * k).toFixed(2)); scaled = true; }
      const root = svg.getScreenCTM()?.inverse();
      const g = svgNode('g');
      for (const leaf of leavesOf([...step.nodes, ...(extra.get(step) || [])])) {
        if (leaf.localName === 'text') continue;
        const c = leaf.cloneNode(false);
        c.removeAttribute('style');
        c.removeAttribute('class');
        c.removeAttribute('opacity');
        c.removeAttribute('fill-opacity');
        c.removeAttribute('stroke-opacity');
        const m = root && leaf.getScreenCTM() ? root.multiply(leaf.getScreenCTM()) : null;
        if (m) c.setAttribute('transform', `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`);
        Object.entries({ fill: '#fff', stroke: '#fff', 'stroke-width': (GROW_PX * k).toFixed(2), 'stroke-linejoin': 'round' }).forEach(([a, v]) => c.setAttribute(a, v));
        c.setAttribute('vector-effect', 'none');
        g.append(c);
      }
      shapes.append(g);
      g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reducedMotion() ? 160 : INK_MS, easing: 'ease-out' });
    },
    // Everything not inked yet comes in together, softly; then the plain picture takes over.
    rest(ms) {
      if (!top.isConnected) return Promise.resolve();
      const all = svgNode('rect', { ...region, fill: '#fff' });
      mask.append(all);
      return whenDone(all.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'ease-in-out', fill: 'forwards' }), () => this.finish());
    },
    finish() {
      if (!top.isConnected) return;
      image.style.opacity = '';
      top.remove();
      defs.remove();
    },
  };
}
