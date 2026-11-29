import { connect } from './connector.js';

const MAX = 3;
const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);

// A part inside a card: the arrow starts at the card's edge nearest its target, level with the part,
// so it never crosses the card's own body. Read live, so it follows drags and glides.
export function edgeOf(card, part, target) {
  return {
    card,
    get isConnected() { return card.isConnected && part.isConnected; },
    getBoundingClientRect() {
      const c = card.getBoundingClientRect(), p = part.getBoundingClientRect(), t = target.getBoundingClientRect();
      const y0 = Math.max(c.top + 4, p.top), y1 = Math.min(c.bottom - 4, p.bottom);
      const top = y0 < y1 ? y0 : (c.top + c.bottom) / 2 - 1, bottom = y0 < y1 ? y1 : top + 2;
      const right = (t.left + t.right) / 2 > (c.left + c.right) / 2;
      const x = right ? c.right : c.left - 1;
      return { left: x, right: x + 1, top, bottom, width: 1, height: bottom - top };
    },
  };
}

// The words of a picture's caption that name an item on the main card: a part of one of its drawings
// or one of its points. Returns that element, or null.
export function matchFor(caption, cards) {
  const want = new Set(words(caption));
  if (!want.size) return null;
  for (const card of cards) {
    const items = [...card.querySelectorAll('.pic-svg [data-name], .p-text')];
    const hit = items.find((n) => words(n.dataset.name || n.getAttribute('aria-label')).some((w) => want.has(w)));
    if (hit) return hit;
  }
  return null;
}

// Whether the straight way between the two ends runs through another card or picture.
function blocked(from, to) {
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  const p = [(a.left + a.right) / 2, (a.top + a.bottom) / 2], q = [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
  const start = from instanceof Node ? from : from.card;
  const own = (n) => n.contains(to) || to.contains(n) || (start && (n.contains(start) || start.contains(n)));
  const others = [...document.querySelectorAll('.stage .card, .stage .photo')].filter((n) => !own(n) && !(to.closest?.('.photo.stacked') && n.matches('.photo.stacked')));
  return others.some((n) => {
    const r = n.getBoundingClientRect();
    for (let k = 1; k < 20; k++) {
      const x = p[0] + ((q[0] - p[0]) * k) / 20, y = p[1] + ((q[1] - p[1]) * k) / 20;
      if (x > r.left && x < r.right && y > r.top && y < r.bottom) return true;
    }
    return false;
  });
}

// The F13 arrows of one answer, in their own layer above the cards: at most three; they follow the
// cards (drags, glides, growth) and go with Clear or the next question.
export function createLinks(layer) {
  let list = [];
  let raf = 0;
  const sig = (el) => { const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`; };

  function watch() {
    raf = 0;
    if (!list.length) return;
    // Everything on the stage, coarsely: a card growing into an arrow's way counts too.
    const scene = [...document.querySelectorAll('.stage .card, .stage .photo')].map((n) => {
      const r = n.getBoundingClientRect();
      return `${r.left >> 3},${r.top >> 3},${r.right >> 3},${r.bottom >> 3}`;
    }).join(';');
    for (const l of [...list]) {
      if (!l.from.isConnected || !l.to.isConnected) continue;
      const s = sig(l.from) + '|' + sig(l.to) + '|' + scene;
      if (s === l.sig) continue;
      l.sig = s;
      // Something came to stand in its way (a new card): the arrow goes rather than cross it.
      if (blocked(l.from, l.to)) { l.c.remove(); list.splice(list.indexOf(l), 1); continue; }
      l.c.update();
    }
    raf = requestAnimationFrame(watch);
  }

  return {
    get count() { return list.length; },
    // `from` and `to` are elements (or edgeOf proxies); missing ends are ignored. One arrow per target
    // (a stack counts as one), and none that would have to cross another card or picture on its way.
    link(from, to, seed) {
      if (!from || !to || !from.isConnected || !to.isConnected || list.length >= MAX) return false;
      const stacked = to.closest?.('.photo.stacked');
      if (list.some((l) => l.to === to || (stacked && l.to.closest?.('.photo.stacked')))) return false;
      if (blocked(from, to)) return false;
      list.push({ from, to, sig: '', c: connect(from, to, { layer, seed: String(seed), weight: 'thin' }) });
      if (!raf) raf = requestAnimationFrame(watch);
      return true;
    },
    has(to) { return list.some((l) => l.to === to); },
    clear() {
      for (const l of list) l.c.remove();
      list = [];
      cancelAnimationFrame(raf);
      raf = 0;
    },
  };
}
