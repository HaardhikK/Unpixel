import { EASE_OUT, el, reducedMotion, rem, whenDone } from '../motion.js';
import { createPlaceholder } from './placeholder.js';
import { createReveal } from '../reveal.js';
import { createDrawingReveal, placeShading } from '../drawing.js';
import { createLabelLayer, takeLabels } from './labels.js';
import { prepareText } from './fit-text.js';
import { sanitizeSvg } from './svg-clean.js';
import { tidyMap } from './map-tidy.js';
import { createFlow } from '../flow/flow.js';
import { narratedFlow } from '../flow/playback.js';
import { activateLayers, addLayer, registerPicture } from './layers.js';
import { createStepControl } from './step-control.js';
import { addStickerEdge } from './sticker.js';

// Size, in screen pixels, that text inside a chart is aimed at.
const TEXT_PX = 13;
// Below this width-to-height a drawing counts as tall; it then takes at most this share of the card.
const TALL_BELOW = 0.62;
const TALL_MAX_W = 0.56;
const PLACEHOLDER_ASPECT = { drawing: 4 / 3, diagram: 16 / 10, chart: 16 / 9, map: 4 / 3 };
const LABEL_ROOM = 64;
const lower = (list) => new Set(list.map((n) => n.toLowerCase().trim()));
const words = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A label the script will ask for: its words and the reveal's words overlap.
const asked = (label, matches) => matches.some((m) => {
  const a = words(label), b = words(m);
  return a && b && (a.includes(b) || b.includes(a));
});

