import { el } from '../motion.js';

const PARTS = '[data-component-id][data-name], [data-part][data-name]';

// Hovering a picture names the part under the pointer: the part glows softly and a small handwritten
// tag follows the pointer. Unnamed parts and parts whose labels were dropped stay quiet.
export function watchNames() {
  const tag = el('div', 'name-tag');
  document.body.append(tag);
  let lit = [];
  let at = null;

  function clear() {
    lit.forEach((n) => n.classList.remove('lit-part'));
    lit = [];
    tag.classList.remove('on');
  }

  function name(target, x, y) {
    const svg = target?.closest?.('.pic-svg');
    const part = svg && target.closest(PARTS);
    const label = part && part.dataset.name;
    const quiet = svg ? (svg.dataset.quiet || '').split('|') : [];
    if (!label || quiet.includes(label.toLowerCase())) return clear();
    // Parts of the same name in the same view (the drawing, or one of its layers) light together.
    const view = part.closest('[data-layer]');
    const same = [...svg.querySelectorAll(PARTS)].filter((n) => n.dataset.name === label && n.closest('[data-layer]') === view);
    if (same[0] !== lit[0]) {
      clear();
      lit = same;
      lit.forEach((n) => n.classList.add('lit-part'));
      tag.textContent = label;
    }
    tag.classList.add('on');
    tag.style.transform = `translate3d(${x + 14}px, ${y - 30}px, 0)`;
  }

  addEventListener('pointermove', (e) => {
    at = { x: e.clientX, y: e.clientY };
    name(e.target, at.x, at.y);
  });
  addEventListener('pointerleave', () => { at = null; clear(); });
  // A picture switched what it shows (lens opened or closed, taken apart): name what is under the
  // pointer now, without waiting for it to move.
  addEventListener('picture-view', () => {
    clear();
    if (at) name(document.elementFromPoint(at.x, at.y), at.x, at.y);
  });
  return { clear };
}
