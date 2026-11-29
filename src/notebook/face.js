// The companion's face beside the wordmark: a dark rounded tile with two cream eyes that look toward
// the pointer and blink now and then. Work happens only when the pointer moves (one frame per move).
const LOOK_X = 0.13;
const LOOK_Y = 0.1;
const still = matchMedia('(prefers-reduced-motion: reduce)');

export function watchFace(face) {
  const eyes = [...face.children];
  let pointer = null, frame = 0;
  const paint = () => {
    frame = 0;
    const r = face.getBoundingClientRect();
    const dx = pointer.x - (r.left + r.width / 2), dy = pointer.y - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy) || 1, reach = Math.min(1, d / 80);
    const x = (dx / d) * reach * LOOK_X * r.width, y = (dy / d) * reach * LOOK_Y * r.height;
    face.style.setProperty('--look', `${x.toFixed(2)}px ${y.toFixed(2)}px`);
  };
  addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (!frame) frame = requestAnimationFrame(paint);
  }, { passive: true });
  const blink = () => {
    if (!still.matches && !document.hidden) eyes.forEach((e) => e.animate([{ scale: '1 1' }, { scale: '1 .12' }, { scale: '1 1' }], { duration: 160, easing: 'ease-in-out' }));
    setTimeout(blink, 3200 + Math.random() * 3600);
  };
  setTimeout(blink, 2400);
}
