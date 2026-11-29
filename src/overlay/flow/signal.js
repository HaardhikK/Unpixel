import { ease, EASE_SOFT } from './clock.js';
import { make } from './build.js';

const TRAIL = [[54, 0.12], [30, 0.24], [13, 0.5]];

// "Signal flows": luminous dots ride every inked edge in graph order. A node beats when signal
// arrives; it waits for all of its inputs (loops excepted) before it emits along its outputs.
// Loops are followed a bounded number of times; parallel branches run side by side.
export function createSignal({ svg, clock, layer, model, u, reduced, beat, live, firstNode }) {
  const gradient = `flow-glow-${Math.random().toString(36).slice(2, 8)}`;
  const defs = svg.querySelector('defs.flow-added');
  const g = make('radialGradient', '', { id: gradient });
  g.append(make('stop', 'flow-glow-stop', { offset: '0' }), make('stop', 'flow-glow-stop flow-glow-edge', { offset: '1' }));
  defs.append(g);

  const width = (e) => Math.max(2.6 * u, (e.thick || 0) * 0.95);
  let running = false, loop = true, waveId = 0;
  const dots = new Set();
  let arrivals = new Map(), loops = new Map(), pending = 0;

  let unTick = null;
  const ticker = (t) => {
    for (const d of [...dots]) d.update(t);
    if (!dots.size) { unTick(); unTick = null; }
  };
  const ensureTick = () => { if (!unTick) unTick = clock.tick(ticker); };

  function ride(track, { speed = 1, onPass, w = 2.6 * u } = {}) {
    return new Promise((resolve) => {
      const L = track.length, duration = Math.min(2800, 520 + (L / u) * 3.1) / speed, drain = 320;
      const tail = TRAIL[0][0] * u;
      let group = null, trails = [], glow = null, core = null;
      if (!reduced) {
        group = make('g', 'flow-dot');
        trails = TRAIL.map(([len, op]) => make('path', 'flow-trail', {
          d: track.d, 'stroke-width': w, 'stroke-opacity': op, 'stroke-dasharray': `${(len * u).toFixed(2)} ${(L + tail * 2).toFixed(2)}`,
        }));
        glow = make('circle', 'flow-glow', { r: w * 4.6, fill: `url(#${gradient})` });
        core = make('circle', 'flow-core', { r: w * 0.85 });
        group.append(...trails, glow, core);
        layer.append(group);
      }
      const t0 = clock.now();
      let arrived = false;
      const dot = {
        update(t) {
          const k = (t - t0) / duration;
          const s = k < 1 ? L * ease.inOutSine(Math.max(0, k)) : L + ((t - t0 - duration) / drain) * tail;
          onPass?.(Math.min(s, L));
          if (group) {
            trails.forEach((p, i) => p.setAttribute('stroke-dashoffset', (TRAIL[i][0] * u - s).toFixed(2)));
            const p = track.at(s), fade = k < 1 ? Math.min(1, k * 8) : Math.max(0, 1 - (t - t0 - duration) / (drain * 0.6));
            for (const c of [glow, core]) { c.setAttribute('cx', p.x.toFixed(2)); c.setAttribute('cy', p.y.toFixed(2)); }
            glow.setAttribute('opacity', fade.toFixed(3));
            core.setAttribute('opacity', fade.toFixed(3));
          }
          if (k >= 1 && !arrived) { arrived = true; resolve(); }
          if (t - t0 > duration + drain) { dots.delete(dot); group?.remove(); }
        },
        fadeOut() {
          dots.delete(dot);
          if (!group) return;
          const a = clock.animate(group, [{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: EASE_SOFT, fill: 'forwards' });
          a.finished.then(() => group.remove(), () => group.remove());
        },
      };
      dots.add(dot);
      ensureTick();
    });
  }

  const edgesNow = () => model.edges.filter((e) => live(e) && (!e.from || live(e.from)) && (!e.to || live(e.to)));
  const nodesNow = () => model.nodes.filter(live);

  function launch(e, wave) {
    pending++;
    ride(e.track, { w: width(e) }).then(() => {
      pending--;
      if (wave === waveId && running) arrive(e, wave);
      settle(wave);
    });
  }

  function arrive(e, wave) {
    const n = e.to;
    if (!n) return;
    if (e.back) return fire(n, wave);
    const need = edgesNow().filter((x) => x.to === n && !x.back).length;
    const got = (arrivals.get(n) || 0) + 1;
    if (got >= need) { arrivals.set(n, 0); fire(n, wave); } else { arrivals.set(n, got); beat(n, 0.45); }
  }

  function fire(n, wave) {
    beat(n, 1);
    pending++;
    clock.wait(200).then(() => {
      pending--;
      if (wave === waveId && running) {
        const outs = edgesNow().filter((e) => e.from === n);
        const back = outs.filter((e) => e.back), fwd = outs.filter((e) => !e.back);
        const k = loops.get(n) || 0;
        if (back.length && k < (fwd.length ? 2 : 3)) { loops.set(n, k + 1); back.forEach((e) => launch(e, wave)); }
        else fwd.forEach((e) => launch(e, wave));
      }
      settle(wave);
    });
  }

  function settle(wave) {
    if (wave !== waveId || pending > 0 || !running) return;
    if (!loop) { running = false; return; }
    clock.wait(1200).then(() => { if (wave === waveId && running) startWave(); });
  }

  function startWave() {
    const wave = ++waveId;
    arrivals = new Map(); loops = new Map(); pending = 0;
    const edges = edgesNow(), nodes = nodesNow();
    if (model.rail && !edges.some((e) => e.from && e.to)) {
      const fired = new Set(), { track, stops } = model.rail;
      pending++;
      ride(track, { speed: 0.42, onPass: (s) => {
        for (const st of stops) if (s >= st.s - 1 && !fired.has(st.node) && live(st.node)) { fired.add(st.node); beat(st.node, 1); }
      } }).then(() => { pending--; settle(wave); });
      return;
    }
    if (!edges.length) {
      pending++;
      nodes.reduce((p, n, i) => p.then(() => clock.wait(i ? 650 : 0)).then(() => { if (wave === waveId) beat(n, 1); }), Promise.resolve())
        .then(() => clock.wait(600)).then(() => { pending--; settle(wave); });
      return;
    }
    const sources = nodes.filter((n) => !edges.some((e) => e.to === n && !e.back));
    for (const e of edges) if (!e.from && e.to) launch(e, wave);
    for (const n of sources) fire(n, wave);
    if (!sources.length && !edges.some((e) => !e.from)) fire(firstNode() || nodes[0], wave);
  }

  return {
    run({ loop: l = true } = {}) {
      loop = l;
      if (running) return;
      running = true;
      startWave();
    },
    stop() {
      running = false;
      waveId++;
      for (const d of [...dots]) d.fadeOut();
    },
    get running() { return running; },
    destroy() { running = false; waveId++; dots.clear(); unTick?.(); g.remove(); },
  };
}
