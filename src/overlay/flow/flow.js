import { createBuilder, GHOST, make } from './build.js';
import { createCamera } from './camera.js';
import { parseChart } from './chart.js';
import { createChartText } from './chart-text.js';
import { createClock, EASE_SOFT } from './clock.js';
import { parseFigure } from './figure.js';
import { boxCenter, inBox, rootBox, unionBox } from './geom.js';
import { labelFigure } from './labels.js';
import { memoFor } from './memo.js';
import { markBackEdges, pullOrder, stepsOf } from './order.js';
import { palette } from './palette.js';
import { prime, wholeStep } from './prime.js';
import { createSignal } from './signal.js';
import { runSliced } from './slices.js';
import { createView } from './view.js';
import { createEdgeGuard } from './edge.js';

const TONES = {
  accent: 'accent', ink: 'ink', quiet: 'quiet', line: 'line', outline: 'outline', axis: 'axis', grid: 'grid',
  key: 'key', keyEdge: 'key-edge', band: 'band', stage: 'stage',
};
// Chart text is aimed at this size on screen.
const CHART_TEXT_PX = 13;
// A provisional step that stood for "the last one" when it was asked for before the analysis ended.
const LAST = Symbol('last');

// Turns a static diagram SVG (already sanitised and in the DOM) into a living one: items ink in
// step by step, signal flows along the arrows, and a camera frames what is being talked about.
// The picture waits as a ghost at once; its analysis runs in slices, and `ready` settles when it is
// done. Calls made before then wait for it and run in the order they were made.
// `minTextPx`: below this block text size on screen the camera follows the build closely enough to
// read it (0: never). `keepAspect`: the final framing keeps the proportions of the first one, for
// callers that size their box from the viewBox before `ready`.
export function createFlow(svg, { accent, minTextPx = 12.5, keepAspect = true } = {}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Theme from the page: --flow-accent, --flow-ink and --flow-paper set on any ancestor.
  const theme = getComputedStyle(svg.parentElement || svg), themed = (k) => theme.getPropertyValue(k).trim();
  const clock = createClock();
  const tones = palette(accent || themed('--flow-accent'), { ink: themed('--flow-ink'), paper: themed('--flow-paper') });
  const originals = new Map();
  const setAttr = (el, k, v) => {
    if (!originals.has(el)) originals.set(el, new Map());
    const o = originals.get(el);
    if (!o.has(k)) o.set(k, el.getAttribute(k));
    el.setAttribute(k, v);
  };
  setAttr(svg, 'viewBox', svg.getAttribute('viewBox') || `0 0 ${svg.clientWidth || 1} ${svg.clientHeight || 1}`);
  svg.classList.add('flow-svg', 'flow-settling');
  for (const [k, v] of Object.entries(TONES)) svg.style.setProperty(`--flow-${v}`, tones[k]);
  tones.fills.forEach((f, i) => svg.style.setProperty(`--flow-fill-${i}`, f));
  const vb = svg.viewBox.baseVal, u = Math.max(vb.width, vb.height) / 640 || 1;
  svg.style.setProperty('--flow-w', (1.4 * u).toFixed(2));
  const defs = make('defs', 'flow-added');
  svg.prepend(defs);

  const figure = !!svg.querySelector('[data-component-id]');
  const first = prime(svg, figure);
  const steps = first.steps;
  frameContent();
  const firstAspect = keepAspect && vb.width && vb.height ? vb.width / vb.height : 0;

  let list = [], model = null, builder = null, camera = null, view = null, signal = null, text = null, guard = null;
  let built = 0, buildRun = 0, alive = true, isReady = false, settleTimer = 0, resize = null;
  const queue = [];
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });

  // Frame the picture on its content, in `aspect` (width / height) when given.
  function frameContent(aspect = 0) {
    let b;
    try { b = svg.getBBox(); } catch { return; }
    if (!b.width && !b.height) return;
    const pad = Math.max(b.width, b.height) * 0.025;
    let w = b.width + pad * 2, h = b.height + pad * 2;
    if (aspect) { if (w / h > aspect) h = w / aspect; else w = h * aspect; }
    const x = b.x + b.width / 2 - w / 2, y = b.y + b.height / 2 - h / 2;
    setAttr(svg, 'viewBox', [x, y, w, h].map((v) => v.toFixed(2)).join(' '));
  }

  function* analyse() {
    const m = figure ? yield* parseFigure(svg, { u, setAttr, memo: memoFor(first.key) }) : yield* parseChart(svg, { u, setAttr });
    let size = null;
    if (figure) {
      size = yield* labelFigure(svg, m, u);
      yield;
      drawOverlays(svg, m);
    }
    markBackEdges(m.nodes, m.edges);
    const order = stepsOf(m.groups, figure ? pullOrder(m.nodes, m.edges) : m.nodes, m.edges);
    if (!figure) {
      text = createChartText(svg, m, { setAttr });
      if (text) { fitText(); yield; }
    }
    if (!order.length) throw new Error('Nothing to build');
    return { model: m, order, size };
  }

  // Back to the drawing as it came, shown as one step.
  function degrade() {
    guard?.destroy();
    guard = null;
    text?.destroy();
    text = null;
    for (const n of svg.querySelectorAll('.flow-added')) if (n !== defs) n.remove();
    for (const n of svg.querySelectorAll('[class*="flow-"]')) if (n !== defs) stripFlow(n);
    for (const n of svg.querySelectorAll('[data-flow-tone]')) delete n.dataset.flowTone;
    for (const [el, attrs] of originals) if (el !== svg) for (const [k, v] of attrs) (v == null ? el.removeAttribute(k) : el.setAttribute(k, v));
    const whole = wholeStep(svg);
    return { model: { nodes: [], edges: [], groups: whole ? [whole] : [] }, order: whole ? [whole] : [], size: null };
  }

  const job = runSliced(analyse());
  job.done.catch(() => (alive ? degrade() : null)).then((result) => {
    if (!alive || !result) return;
    try { finish(result); } catch {
      try { finish(degrade()); } catch { markReady(); }
    }
  });

  let blockText = null, labelBoxes = [];
  function finish({ model: m, order, size }) {
    model = m;
    blockText = size ?? text?.size ?? null;
    const before = svg.viewBox.baseVal;
    const from = { x: before.x, y: before.y, w: before.width, h: before.height };
    frameContent(firstAspect);
    for (const s of order) {
      s.els = [...new Set(s.items.flatMap((i) => [i.el, i.head, ...(i.els || [])]).filter(Boolean))];
      s.box = unionBox([s.box, ...s.els.map((el) => rootBox(svg, el))]);
      for (const el of s.els) el.classList.add('flow-pending');
    }
    // Primed items that no step took keep their own look, as they always have.
    const used = new Set(order.flatMap((s) => s.els));
    for (const el of first.drawn) if (!used.has(el) && !el.classList.contains('flow-off')) el.classList.remove('flow-pending');
    const signalLayer = make('g', 'flow-signal flow-added');
    svg.append(signalLayer);
    builder = createBuilder({ svg, clock, reduced, u, defs, accent: tones.accent });
    guard = createEdgeGuard(svg, order.flatMap((s) => s.els.filter((el) => el.localName === 'text')));
    camera = createCamera(svg, clock, reduced, (v) => guard.check(v));
    guard.check(camera.view);
    view = createView({ svg, camera, minTextPx, textSize: () => blockText, boxes: () => labelBoxes });
    signal = createSignal({
      svg, clock, layer: signalLayer, model, u, reduced, beat: builder.beat,
      live: isBuilt, firstNode: () => list.find((s) => s.kind === 'node'),
    });
    list = order;
    // What no view may cut: every node with its label, and every other label.
    labelBoxes = list.flatMap((s) => (s.kind === 'node' ? [s.box] : s.els.filter((el) => el.localName === 'text').map((el) => rootBox(svg, el))));
    steps.splice(0, steps.length, ...list.map(({ id, name, kind }) => ({ id, name, kind })));
    // A ghost already on screen glides to the final framing instead of jumping to it.
    const home = camera.home;
    const moved = Math.abs(home.x - from.x) + Math.abs(home.y - from.y) + Math.abs(home.w - from.w) + Math.abs(home.h - from.h) > 0.5 * u;
    if (moved && from.w > 0 && !reduced && ghostLevel() > 0) {
      camera.jump(from);
      camera.move(home, { duration: 650 });
    }
    if (text) { resize = new ResizeObserver(() => fitText()); resize.observe(svg); }
    isReady = true;
    for (const run of queue.splice(0)) run();
    settleTimer = setTimeout(() => svg.classList.remove('flow-settling'), 700);
    markReady();
  }

  // Chart text at CHART_TEXT_PX on screen for the size the picture is shown at, then framed again
  // around it; a couple of rounds settle it, since the frame sets the scale. Waits while the camera
  // is away from the whole picture.
  function fitText() {
    if (camera && !same(camera.view, camera.home)) return;
    const w = svg.clientWidth, h = svg.clientHeight;
    for (let round = 0; round < 3; round++) {
      const b = svg.viewBox.baseVal;
      const scale = w && h ? Math.min(w / b.width, h / b.height) : 0;
      const target = scale ? Math.max(text.base, CHART_TEXT_PX / scale) : text.base;
      if (round && Math.abs(target - text.size) < target * 0.03) break;
      text.layout(target);
      frameContent(firstAspect);
    }
    if (camera) { guard.remeasure(); camera.rehome(); blockText = text.size; }
  }

  const ghostLevel = () => parseFloat(getComputedStyle(svg).getPropertyValue('--flow-ghost')) || 0;
  // Items that are not steps of their own (a touch between stacked boxes) are always live.
  const isBuilt = (item) => { const i = list.indexOf(item); return i < 0 || i < built; };

  // Run now when ready, else once the analysis is done, in call order.
  const later = (fn) => (isReady ? fn() : new Promise((resolve) => queue.push(() => resolve(fn()))));
  // A number names a step of the list as it stands when the call is made.
  const pin = (t) => (typeof t === 'number' && !isReady ? (t >= steps.length - 1 ? LAST : steps[t]) : t);

  const find = (k) => {
    if (k == null) return null;
    if (k === LAST) return list.at(-1) || null;
    if (typeof k === 'object') return find(k.id) || find(k.name);
    if (typeof k === 'number') return list[k] || null;
    const q = String(k).toLowerCase();
    return list.find((s) => s.id === k) || list.find((s) => s.name.toLowerCase() === q)
      || list.find((s) => s.name.toLowerCase().includes(q)) || null;
  };

  let unhalo = null;
  function clearFocus() {
    unhalo?.();
    unhalo = null;
    for (const s of list) for (const el of s.els) builder.dim(el, false);
  }

  function build(target) {
    buildRun++;
    const goal = target == null ? Math.min(list.length, built + 1) : list.indexOf(find(target)) + 1;
    if (goal <= 0) return Promise.resolve();
    if (goal <= built) {
      const back = list.slice(goal, built);
      built = goal;
      return Promise.all(back.map((s) => builder.unreveal(s))).then(() => {});
    }
    const next = list.slice(built, goal);
    built = goal;
    view.follow(next.at(-1).box);
    const done = next.length === 1 ? builder.reveal(next[0])
      : Promise.all(next.map((s, i) => builder.reveal(s, { speed: 1.7, delay: i * 110 }))).then(() => {});
    return built === list.length ? done.then(() => view.built()) : done;
  }

  async function buildAll({ pace = 1 } = {}) {
    const running = [], run = ++buildRun;
    while (built < list.length && run === buildRun) {
      const s = list[built++];
      view.follow(s.box);
      running.push(builder.reveal(s, { speed: 1 / pace }));
      await clock.wait(leadOf(s, builder) * pace);
    }
    await Promise.all(running);
    if (built === list.length) view.built();
  }

  function focus(target, { zoom } = {}) {
    const s = find(target);
    if (!s) return Promise.resolve();
    clearFocus();
    const keep = new Set(s.els);
    if (s.kind === 'node') {
      for (const e of model.edges) if (e.from === s || e.to === s) e.els?.forEach((el) => keep.add(el));
    } else if (s.kind === 'group') {
      for (const t of list) if (t !== s && inBox(s.box, boxCenter(t.box))) t.els.forEach((el) => keep.add(el));
    }
    for (const t of list) for (const el of t.els) builder.dim(el, !keep.has(el));
    if (s.kind === 'node' && s.body) unhalo = builder.halo(s);
    const group = s.kind === 'group';
    return view.focus(camera.framing(s.box, { zoom, fill: group ? 0.86 : 0.34, max: group ? 2.2 : 2.4 }), s.box);
  }

  // The resting view on part of the picture: a region given as shares of the whole
  // ({ x, y, width, height } from 0 to 1), or the steps named.
  function frame(target, { padding = 0.04 } = {}) {
    const h = camera.home;
    const box = Array.isArray(target)
      ? unionBox(target.map(find).filter(Boolean).map((s) => s.box))
      : target && {
        x0: h.x + h.w * (target.x ?? 0), y0: h.y + h.h * (target.y ?? 0),
        x1: h.x + h.w * ((target.x ?? 0) + (target.width ?? 1)), y1: h.y + h.h * ((target.y ?? 0) + (target.height ?? 1)),
      };
    if (!box) return Promise.resolve();
    clearFocus();
    return view.frame(camera.around(box, padding));
  }

  return {
    steps,
    ready,

    // The whole composition as a faint ghost: shapes only, no text.
    ghost() {
      return clock.animate(svg, [{ '--flow-ghost': 0 }, { '--flow-ghost': GHOST }], { duration: 500, easing: EASE_SOFT, fill: 'forwards' })
        .finished.catch(() => {});
    },

    // Ink the next step, or bring the diagram to exactly "everything up to and including" a step.
    build(target) { const t = pin(target); return later(() => build(t)); },
    // The rest of the diagram in order; `pace` stretches time (1 is natural, 2 twice as slow).
    buildAll(options) { return later(() => buildAll(options)); },
    focus(target, options) { const t = pin(target); return later(() => focus(t, options)); },
    unfocus() { return later(() => { clearFocus(); return view.unfocus(); }); },
    frame(target, options) { return later(() => frame(target, options)); },
    overview() { return later(() => { clearFocus(); return view.overview(); }); },
    // How the whole picture fits a card of `width` × `height` and whether its block text is readable
    // there; before `ready` the text size is not known yet (null).
    fit(options) {
      if (view) return view.fit(options);
      const b = svg.viewBox.baseVal, scale = Math.min(options.width / b.width, options.height / b.height);
      return { scale, textPx: null, readable: null, scaleForText: null };
    },

    get built() { return built; },

    run({ loop = true } = {}) { later(() => signal.run({ loop })); },
    stop() { later(() => signal.stop()); },
    pause() { clock.pause(); },
    resume() { clock.resume(); },
    get paused() { return clock.paused; },

    destroy() {
      if (!alive) return;
      alive = false;
      job.cancel();
      clearTimeout(settleTimer);
      queue.length = 0;
      resize?.disconnect();
      guard?.destroy();
      text?.destroy();
      signal?.destroy();
      clock.clear();
      for (const n of svg.querySelectorAll('.flow-added')) n.remove();
      for (const n of [svg, ...svg.querySelectorAll('[class*="flow-"]')]) stripFlow(n);
      for (const n of svg.querySelectorAll('[data-flow-tone]')) delete n.dataset.flowTone;
      for (const [el, attrs] of originals) for (const [k, v] of attrs) (v == null ? el.removeAttribute(k) : el.setAttribute(k, v));
      for (const v of [...Object.values(TONES), 'w', 'fill-0', 'fill-1', 'fill-2', 'fill-3']) svg.style.removeProperty(`--flow-${v}`);
      markReady();
    },
  };
}

