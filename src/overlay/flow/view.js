import { boxCenter } from './geom.js';

// Where the camera goes. It rests on the whole picture (or a part the caller framed by hand), and
// every view it takes is widened until no label or box is cut by the edge. While a picture shown too
// small for its block text (under `minTextPx` on screen) is being built, the camera follows the build
// close enough to read it, and returns to the rest view once the build is complete.
const MAX_FOLLOW_ZOOM = 2.6;
const EDGE = 0.03;

// A view moved (not resized) to stay inside the whole picture.
const clamp = (v, home) => ({
  ...v,
  x: v.w >= home.w ? home.x + (home.w - v.w) / 2 : Math.max(home.x, Math.min(home.x + home.w - v.w, v.x)),
  y: v.h >= home.h ? home.y + (home.h - v.h) / 2 : Math.max(home.y, Math.min(home.y + home.h - v.h, v.y)),
});

export function createView({ svg, camera, minTextPx, textSize, boxes }) {
  let focused = false;

  // `view` adjusted until no box is cut by its edge: a box mostly inside pulls the edge out past it,
  // a box mostly outside pushes the edge in before it (never past `keep`, the box being shown).
  // The proportions stay; when nothing settles, the whole picture.
  // A box being shown is first fitted by pushing and pulling edges; failing that, by pulling only.
  const snap = (view, keep = null) => (keep && adjust(view, keep)) || adjust(view, null) || camera.home;

  function adjust(view, keep) {
    const home = camera.home, aspect = view.w / view.h;
    let v = clamp(view, home);
    for (let round = 0; round < 30; round++) {
      const pad = v.w * EDGE;
      let x0 = v.x, y0 = v.y, x1 = v.x + v.w, y1 = v.y + v.h, cut = false, pushed = false;
      for (const b of boxes()) {
        if (!(b.x0 < v.x + v.w && b.x1 > v.x && b.y0 < v.y + v.h && b.y1 > v.y)) continue;
        if (b.x0 >= v.x && b.x1 <= v.x + v.w && b.y0 >= v.y && b.y1 <= v.y + v.h) continue;
        cut = true;
        const c = boxCenter(b), out = c.x < v.x || c.x > v.x + v.w || c.y < v.y || c.y > v.y + v.h;
        if (out && keep && b.x1 <= keep.x0) x0 = Math.max(x0, b.x1 + pad);
        else if (out && keep && b.x0 >= keep.x1) x1 = Math.min(x1, b.x0 - pad);
        else if (out && keep && b.y1 <= keep.y0) y0 = Math.max(y0, b.y1 + pad);
        else if (out && keep && b.y0 >= keep.y1) y1 = Math.min(y1, b.y0 - pad);
        else {
          x0 = Math.min(x0, b.x0 - pad); y0 = Math.min(y0, b.y0 - pad); x1 = Math.max(x1, b.x1 + pad); y1 = Math.max(y1, b.y1 + pad);
          continue;
        }
        pushed = true;
      }
      if (!cut) return v;
      // Back to the proportions: narrowed where an edge was pushed in, else widened.
      let w = x1 - x0, h = y1 - y0;
      if ((w / h > aspect) !== pushed) h = w / aspect; else w = h * aspect;
      if (w >= home.w || h >= home.h) return keep ? null : home;
      v = clamp({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h }, home);
    }
    return null;
  }

  const screenScale = () => {
    const r = svg.getBoundingClientRect(), h = camera.home;
    return Math.min(r.width / h.w, r.height / h.h) || 0;
  };
  // How far in the camera must be for block text to reach minTextPx (1: it already does).
  const zoomForText = () => {
    const size = textSize(), s = screenScale();
    return minTextPx > 0 && size && s ? Math.min(MAX_FOLLOW_ZOOM, Math.max(1, minTextPx / (size * s))) : 1;
  };
  let following = null;

  return {
    snap,
    // A step is inking in: when the picture is too small to read, bring it into a readable view
    // (unless it is already well inside the current one).
    follow(box) {
      const k = zoomForText(), home = camera.home;
      if (k <= 1.02 || !box || focused) return;
      const w = home.w / k, h = home.h / k, now = following || camera.rest;
      const c = boxCenter(box);
      const inside = now.w < home.w && box.x0 > now.x + now.w * 0.08 && box.x1 < now.x + now.w * 0.92 && box.y0 > now.y + now.h * 0.08 && box.y1 < now.y + now.h * 0.92;
      if (inside) return;
      following = snap({ x: c.x - w / 2, y: c.y - h / 2, w, h }, box);
      camera.move(following);
    },
    // The build is complete: back to the rest view.
    built() {
      if (!following) return;
      following = null;
      if (!focused) camera.move(camera.rest);
    },
    focus(view, keep) { focused = true; following = null; return camera.move(snap(view, keep)); },
    unfocus() { focused = false; following = null; return camera.move(camera.rest); },
    frame(view) { focused = false; following = null; camera.rest = snap(view); return camera.move(camera.rest); },
    overview() { focused = false; following = null; camera.rest = camera.home; return camera.move(camera.home); },
    // How the whole picture fits `width` × `height`: its scale (screen px per picture unit), its size
    // there, the block text size there, whether that reaches `min`, and the scale at which it would.
    fit({ width, height, minTextPx: min = 12.5 }) {
      const h = camera.home, scale = Math.min(width / h.w, height / h.h), size = textSize();
      const textPx = size ? size * scale : null;
      return {
        scale, width: h.w * scale, height: h.h * scale, aspect: h.w / h.h,
        textPx, readable: textPx == null ? null : textPx >= min, scaleForText: size ? min / size : null,
      };
    },
  };
}
