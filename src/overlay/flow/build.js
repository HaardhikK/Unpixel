import { EASE_DRAW, EASE_OUT, EASE_SOFT } from './clock.js';
import { boxSize, rootBox } from './geom.js';
import { hsl, mix, rgb } from './palette.js';

const NS = 'http://www.w3.org/2000/svg';
export const GHOST = 0.09;

export function make(tag, cls, attrs = {}) {
  const n = document.createElementNS(NS, tag);
  if (cls) n.setAttribute('class', cls);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, typeof v === 'number' ? v.toFixed(2) : v);
  return n;
}

const stripFlow = (el) => [...el.classList].filter((c) => c.startsWith('flow-')).forEach((c) => el.classList.remove(c));

// Inking: every item goes from its ghost to full strength. Strokes draw along their length with a
// ghost copy left beneath (so nothing ahead of the pen vanishes), fills settle after the outline
// has started, text arrives with its box, arrowheads land as their line arrives.
export function createBuilder({ svg, clock, reduced, u, defs, accent }) {
  let seq = 0;
  const drawn = (L, w) => {
    const m = w * 1.5 + 1, dash = `${L.toFixed(2)} ${(L + 2 * m).toFixed(2)}`;
    return [{ strokeDasharray: dash, strokeDashoffset: L + m }, { strokeDasharray: dash, strokeDashoffset: 0 }];
  };
  const widthOf = (el) => parseFloat(getComputedStyle(el).strokeWidth) || u;
  const lineTime = (L) => Math.max(460, Math.min(1350, 420 + (L / u) * 2.4));
  function ghostCopy(el, copies) {
    const c = el.cloneNode(true);
    c.classList.remove('flow-pending', 'flow-el');
    c.removeAttribute('mask');
    c.classList.add('flow-ghostcopy', 'flow-added');
    el.before(c);
    copies.push(c);
  }

  function wipe(els, track, width, timing) {
    const id = `flow-wipe-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
    const mask = make('mask', 'flow-added', { id, maskUnits: 'userSpaceOnUse', x: -1e5, y: -1e5, width: 2e5, height: 2e5 });
    const pen = make('path', '', { d: track.d, fill: 'none', stroke: '#fff', 'stroke-width': width * 3.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    mask.append(pen);
    defs.append(mask);
    for (const el of els) el.setAttribute('mask', `url(#${id})`);
    const a = clock.animate(pen, drawn(track.length, width * 1.8), { ...timing, easing: EASE_DRAW, fill: 'both' });
    const done = () => { for (const el of els) el.removeAttribute('mask'); mask.remove(); };
    a.finished.then(done, done);
    return a;
  }

  // A head stays a ghost until its line arrives, then slides the last stretch home.
  function land(head, at, delay) {
    return clock.wait(delay).then(() => {
      const b = rootBox(svg, head), s = Math.max(boxSize(b).w, boxSize(b).h);
      const dx = Math.cos(at) * s * 0.7, dy = Math.sin(at) * s * 0.7;
      const ghost = parseFloat(getComputedStyle(svg).getPropertyValue('--flow-ghost')) || 0;
      head.classList.remove('flow-pending');
      return clock.animate(head, [
        { opacity: ghost, transform: `translate(${-dx}px, ${-dy}px) scale(.6)` },
        { opacity: 1, transform: 'none' },
      ], { duration: 340, easing: EASE_OUT }).finished;
    });
  }

  function reveal(step, { speed = 1, delay = 0 } = {}) {
    const heads = new Set(reduced ? [] : step.items.map((i) => i.head).filter(Boolean));
    for (const el of step.els) if (!heads.has(el)) el.classList.remove('flow-pending');
    const anims = [], copies = [];
    const T = (ms) => ms / speed, at = (ms) => delay + ms / speed;
    const A = (el, frames, opts) => anims.push(clock.animate(el, frames, { fill: 'backwards', ...opts }).finished);
    if (reduced) {
      for (const el of step.els) A(el, [{ opacity: 0 }, { opacity: 1 }], { duration: T(320), delay: at(0), easing: EASE_SOFT });
      return settle(anims, copies);
    }
    let textIndex = 0, lineEnd = 0;
    step.items.forEach((item, i) => {
      const { el } = item;
      switch (item.role) {
        case 'outline': {
          ghostCopy(el, copies);
          A(el, drawn(el.getTotalLength(), widthOf(el)), { duration: T(820), delay: at(0), easing: EASE_DRAW });
          A(el, [{ fillOpacity: 0 }, { fillOpacity: 1 }], { duration: T(760), delay: at(240), easing: EASE_SOFT });
          break;
        }
        case 'dot':
          ghostCopy(el, copies);
          A(el, [{ opacity: 0, transform: 'scale(.25)' }, { opacity: 1, transform: 'none' }], { duration: T(600), delay: at(0), easing: EASE_OUT });
          break;
        case 'bar':
          ghostCopy(el, copies);
          A(el, [{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: T(950), delay: at(i * 40), easing: EASE_DRAW });
          break;
        case 'line': {
          ghostCopy(el, copies);
          const L = el.getTotalLength(), d = lineTime(L);
          A(el, drawn(L, widthOf(el)), { duration: T(d), delay: at(i * 70), easing: EASE_DRAW });
          if (item.head) {
            ghostCopy(item.head, copies);
            const angle = item.track ? item.track.at(item.track.length).angle : 0;
            anims.push(land(item.head, angle, at(i * 70 + d - 90)));
          }
          lineEnd = Math.max(lineEnd, i * 70 + d);
          break;
        }
        case 'band': {
          for (const s of item.els) ghostCopy(s, copies);
          const d = lineTime(item.track.length);
          anims.push(wipe(item.els, item.track, item.width, { duration: T(d), delay: at(0) }).finished);
          lineEnd = Math.max(lineEnd, d);
          break;
        }
        case 'fade':
          ghostCopy(el, copies);
          A(el, [{ opacity: 0 }, { opacity: 1 }], { duration: T(950), delay: at(Math.min(i, 12) * 45), easing: EASE_SOFT });
          break;
        case 'text':
          A(el, [{ opacity: 0, transform: `translateY(${(2.2 * u).toFixed(2)}px)` }, { opacity: 1, transform: 'none' }], {
            duration: T(620), delay: at(item.late ? lineEnd + 60 : 360 + 80 * textIndex++), easing: EASE_OUT,
          });
          break;
      }
    });
    return settle(anims, copies);
  }

  function settle(anims, copies) {
    return Promise.allSettled(anims).then(() => { for (const c of copies) c.remove(); });
  }

  // Back to the ghost (text to nothing), for stepping backwards.
  function unreveal(step) {
    const ghost = parseFloat(getComputedStyle(svg).getPropertyValue('--flow-ghost')) || 0;
    return Promise.allSettled(step.els.map((el) => {
      const a = clock.animate(el, [{ opacity: 1 }, { opacity: el.localName === 'text' ? 0 : ghost }], { duration: 300, easing: EASE_SOFT, fill: 'forwards' });
      return a.finished.then(() => { el.classList.add('flow-pending'); a.cancel(); });
    }));
  }

  // A node's soft beat when signal reaches it: a breath of scale and a tint towards the accent.
  // Pale fills lean towards the accent; coloured ones brighten, so a yellow never turns to mud.
  // The outline warms to the accent at the same time.
  function beat(node, strength = 1) {
    for (const el of node.shapes) {
      if (el.classList.contains('flow-pending')) continue;
      const style = getComputedStyle(el), base = style.fill, line = style.stroke;
      if (!rgb(base)) continue;
      const light = hsl(base).l > 0.9 && el.dataset.flowTone !== 'key';
      const tint = light ? mix(base, accent, 0.3 * strength) : mix(base, '#ffffff', 0.42 * strength);
      const grow = reduced ? 'none' : `scale(${1 + 0.03 * strength})`;
      const peak = { transform: grow, fill: tint, offset: 0.32, ...(rgb(line) ? { stroke: mix(line, accent, 0.85 * strength) } : {}) };
      clock.animate(el, [{ transform: 'none', fill: base, ...(rgb(line) ? { stroke: line } : {}) }, peak, { transform: 'none', fill: base, ...(rgb(line) ? { stroke: line } : {}) }],
        { duration: 720, easing: EASE_SOFT });
    }
  }

  // The calm halo of a focused node: a steady ring and a slow ripple that widens and fades.
  function halo(node) {
    const b = rootBox(svg, node.body), size = Math.max(boxSize(b).w, boxSize(b).h);
    const ring = node.body.cloneNode(false), ripple = node.body.cloneNode(false);
    for (const c of [ring, ripple]) {
      stripFlow(c);
      c.removeAttribute('mask');
      c.classList.add('flow-halo', 'flow-added');
      c.setAttribute('stroke-width', (2.4 * u).toFixed(2));
      node.body.before(c);
    }
    clock.animate(ring, [{ opacity: 0 }, { opacity: 0.55 }], { duration: 700, easing: EASE_SOFT, fill: 'forwards' });
    if (!reduced) {
      clock.animate(ripple, [{ opacity: 0, transform: 'none' }, { opacity: 0.5, transform: 'none', offset: 0.12 }, { opacity: 0, transform: `scale(${1 + (14 * u) / size})` }],
        { duration: 2600, delay: 500, iterations: Infinity, easing: 'cubic-bezier(.2,.6,.3,1)', fill: 'backwards' });
    } else ripple.remove();
    return () => {
      for (const c of [ring, ripple]) {
        if (!c.isConnected) continue;
        const a = clock.animate(c, [{ opacity: getComputedStyle(c).opacity }, { opacity: 0 }], { duration: 450, easing: EASE_SOFT, fill: 'forwards' });
        a.finished.then(() => c.remove(), () => c.remove());
      }
    };
  }

  const dims = new Map();
  function dim(el, on) {
    const was = dims.get(el);
    if (!!was === on) return;
    const from = getComputedStyle(el).opacity;
    was?.cancel();
    const a = clock.animate(el, [{ opacity: from }, { opacity: on ? 0.36 : 1 }], { duration: 850, easing: EASE_SOFT, fill: 'forwards' });
    if (on) dims.set(el, a);
    else { dims.delete(el); a.finished.then(() => a.cancel(), () => {}); }
  }

  return { reveal, unreveal, beat, halo, dim, lineTime };
}
