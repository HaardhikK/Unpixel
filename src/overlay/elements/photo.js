import { EASE_OUT, el, reducedMotion, whenDone } from '../motion.js';
import { edge, pill } from './edge.js';
import { createPlaceholder } from './placeholder.js';
import { typeText } from './text.js';

// One of F13's pictures beside the cards, with its caption as a small white pill beneath. A cutout
// (transparent around the subject) floats frameless with a thin white edge and a soft shadow; a full
// rectangle is a plain rounded picture with a thin white border. `stacked`: a card of the fanned
// stack, always a rounded square tile so the stack stays neat.
export function createPhoto({ caption, width, pen, stacked = false }) {
  const root = el('figure', stacked ? 'photo stacked hit' : 'photo hit');
  const frame = el('div', 'ph-frame');
  const img = el('img', 'ph-img');
  img.alt = caption || '';
  img.decoding = 'async';
  img.style.opacity = '0';
  frame.append(img);
  const title = el('figcaption', 'ph-caption');
  root.append(frame, title);
  root.style.width = width + 'px';
  // The pencil edge shows only on a stack's sheets (CSS); the caption is a pencil pill.
  edge(frame, { r: 12, key: `photo:${caption}`, inset: 1.5 });
  pill(title, `caption:${caption}`, 1.2);

  let holder = null;
  let jobs = [];

  return {
    root,
    async appear() {
      if (!reducedMotion()) {
        root.animate([{ opacity: 0, translate: '0 -8px' }, { opacity: 1, translate: '0 0' }], { duration: 480, easing: EASE_OUT, fill: 'backwards' });
      }
      const t = typeText(title, caption || '', { cps: 30, delay: 420, pen });
      jobs.push(t);
      await t.done;
    },
    // Later cards of a stack become tiles too.
    stack() { root.classList.add('stacked'); frame.style.aspectRatio = ''; },
    showLoader() {
      if (holder || img.src) return;
      holder = createPlaceholder();
      frame.append(holder.root);
    },
    async setImage(src) {
      img.src = src;
      try { await img.decode(); } catch { return false; }
      root.classList.toggle('cutout', isCutout(img));
      // The frame eases to the picture's own shape instead of jumping to it; a stack keeps its tiles.
      if (!root.classList.contains('stacked')) {
        const aspect = Math.max(0.75, Math.min(1.7, img.naturalWidth / img.naturalHeight));
        const before = frame.offsetHeight;
        frame.style.aspectRatio = String(aspect);
        const after = frame.offsetHeight;
        if (Math.abs(after - before) > 1 && !reducedMotion()) {
          frame.animate([{ height: before + 'px' }, { height: after + 'px' }], { duration: 420, easing: EASE_OUT });
        }
      }
      if (holder) { holder.resolve(); holder = null; }
      img.style.opacity = '';
      img.animate(
        [{ opacity: 0, transform: 'scale(1.03)' }, { opacity: 1, transform: 'none' }],
        { duration: reducedMotion() ? 200 : 900, delay: 120, easing: EASE_OUT, fill: 'backwards' },
      );
      return true;
    },
    // Lift the picture away; resolves once it is gone so the others can close up.
    fold() {
      if (holder) { holder.fail(); holder = null; }
      const quick = reducedMotion();
      const frames = quick ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -10px' }];
      return whenDone(root.animate(frames, { duration: quick ? 200 : 520, delay: quick ? 0 : 380, easing: EASE_OUT, fill: 'forwards' }), () => root.remove());
    },
    finishTyping() { jobs.forEach((j) => j.finish()); jobs = []; },
    stop() { if (holder) holder.stop(); },
  };
}

// A picture whose border is mostly see-through is a cutout of its subject.
export function isCutout(img) {
  const n = 24;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, n, n);
  const a = g.getImageData(0, 0, n, n).data;
  let clear = 0, edge = 0;
  for (let i = 0; i < n; i++) for (const [x, y] of [[i, 0], [i, n - 1], [0, i], [n - 1, i]]) {
    edge++;
    if (a[(y * n + x) * 4 + 3] < 200) clear++;
  }
  return clear / edge > 0.6;
}
