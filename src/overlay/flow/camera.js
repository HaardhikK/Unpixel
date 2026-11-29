import { ease, EASE_SOFT } from './clock.js';

// The camera is the viewBox. Moves zoom geometrically and pan in step with the zoom, so the point
// being approached travels a straight, steady line across the screen. `home` is the whole picture;
// `rest` is where the camera settles when nothing is focused (the whole, or a framed part of it).
// `onView` hears every view the camera shows, frame by frame.
export function createCamera(svg, clock, reduced, onView) {
  const read = () => { const b = svg.viewBox.baseVal; return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  let home = read(), rest = home, view = home, cancel = null;
  const set = (v) => {
    view = v;
    svg.setAttribute('viewBox', [v.x, v.y, v.w, v.h].map((n) => n.toFixed(3)).join(' '));
    onView?.(v);
  };

  // The view that centres `box`, filling about `fill` of the frame, within the zoom limits.
  function framing(box, { fill = 0.42, zoom, min = 1, max = 3.2 } = {}) {
    const bw = Math.max(1e-3, box.x1 - box.x0), bh = Math.max(1e-3, box.y1 - box.y0);
    const k = zoom ?? Math.max(min, Math.min(max, Math.min((home.w * fill) / bw, (home.h * fill * 1.1) / bh)));
    const w = home.w / k, h = home.h / k;
    return { x: (box.x0 + box.x1) / 2 - w / 2, y: (box.y0 + box.y1) / 2 - h / 2, w, h };
  }

  // The view, in the picture's own proportions, that holds `box` with `padding` (a share of its size) around it.
  function around(box, padding = 0.04) {
    const p = Math.max(box.x1 - box.x0, box.y1 - box.y0) * padding;
    const bw = box.x1 - box.x0 + 2 * p, bh = box.y1 - box.y0 + 2 * p;
    const k = Math.min(home.w / Math.max(1e-3, bw), home.h / Math.max(1e-3, bh));
    const w = home.w / k, h = home.h / k;
    return { x: (box.x0 + box.x1) / 2 - w / 2, y: (box.y0 + box.y1) / 2 - h / 2, w, h };
  }

  function move(target, { duration: fixed } = {}) {
    cancel?.();
    if (reduced) {
      return clock.animate(svg, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE_SOFT }).finished
        .then(() => { set(target); return clock.animate(svg, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: EASE_SOFT }).finished; })
        .catch(() => {});
    }
    const from = view;
    const fc = { x: from.x + from.w / 2, y: from.y + from.h / 2 }, tc = { x: target.x + target.w / 2, y: target.y + target.h / 2 };
    const zoom = Math.abs(Math.log(target.w / from.w));
    const travel = Math.hypot(tc.x - fc.x, tc.y - fc.y) / Math.min(from.w, target.w);
    const duration = fixed ?? Math.max(1000, Math.min(2100, 1000 + zoom * 560 + travel * 420));
    const t0 = clock.now();
    return new Promise((resolve) => {
      const stop = clock.tick((t) => {
        const k = Math.min(1, (t - t0) / duration), e = ease.inOut(k);
        const w = from.w * (target.w / from.w) ** e;
        const p = zoom > 0.08 ? (1 / w - 1 / from.w) / (1 / target.w - 1 / from.w) : e;
        const cx = fc.x + (tc.x - fc.x) * p, cy = fc.y + (tc.y - fc.y) * p;
        const h = w * (from.h / from.w + (target.h / target.w - from.h / from.w) * e);
        set({ x: cx - w / 2, y: cy - h / 2, w, h });
        if (k >= 1) { stop(); cancel = null; resolve(); }
      });
      cancel = () => { stop(); resolve(); };
    });
  }

  return {
    move, framing, around,
    jump(v) { cancel?.(); set(v); },
    // The whole picture was framed again (its text was laid out anew): it is the new home and rest.
    rehome() { home = rest = view = read(); onView?.(view); },
    get home() { return home; },
    get rest() { return rest; },
    set rest(v) { rest = v; },
    get view() { return view; },
  };
}
