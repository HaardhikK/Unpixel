import { el } from './dom.js';

// Past topics as a loose cluster of soft chips. One quiet highlight glides to the chip nearest the
// pointer (or the arrow keys); that chip leans a few pixels toward the pointer and its neighbours
// give way a little. Only transforms and opacity move. With reduced motion it is a plain highlight.
const REACH = 36;
const NEAR = 90;
const PULL = 0.14;
const LEAN = 4;
const GIVE = 1.6;
const RATE = 16;
const BIG_AT = 3;

const still = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (v, max) => Math.max(-max, Math.min(max, v));

export function topicPicker({ onPick }) {
  const blob = el('span', { class: 'blob', 'aria-hidden': 'true' },
    el('i', { class: 'cap' }), el('i', { class: 'mid' }), el('i', { class: 'cap' }));
  const [capL, mid, capR] = blob.children;
  const cluster = el('div', { class: 'cluster', role: 'listbox', tabindex: '0', 'aria-label': 'Topics' }, blob);
  const all = el('button', { type: 'button', class: 'all', hidden: true, onclick: () => onPick(chosen) }, 'all topics');
  const root = el('section', { class: 'topics' }, el('div', { class: 'topics-head' }, el('h2', {}, 'topics'), all), cluster);

  let chips = [], chosen = null, aim = -1, pointer = null, keyed = false, frame = 0, last = 0;
  // The blob's eased place and size, and what it is heading for.
  const b = { x: 0, y: 0, w: 0, h: 0, o: 0, tx: 0, ty: 0, tw: 0, th: 0, to: 0 };

  function measure() {
    for (const c of chips) {
      c.x = c.node.offsetLeft;
      c.y = c.node.offsetTop;
      c.w = c.node.offsetWidth;
      c.h = c.node.offsetHeight;
    }
  }

  function nearest(p) {
    let best = -1, gap = REACH;
    chips.forEach((c, i) => {
      const d = Math.hypot(Math.max(c.x - p.x, 0, p.x - c.x - c.w), Math.max(c.y - p.y, 0, p.y - c.y - c.h));
      if (d < gap || (d === gap && best < 0)) { gap = d; best = i; }
    });
    return best;
  }

  // Where every chip and the blob want to be now.
  function targets() {
    chips.forEach((c) => { c.tx = 0; c.ty = 0; });
    const c = chips[aim];
    if (!c) { b.to = 0; return; }
    if (pointer && !keyed) {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
      c.tx = clamp((pointer.x - cx) * PULL, LEAN);
      c.ty = clamp((pointer.y - cy) * PULL, LEAN * 0.6);
      for (const n of chips) {
        if (n === c) continue;
        const dx = n.x + n.w / 2 - cx, dy = n.y + n.h / 2 - cy, d = Math.hypot(dx, dy) || 1;
        const give = GIVE * Math.max(0, 1 - d / NEAR);
        n.tx = (dx / d) * give;
        n.ty = (dy / d) * give;
      }
    }
    Object.assign(b, { tx: c.x + c.tx, ty: c.y + c.ty, tw: c.w, th: c.h, to: 1 });
    if (b.o < 0.02) Object.assign(b, { x: b.tx, y: b.ty, w: b.tw, h: b.th });
  }

  function paint() {
    const h = b.h || 1;
    blob.style.opacity = b.o.toFixed(3);
    blob.style.transform = `translate3d(${b.x.toFixed(2)}px, ${b.y.toFixed(2)}px, 0)`;
    // Two round caps and a middle stretched between them, so the ends stay round at any width.
    const k = h / 100;
    capL.style.transform = `scale(${k.toFixed(4)})`;
    capR.style.transform = `translate3d(${(b.w - h).toFixed(2)}px, 0, 0) scale(${k.toFixed(4)})`;
    mid.style.transform = `translate3d(${(h / 2).toFixed(2)}px, 0, 0) scale(${(Math.max(0, b.w - h) / 100).toFixed(4)}, ${k.toFixed(4)})`;
    for (const c of chips) c.node.style.transform = c.x0 || c.y0 ? `translate3d(${c.x0.toFixed(2)}px, ${c.y0.toFixed(2)}px, 0)` : '';
  }

  function step(now) {
    // A frame's time can be a little before the moment it was asked for: never step backwards.
    const dt = Math.max(0, Math.min(1 / 30, (now - last) / 1000));
    last = now;
    const e = 1 - Math.exp(-dt * RATE);
    let busy = false;
    const ease = (o, k, t) => {
      o[k] += (o[t] - o[k]) * e;
      if (Math.abs(o[t] - o[k]) < 0.05) o[k] = o[t];
      else busy = true;
    };
    for (const k of ['x', 'y', 'w', 'h']) ease(b, k, `t${k}`);
    b.o += (b.to - b.o) * e;
    if (Math.abs(b.to - b.o) < 0.01) b.o = b.to;
    else busy = true;
    for (const c of chips) { ease(c, 'x0', 'tx'); ease(c, 'y0', 'ty'); }
    paint();
    frame = busy ? requestAnimationFrame(step) : 0;
  }

  function move() {
    chips.forEach((c, i) => c.node.classList.toggle('near', i === aim));
    cluster.setAttribute('aria-activedescendant', chips[aim]?.node.id ?? '');
    if (still.matches) return;
    targets();
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(step); }
  }

  cluster.addEventListener('pointermove', (e) => {
    const r = cluster.getBoundingClientRect();
    pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
    keyed = false;
    aim = nearest(pointer);
    move();
  });
  cluster.addEventListener('pointerleave', () => {
    pointer = null;
    if (!keyed) aim = -1;
    move();
  });
  cluster.addEventListener('blur', () => { if (keyed) { keyed = false; aim = -1; move(); } });

  // Up and down go to the chip in the row above or below that is closest across.
  function byKey(key) {
    if (!chips.length) return;
    if (aim < 0) return chips.findIndex((c) => c.name === chosen) >= 0 ? chips.findIndex((c) => c.name === chosen) : 0;
    if (key === 'ArrowRight') return Math.min(chips.length - 1, aim + 1);
    if (key === 'ArrowLeft') return Math.max(0, aim - 1);
    const c = chips[aim], cx = c.x + c.w / 2, down = key === 'ArrowDown';
    const rows = chips.filter((n) => (down ? n.y > c.y + 2 : n.y < c.y - 2));
    if (!rows.length) return aim;
    const row = down ? Math.min(...rows.map((n) => n.y)) : Math.max(...rows.map((n) => n.y));
    const inRow = rows.filter((n) => Math.abs(n.y - row) < 2);
    const pick = inRow.reduce((a, n) => (Math.abs(n.x + n.w / 2 - cx) < Math.abs(a.x + a.w / 2 - cx) ? n : a));
    return chips.indexOf(pick);
  }
  cluster.addEventListener('keydown', (e) => {
    if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      keyed = true;
      aim = byKey(e.key);
      move();
    } else if ((e.key === 'Enter' || e.key === ' ') && chips[aim]) {
      onPick(chips[aim].name);
    } else return;
    e.preventDefault();
  });

  new ResizeObserver(() => { measure(); if (aim >= 0) move(); }).observe(cluster);

  return {
    root,
    // The topics with their note counts, and the one picked (or null).
    update(list, picked) {
      chosen = picked;
      all.hidden = !picked;
      const same = list.length === chips.length && list.every((t, i) => t.name === chips[i].name && t.count === chips[i].count);
      if (!same) {
        chips.forEach((c) => c.node.remove());
        chips = list.map((t, i) => ({
          ...t, x0: 0, y0: 0, tx: 0, ty: 0,
          node: el('button', {
            type: 'button', tabindex: '-1', role: 'option', id: `topic-${i}`,
            class: t.count >= BIG_AT ? 'topic big' : t.count > 1 ? 'topic mid' : 'topic',
            title: `${t.name} · ${t.count} ${t.count === 1 ? 'note' : 'notes'}`,
            onclick: () => onPick(t.name),
          }, t.name),
        }));
        cluster.append(...chips.map((c) => c.node));
        aim = -1;
      }
      for (const c of chips) {
        c.node.setAttribute('aria-selected', String(c.name === picked));
      }
      requestAnimationFrame(() => { measure(); move(); });
    },
  };
}
