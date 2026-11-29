import { sanitizeSvg } from '../elements/svg-clean.js';
import { createFlow } from './flow.js';

// Scripted tour: ghost → ink in step by step → signal flows → the camera visits three items →
// back to the whole picture while the flow continues. Space pauses; arrow keys take over stepping.

const FOCUS = { transformer: ['multi-head attention', 'positional encoding', 'masked multi-head attention'] };
const name = new URLSearchParams(location.search).get('f') || 'transformer';
const stage = document.getElementById('stage'), hint = document.getElementById('hint');

const markup = await fetch(`fixtures/${encodeURIComponent(name)}.svg`).then((r) => r.text());
const svg = sanitizeSvg(markup);
const vb = (svg.getAttribute('viewBox') || '0 0 4 3').split(/[\s,]+/).map(Number);
const fit = () => { const b = svg.viewBox.baseVal; stage.style.setProperty('--aspect', (b.width / b.height).toFixed(4)); };
svg.removeAttribute('width');
svg.removeAttribute('height');
svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
stage.style.setProperty('--aspect', (vb[2] / vb[3]).toFixed(4));
stage.append(svg);
await document.fonts.ready;
const flow = createFlow(svg, { accent: '#3d7bf2', keepAspect: false });
fit();
window.flow = flow;
flow.ready.then(fit);

let manual = false;
// A wait that stands still while the flow is paused.
const wait = (ms) => new Promise((resolve) => {
  let left = ms, last = performance.now();
  const step = (t) => {
    if (!flow.paused) left -= t - last;
    last = t;
    if (left <= 0) resolve(); else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});

const nodes = () => flow.steps.filter((s) => s.kind === 'node');
const pick = (f) => { const n = nodes(); return n[Math.min(n.length - 1, Math.round((n.length - 1) * f))]?.id; };

async function tour() {
  await wait(500);
  await flow.ghost();
  await wait(900);
  await flow.ready;
  await flow.buildAll({ pace: Math.min(1, 12 / Math.max(1, flow.steps.length)) });
  if (manual) return;
  await wait(700);
  flow.run({ loop: true });
  await wait(7000);
  for (const p of FOCUS[name] || [0.22, 0.5, 0.8].map(pick).filter(Boolean)) {
    if (manual) return;
    await flow.focus(p);
    await wait(2800);
  }
  if (manual) return;
  await flow.unfocus();
}
tour();
setTimeout(() => hint.classList.add('gone'), 5000);

let cursor = -1;
addEventListener('keydown', (e) => {
  if (e.key === ' ') {
    e.preventDefault();
    if (flow.paused) flow.resume(); else flow.pause();
    return;
  }
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault();
  manual = true;
  if (flow.paused) flow.resume();
  const forward = e.key === 'ArrowRight';
  const total = flow.steps.length;
  if (forward && flow.built < total) { flow.build(); return; }
  if (!forward && cursor < 0 && flow.built > 0) { flow.stop(); flow.build(flow.built - 2 >= 0 ? flow.built - 2 : 0); return; }
  if (!flow.built) return;
  flow.run({ loop: true });
  cursor = forward ? cursor + 1 : cursor - 1;
  if (cursor >= nodes().length) cursor = -1;
  if (cursor < 0) flow.unfocus(); else flow.focus(nodes()[cursor].id);
});
