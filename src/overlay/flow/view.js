import { boxCenter, inBox } from './geom.js';

// Where the camera rests when nothing is focused. Normally the whole picture; when the picture is
// shown so small that its block text would fall under `minTextPx` on screen, the rest view instead
// keeps that text readable and follows the build, gliding to each new part as it inks in. `frame`
// sets a rest view by hand and `overview` goes back to the whole; both end the following.
const MAX_FOLLOW_ZOOM = 2.6;

export function createView({ svg, camera, minTextPx, textSize }) {
  let following = minTextPx > 0, focused = false;

  const screenScale = (view = camera.home) => {
    const r = svg.getBoundingClientRect();
    return Math.min(r.width / view.w, r.height / view.h) || 0;
  };
  // How far in the camera must be for block text to reach minTextPx (1: it already does).
  const zoomForText = () => {
    const size = textSize(), s = screenScale();
    return size && s ? Math.min(MAX_FOLLOW_ZOOM, Math.max(1, minTextPx / (size * s))) : 1;
  };

  function settle(view) {
    camera.rest = view;
    return focused ? Promise.resolve() : camera.move(view);
  }

  return {
    // After a step inks in: when following, bring it into the readable view unless it is already well inside it.
    follow(box) {
      if (!following || !box) return;
      const k = zoomForText(), home = camera.home;
      if (k <= 1.02) return;
      const w = home.w / k, h = home.h / k, rest = camera.rest;
      const inset = { x0: rest.x + rest.w * 0.08, y0: rest.y + rest.h * 0.08, x1: rest.x + rest.w * 0.92, y1: rest.y + rest.h * 0.92 };
      const c = boxCenter(box);
      if (Math.abs(rest.w - w) < w * 0.05 && inBox(inset, { x: box.x0, y: box.y0 }) && inBox(inset, { x: box.x1, y: box.y1 })) return;
      const x = Math.max(home.x, Math.min(home.x + home.w - w, c.x - w / 2));
      const y = Math.max(home.y, Math.min(home.y + home.h - h, c.y - h / 2));
      settle({ x, y, w, h });
    },
    focus(view) { focused = true; return camera.move(view); },
    unfocus() { focused = false; return camera.move(camera.rest); },
    frame(box, padding) { following = false; focused = false; return settle(camera.around(box, padding)); },
    overview() { following = false; focused = false; return settle(camera.home); },
    // The scale (screen px per picture unit) at which the whole picture fits `width` × `height`, the
    // block text size there, whether it reaches `min`, and the scale at which it would.
    fit({ width, height, minTextPx: min = 12.5 }) {
      const h = camera.home, scale = Math.min(width / h.w, height / h.h), size = textSize();
      const textPx = size ? size * scale : null;
      return { scale, textPx, readable: textPx == null ? null : textPx >= min, scaleForText: size ? min / size : null };
    },
  };
}