// A figure straight on the card, no frame or caption: a quiet placeholder while F13 works, then the
// picture coming in (drawings whole, charts item by item). Its width is the card body's; it stands
// at most `maxHeight` tall. `complete` shows it finished at once (`only`: just those labels).
// `expect` lists what the script will name, so only those labels are laid out and the drawing
// keeps its room. `id` is the asset's, so layers that come later (interior, exploded) find it.
// `tallHeight`, when given, lets a tall narrow drawing stand that high instead of being a sliver in a
// wide box: at the right of the card with its lines beside it when `beside` (enough lines will
// come), else centred.
export function createPicture({ id = null, kind, width, maxHeight, tallHeight = 0, figureHeight = 0, beside = true, pen, diagramFigure = false, complete = false, only = null, expect = null }) {
  const figure = el('figure', 'item picture');
  const box = el('div', 'pic-box');
  figure.append(box);

  let aspect = PLACEHOLDER_ASPECT[kind] || 4 / 3;
  let limit = maxHeight;
  let svg = null, text = null, layer = null, map = null;
  let holder = null, reveal = null, gone = false, laterLabels = null;
  let tall = false, labelSide = 0, upright = false;

  function size() {
    if (tall) {
      box.style.aspectRatio = '';
      box.style.height = limit.toFixed(1) + 'px';
      box.style.width = Math.min(width * TALL_MAX_W, aspect * limit + labelSide).toFixed(1) + 'px';
    } else if (layer) {
      box.style.aspectRatio = '';
      box.style.width = '100%';
      box.style.height = Math.min(limit, width / aspect + LABEL_ROOM).toFixed(1) + 'px';
    } else {
      box.style.height = '';
      box.style.aspectRatio = String(aspect);
      box.style.width = `min(100%, ${(aspect * limit).toFixed(1)}px)`;
    }
  }

  // The text growth that puts chart text at TEXT_PX for a picture `w` pixels wide.
  const growthFor = (w) => TEXT_PX / (text.smallest * (w / svg.viewBox.baseVal.width));

  function frameOn() {
    const b = svg.getBBox();
    const pad = Math.max(b.width, b.height) * 0.015 + 2;
    svg.setAttribute('viewBox', [b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2].map((v) => v.toFixed(2)).join(' '));
    aspect = (b.width + pad * 2) / (b.height + pad * 2);
    return b;
  }

  // Runs whenever the box changes size: lays labels out, sets chart text for this scale, and holds
  // the guardrail that text never leaves its box.
  function fitInside() {
    const w = box.clientWidth;
    if (!svg || !w) return;
    if (layer) layer.layout(w, box.clientHeight);
    if (map) map.layout();
    if (Number.isFinite(text?.smallest)) {
      text.apply(growthFor(w));
      const out = text.settle();
      if (out.length) console.warn('picture text outside its box:', out.join(' | '));
    }
  }
  // Removed from the page, the box reports a size of zero once more; the watch ends there.
  const watch = new ResizeObserver(() => (box.isConnected ? fitInside() : watch.disconnect()));
  watch.observe(box);
  size();

  return {
    root: figure,
    showLoader() {
      if (holder || reveal || gone) return;
      holder = createPlaceholder();
      box.append(holder.root);
    },
    // Place the SVG, frame it on its content and hand back its reveal controller. A drawing with a
    // `png` shows that shaded picture; its vector stays as invisible shapes for glows and hover.
    // Labels named in `drop` are left out, and their parts are never picked out by name. `layers`
    // ({ interior, exploded }: each { svg, png, pngViewBox }) are extra views a drawing can open into.
    async setSvg(markup, drop = [], png = null, pngViewBox = '', layers = null) {
      const clean = sanitizeSvg(markup);
      if (!clean) return this.fail();
      await document.fonts.ready;
      if (gone) return null;
      // From the placeholder's size to the picture's own, eased, never in one frame.
      const was = box.offsetHeight;
      const settleSize = () => {
        const now = box.offsetHeight;
        if (was && Math.abs(now - was) > 1 && !reducedMotion()) box.animate([{ height: was + 'px' }, { height: now + 'px' }], { duration: 340, easing: EASE_OUT });
      };
      svg = clean;
      // F13's own frame, before it is cropped to the content; layers drawn in the same frame line up 1:1.
      svg.dataset.frame = svg.getAttribute('viewBox') || '';
      svg.classList.add('pic-svg');
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.style.visibility = 'hidden';
      box.prepend(svg);
      const dropped = lower(drop);
      const drawing = !!svg.querySelector('[data-component-id]');
      const structured = ['chart', 'diagram'].includes(kind) && svg.querySelector('[data-part]');
      if (!png && ((diagramFigure && drawing) || structured)) {
        const backup = svg.cloneNode(true);
        try {
          // Chart and figure text at the card's label size, each block grown only as far as it stays
          // clear of its neighbours and inside its own shape.
          // A figure is framed on what it draws, not on F13's page around it.
          if (diagramFigure) frameOn();
          const vb = svg.viewBox.baseVal;
          const grow = vb.width ? prepareText(svg) : null;
          if (grow && Number.isFinite(grow.smallest)) {
            const shown = Math.min(width, (vb.width / vb.height) * limit);
            grow.apply(TEXT_PX / (grow.smallest * (shown / vb.width)));
            grow.settle();
          }
          const engine = createFlow(svg);
          if (!engine.steps.length) { engine.destroy(); throw new Error('No motion steps'); }
          aspect = svg.viewBox.baseVal.width / svg.viewBox.baseVal.height;
          // An upright figure (a model's architecture) stands taller than a chart, and its card narrows
          // to it, so the figure fills the card instead of floating in white.
          if (figureHeight && aspect < 1) {
            upright = true;
            limit = Math.max(limit, figureHeight);
            figure.dispatchEvent(new CustomEvent('picture-width', { bubbles: true, detail: aspect * limit }));
          }
          size();
          reveal = narratedFlow(engine);
          // Once the answer is done with the diagram, it can be stepped through by hand.
          const steps = createStepControl(box, reveal);
          const finish = reveal.revealAll;
          reveal.revealAll = () => { finish(); steps.show(); };
          svg.style.visibility = '';
          box.style.overflow = 'hidden';
          if (holder) { holder.resolve(); holder = null; }
          settleSize();
          if (complete) reveal.revealAll();
          return reveal;
        } catch {
          svg.replaceWith(backup);
          svg = backup;
        }
      }
      const isMap = !drawing && !svg.querySelector('[data-part]') && !!svg.querySelector('[data-name]');
      const keep = only && lower(only);
      const labels = (drawing ? takeLabels(svg) : []).filter((u) => {
        const t = u.lines.join(' ').toLowerCase();
        return !dropped.has(t) && (!keep || keep.has(t)) && (!expect || asked(t, expect));
      });
      if (isMap) {
        map = tidyMap(svg);
        text = { smallest: Infinity, apply() {}, settle: () => [] };
      } else {
        text = prepareText(svg);
      }
      // Frame, size for the card, set the text for that size, and frame again around the result.
      text.apply(1);
      let parts = frameOn();
      if (drawing && tallHeight && aspect < TALL_BELOW) {
        tall = true;
        limit = Math.max(limit, beside ? tallHeight : tallHeight * 0.84);
        // Room for the longest label and its leader, on either side; labels that come later are the
        // parts the script will name.
        const names = labels.length ? labels.map((u) => u.lines.join(' ')) : expect || [];
        const longest = Math.max(0, ...names.map((s) => s.length));
        labelSide = names.length ? 2 * (longest * 0.5 * Math.max(13, rem() * 0.95) + 40) : 24;
        figure.classList.add('tall');
        if (beside) figure.parentElement?.classList.add('flowing');
      }
      size();
      const w = () => Math.min(width, aspect * limit);
      for (let pass = 0; pass < 2; pass++) {
        if (map) map.layout();
        if (Number.isFinite(text.smallest)) text.apply(growthFor(w()));
        parts = frameOn();
        size();
      }
      if (drawing) parts = svg.getBBox();
      const shading = drawing && png ? await placeShading(svg, png, parts, pngViewBox) : null;
      if (gone) return null;
      // A frameless model gets its white edge and shadow as a still image under it.
      if (shading && box.closest('.card.bare')) await addStickerEdge(svg, shading).catch(() => null);
      if (labels.length) layer = createLabelLayer(labels, box, svg);
      size();
      fitInside();
      const out = text.settle();
      if (out.length) {
        console.warn('picture dropped, text will not fit its box:', out.join(' | '));
        return this.fail();
      }
      const options = { pen, labels: layer ? layer.labels : [], quiet: [...dropped], complete };
      reveal = drawing
        ? createDrawingReveal(svg, { ...options, image: shading, onComplete: () => { svg.classList.add('whole'); activateLayers(svg); } })
        : createReveal(svg, options);
      svg.classList.toggle('shaded', !!shading);
      svg.dataset.quiet = [...dropped].join('|');
      svg.style.visibility = '';
      settleSize();
      if (holder) {
        holder.resolve();
        holder = null;
      }
      if (laterLabels) this.addLabels(...laterLabels);
      if (drawing) {
        for (const [name, data] of Object.entries(layers || {})) addLayer(svg, name, data);
        registerPicture(id, svg);
        if (complete) activateLayers(svg);
      }
      return reveal;
    },
    // The labelled version of a drawing already shown: same parts, so only its labels are taken.
    addLabels(markup, drop = []) {
      if (!reveal) { laterLabels = [markup, drop]; return; }
      if (!reveal.addLabels || layer || gone) return;
      const labelled = sanitizeSvg(markup);
      if (!labelled) return;
      const dropped = lower(drop);
      const units = takeLabels(labelled).filter((u) => {
        const t = u.lines.join(' ').toLowerCase();
        return !dropped.has(t) && (!expect || asked(t, expect));
      });
      if (!units.length) return;
      svg.dataset.quiet = [...new Set([...(svg.dataset.quiet || '').split('|').filter(Boolean), ...dropped])].join('|');
      layer = createLabelLayer(units, box, svg);
      size();
      fitInside();
      reveal.addLabels(layer.labels);
    },
    // No error text: the placeholder folds away and the card closes the gap.
    fail() {
      if (gone) return null;
      gone = true;
      if (holder) holder.fail();
      const gap = parseFloat(getComputedStyle(figure.parentElement || figure).rowGap) || 0;
      figure.style.overflow = 'hidden';
      whenDone(figure.animate([
        { height: figure.offsetHeight + 'px', opacity: 1, marginBottom: '0px' },
        { height: '0px', opacity: 0, marginBottom: -gap + 'px' },
      ], { duration: reducedMotion() ? 200 : 620, delay: reducedMotion() ? 0 : 380, easing: EASE_OUT, fill: 'forwards' }), () => figure.remove());
      return null;
    },
    // Give back up to `px` of height when the card would run off the screen; returns what was freed.
    shrink(px) {
      if (gone) return 0;
      const next = Math.max(maxHeight * 0.4, limit - px);
      if (next >= limit - 1) return 0;
      const freed = limit - next;
      limit = next;
      size();
      if (upright) figure.dispatchEvent(new CustomEvent('picture-width', { bubbles: true, detail: aspect * limit }));
      return freed;
    },
    stop() { if (holder) holder.stop(); if (reveal?.motion) reveal.stop(); },
    get reveal() { return reveal; },
  };
}