const same = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) < 1e-3 * (a.w + a.h);
const stripFlow = (n) => [...n.classList].filter((c) => c.startsWith('flow-')).forEach((c) => n.classList.remove(c));

// How long after a step starts the next one may begin: an arrow nearly reaches its node before
// the node begins to ink, so the build reads as one continuous gesture.
function leadOf(step, builder) {
  if (step.kind === 'group') return 720;
  if (step.kind === 'node') return 540;
  const line = step.items.find((i) => i.role === 'line' || i.role === 'band');
  const L = line ? (line.track ? line.track.length : line.el.getTotalLength()) : 0;
  return L ? builder.lineTime(L) * 0.78 : 380;
}

// Figure edges that are only white gaps in the picture (residual loops, a trunk) get a drawn line,
// laid over the blocks and beneath the labels.
function drawOverlays(svg, model) {
  const comps = svg.querySelectorAll('[data-component-id]');
  const layer = make('g', 'flow-overlays flow-added');
  (comps[comps.length - 1] || svg.lastElementChild).after(layer);
  for (const e of model.edges) {
    for (const item of e.items) {
      if (item.role !== 'overlay') continue;
      let { track } = item;
      if (item.arrow) {
        const size = item.width * 2.8, end = track.at(track.length), cut = track.at(track.length - size);
        const nx = Math.cos(end.angle), ny = Math.sin(end.angle), w = size * 0.62;
        item.head = make('path', 'flow-el flow-head flow-overlay-head', {
          d: `M${end.x} ${end.y}L${cut.x - ny * w} ${cut.y + nx * w}L${cut.x + ny * w} ${cut.y - nx * w}Z`,
        });
        track = { ...track, d: 'M' + track.slice(0, track.length - size * 0.8).map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join('L') };
      }
      item.el = make('path', 'flow-el flow-overlay', { d: track.d, 'stroke-width': item.width });
      layer.append(item.el, ...(item.head && !item.head.isConnected ? [item.head] : []));
      item.role = 'line';
    }
  }
}
