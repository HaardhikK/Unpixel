// Main decides where the window takes the pointer by polling the cursor against the rectangles sent
// here: every visible thing that can be clicked or picked up, 2 px larger, sent only when they change.
// A press on any of them holds the pointer for the window until it is released.
const MAX = 64;
const GROW = 2;

function regions() {
  const out = [];
  for (const n of document.querySelectorAll('.hit')) {
    const cs = getComputedStyle(n);
    if (cs.pointerEvents === 'none' || cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.05) continue;
    // Inside an element that is fading out or switched off.
    if (n.closest('[hidden], .gone')) continue;
    const r = n.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    out.push({ left: Math.floor(r.left - GROW), top: Math.floor(r.top - GROW), right: Math.ceil(r.right + GROW), bottom: Math.ceil(r.bottom + GROW) });
    if (out.length >= MAX) break;
  }
  return out;
}

export function watchHits(bridge) {
  let last = '';
  const tick = () => {
    const rects = regions();
    const key = JSON.stringify(rects);
    if (key !== last) {
      last = key;
      bridge.send('hit-regions', { rects });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  let locked = false;
  const lock = (on) => {
    if (on === locked) return;
    locked = on;
    bridge.send('interaction-lock', { on });
  };
  addEventListener('pointerdown', (e) => { if (e.target.closest?.('.hit')) lock(true); }, true);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) addEventListener(name, () => lock(false), true);
  addEventListener('blur', () => lock(false));
}
