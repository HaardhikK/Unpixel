import { rootBox } from './geom.js';

// No word is ever cut by the edge of the picture: at every camera frame, a label that the visible
// area would cut is hidden until it is wholly inside again. The visible area is the view widened
// to the element's own proportions (the picture is centred and letterboxed, never cropped).
export function createEdgeGuard(svg, texts) {
  let boxes = null, size = { w: svg.clientWidth, h: svg.clientHeight }, last = null;
  const watch = new ResizeObserver(([e]) => {
    size = { w: e.contentRect.width, h: e.contentRect.height };
    if (last) check(last);
  });
  watch.observe(svg);

  function check(view) {
    last = view;
    if (!size.w || !size.h) return;
    boxes ||= texts.map((t) => [t, rootBox(svg, t)]);
    const k = Math.max(view.w / size.w, view.h / size.h), w = size.w * k, h = size.h * k;
    const x0 = view.x + view.w / 2 - w / 2, y0 = view.y + view.h / 2 - h / 2, x1 = x0 + w, y1 = y0 + h;
    for (const [t, b] of boxes) {
      const touches = b.x0 < x1 && b.x1 > x0 && b.y0 < y1 && b.y1 > y0;
      const inside = b.x0 >= x0 && b.x1 <= x1 && b.y0 >= y0 && b.y1 <= y1;
      t.classList.toggle('flow-edge-cut', touches && !inside);
    }
  }

  return {
    check,
    // Labels were laid out again: measure them afresh.
    remeasure() { boxes = null; if (last) check(last); },
    destroy() { watch.disconnect(); for (const t of texts) t.classList.remove('flow-edge-cut'); },
  };
}
