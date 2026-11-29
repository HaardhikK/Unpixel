import { geometryKey } from './memo.js';

// What a flow shows before its analysis is done: every drawn item waiting as a ghost, and a first
// list of steps (one per named item) that callers can already address by name.

const DRAWN = 'path, rect, circle, ellipse, line, polyline, polygon, text';
const QUIET_ROLES = /^(title|caption|legend|source|background|axis|axis-title|grid|tick)$/;

const slug = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'item';
const commentOf = (g) => document.createTreeWalker(g, NodeFilter.SHOW_COMMENT).nextNode()?.nodeValue || '';
const visible = (n) => !n.closest('defs, clipPath, mask, pattern, marker, symbol, .flow-added');

export function prime(svg, figure) {
  const drawn = [], names = [];
  let key = null;
  if (figure) {
    const comps = [...svg.querySelectorAll('[data-component-id]')];
    key = geometryKey(comps);
    for (const n of svg.querySelectorAll(DRAWN)) {
      if (!visible(n)) continue;
      // The picture model's own label layer gives way to labels set in the boxes.
      if (!n.closest('[data-component-id]')) n.classList.add('flow-off');
      else drawn.push(n);
    }
    for (const g of comps) {
      const name = (g.getAttribute('data-name') || commentOf(g)).trim().toLowerCase();
      names.push({ id: slug(name), name });
    }
  } else {
    for (const part of svg.querySelectorAll('[data-part]')) {
      if (part.parentElement.closest('[data-part]')) continue;
      drawn.push(...(part.matches(DRAWN) ? [part] : part.querySelectorAll(DRAWN)));
      if (QUIET_ROLES.test(part.dataset.role || '')) continue;
      const id = part.getAttribute('data-part');
      names.push({ id, name: part.getAttribute('data-name') || [...part.children].find((c) => c.localName === 'title')?.textContent.trim() || id });
    }
  }
  for (const n of drawn) n.classList.add('flow-pending');
  const seen = new Set();
  const steps = names.filter((n) => n.name && !seen.has(n.id) && seen.add(n.id)).map((n) => ({ ...n, kind: 'node' }));
  return { drawn, steps, key };
}

// When a picture cannot be analysed (no parts, nothing joined, too big), it still arrives: as one
// step that fades the whole drawing in from its ghost.
export function wholeStep(svg) {
  for (const n of svg.querySelectorAll('.flow-off')) n.classList.remove('flow-off');
  const els = [...svg.querySelectorAll(DRAWN)].filter(visible);
  if (!els.length) return null;
  return {
    id: 'whole', name: 'whole', kind: 'group',
    items: els.map((el) => ({ el, role: el.localName === 'text' ? 'text' : 'fade' })),
  };
}
