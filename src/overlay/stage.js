import { EASE_OUT, reducedMotion, rem, whenDone } from './motion.js';
import { createCard } from './elements/card.js';
import { createPhoto } from './elements/photo.js';
import { sound } from './sound.js';
import { makeDraggable } from './drag.js';

const MAX_CARDS = 3;
const MAX_PHOTOS = 4;
// Where each card of a photo stack sits behind the front one, in rem, and its tilt in degrees.
const FAN = [{ x: 0, y: 0, rot: 0 }, { x: 0.7, y: -0.55, rot: 3 }, { x: -0.6, y: -0.9, rot: -3.2 }];
// A card growing takes this long; anything moving to a new place, this.
const GROW_MS = 340;
const MOVE_MS = 420;
const inOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const out = (t) => 1 - (1 - t) ** 3;
const GAP = 20;

// Where things go. The script says up front how many cards and photos will come, so every item gets
// its place once and keeps its width from the first frame. The main card stands at the left at about
// 44% of the screen; further cards stack beside it; photos sit in a small grid to the right, 20 px
// clear of every card; nothing goes under the status pill, and a band along the bottom is kept free
// for the follow-up pills. Heights grow only as content arrives.
export function createStage(root, { pen, onMoved = null }) {
  const cards = [];
  const photos = [];
  let planned = { cards: 1, photos: 0 };
  let raf = 0, last = 0, pending = 0;
  // The photo stack's order, front first, and how far the user has moved the whole stack.
  let order = [];
  let stackPin = { x: 0, y: 0 };

  // At least this much of anything the user moves stays on screen.
  const KEEP_PX = 48;
  const clampTo = (x, y, w, h) => ({
    x: Math.max(KEEP_PX - w, Math.min(innerWidth - KEEP_PX, x)),
    y: Math.max(0, Math.min(innerHeight - KEEP_PX, y)),
  });
  // A frameless model's drawing may reach past its box: how far on each side, measured from its parts.
  const SAFE_PX = 16;
  function overhang(c) {
    const box = c.card.root.getBoundingClientRect();
    const parts = [...c.card.root.querySelectorAll('.pic-svg [data-component-id]')].map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height);
    if (!box.width || !parts.length) return { l: 0, t: 0, r: 0, b: 0 };
    return {
      l: Math.max(0, box.left - Math.min(...parts.map((r) => r.left))),
      t: Math.max(0, box.top - Math.min(...parts.map((r) => r.top))),
      r: Math.max(0, Math.max(...parts.map((r) => r.right)) - box.right),
      b: Math.max(0, Math.max(...parts.map((r) => r.bottom)) - box.bottom),
    };
  }
  // Keeps all of a frameless model on screen, 16 px in from every edge and clear of the status pill.
  function fitBare(c, x, y, w = c.tw, h = c.th) {
    const o = (c.over = overhang(c));
    const W = innerWidth, H = innerHeight, r = rem();
    x = Math.max(SAFE_PX + o.l, Math.min(W - SAFE_PX - o.r - w, x));
    const underPill = x - o.l < W / 2 + r * 6 && x + w + o.r > W / 2 - r * 6;
    const top = underPill ? Math.max(SAFE_PX, r * 3.6) : SAFE_PX;
    y = Math.max(top + o.t, Math.min(H - SAFE_PX - o.b - h, y));
    return { x, y };
  }

  // Puts the item's box straight where it is now meant to be, without easing.
  function jump(list) {
    for (const it of list) {
      it.x = it.tx; it.y = it.ty;
      const node = it.card ? it.card.root : it.photo.root;
      node.style.transform = `translate3d(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px, 0)${it.card ? '' : ` rotate(${(it.r || 0).toFixed(2)}deg)`}`;
    }
  }

  // Cards and photos can be picked up and moved; they then keep that place for the rest of the answer.
  let lifted = 30;
  function movable(it, node, { handle = null, parts = false } = {}) {
    let from = null;
    makeDraggable(node, {
      handle,
      parts,
      onStart() {
        // What was picked up comes to the front.
        node.style.zIndex = String(++lifted);
        from = it.stacked ? { ...stackPin } : { x: it.tx, y: it.ty };
      },
      onMove(dx, dy) {
        const w = node.offsetWidth, h = node.offsetHeight;
        if (it.stacked) {
          const base = { x: it.tx - stackPin.x, y: it.ty - stackPin.y };
          const to = clampTo(base.x + from.x + dx, base.y + from.y + dy, w, h);
          stackPin = { x: to.x - base.x, y: to.y - base.y };
          layout();
          jump(order);
        } else {
          it.pin = it.bare ? fitBare(it, from.x + dx, from.y + dy, w, h) : clampTo(from.x + dx, from.y + dy, w, h);
          it.tx = it.pin.x; it.ty = it.pin.y;
          jump([it]);
        }
      },
      onEnd() { onMoved?.(); },
      onReset() {
        if (it.stacked) stackPin = { x: 0, y: 0 };
        else it.pin = null;
        layout();
      },
    });
  }

  // The front card goes to the back of the stack along a short arc, passing behind halfway.
  function swap() {
    if (order.length < 2) return;
    const front = order[0];
    sound.swap();
    if (!reducedMotion()) {
      front.photo.root.animate([{ translate: '0 0', rotate: '0deg' }, { translate: '12% -9%', rotate: '6deg', offset: 0.45 }, { translate: '0 0', rotate: '0deg' }], { duration: 560, easing: 'cubic-bezier(.45, 0, .3, 1)' });
    }
    // That very card goes to the back, even if a new one has slid onto the front meanwhile.
    setTimeout(() => {
      const i = order.indexOf(front);
      if (i < 0) return;
      order.splice(i, 1);
      order.push(front);
      layout();
    }, reducedMotion() ? 0 : 250);
  }
  addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' || order.length < 2 || e.target.closest?.('input, [role="slider"]')) return;
    swap();
  });

  function metrics() {
    const r = rem(), W = innerWidth, H = innerHeight;
    const m = Math.max(16, Math.round(r * 1.6));
    // About 44% of the screen, ending short of the status pill at the top centre, and never wider
    // than its text size makes sensible.
    const main = Math.round(Math.min(W * 0.44, W / 2 - r * 6 - m, r * 40));
    const n = { cards: Math.max(planned.cards, cards.length), photos: Math.max(planned.photos, photos.length) };
    // Two or more photos stand as one fanned stack, a little larger than a single print.
    const stacked = n.photos >= 2;
    let pw = Math.round(stacked ? Math.min(20 * r, Math.max(12 * r, W * 0.2)) : Math.min(22 * r, Math.max(10 * r, W * 0.17)));
    const besideMain = W - m * 2 - main - GAP;
    // A stack also needs room for the cards peeking out behind the front one.
    const fan = stacked ? 2 * r : 0;
    const photoRoom = n.photos ? pw + GAP + fan : 0;
    const side = n.cards > 1 ? Math.max(16 * r, Math.min(main, besideMain - photoRoom)) : 0;
    if (n.photos) pw = Math.min(pw, Math.floor(W - m * 2 - main - GAP - (side ? side + GAP : 0) - fan));
    return { r, W, H, m, main, side, pw, stacked, pad: r * 3 + 2 };
  }

  // The status pill sits at the top centre; whatever would run under it starts lower.
  const topFor = ({ r, W, m }, x0, x1) => (x1 > W / 2 - r * 6 && x0 < W / 2 + r * 6 ? Math.max(m, r * 3.6) : m);

  // Coalesced to one pass per frame, so a picture asking for room never re-enters a layout.
  function requestLayout() {
    if (!pending) pending = requestAnimationFrame(() => { pending = 0; layout(); });
  }

  const bareWidth = ({ W, r }) => Math.round(Math.min(W * 0.46, W / 2 - r * 6));
  // A card holding a figure may be a little wider than a text card, still short of the status pill.
  const figureCap = (M) => Math.max(M.main, bareWidth(M) - M.m);

  function layout() {
    const M = metrics();
    const { r, H, m, main, side, pw } = M;
    document.documentElement.style.setProperty('--card-w', main + 'px');
    const columns = [cards.slice(0, 1), cards.slice(1)].filter((c) => c.length);
    // Columns share one top line, below the status pill if any of them would meet it.
    const top = Math.max(m, ...columns.map((_, j) => topFor(M, j ? m + main + GAP : m, j ? m + main + GAP + side : m + main)));
    let x = m, right = m;
    columns.forEach((list, j) => {
      // A frameless model (a draw-only answer) may stand larger than a card.
      // A card holding an upright figure is as wide as the figure (and its title) needs.
      const own = list[0].wants ? Math.max(r * 24, Math.min(j === 0 ? figureCap(M) : side, list[0].wants + M.pad)) : 0;
      const w = list[0].bare ? bareWidth(M) : own || (j === 0 ? main : side);
      let y = top;
      for (const c of list) {
        c.tw = w;
        c.tx = x; c.ty = y;
        y += c.th + GAP;
      }
      // The bottom band stays free for Clear and the follow-ups, except under a figure's card, which
      // may stand the screen's full height (the pills then find room beside it).
      let overflow = y - GAP - (H - m - (list.some((c) => c.wants) ? 0 : r * 5.2));
      for (const c of [...list].reverse()) {
        if (overflow <= 1) break;
        const before = c.th;
        c.card.tighten(overflow);
        // Measured now, so the next layout does not shrink it again for the same overflow.
        c.th = c.card.inner.offsetHeight;
        overflow -= Math.max(0, before - c.th);
      }
      right = x + w;
      x += w + GAP;
    });
    // A card the user moved stays exactly where it was put.
    for (const c of cards) if (c.pin) { c.tx = c.pin.x; c.ty = c.pin.y; }
    // A frameless model too tall for the screen gives up picture height first, then is kept on it.
    for (const c of cards) {
      if (!c.bare) continue;
      const o = overhang(c);
      const extra = c.th + o.t + o.b - (H - 2 * SAFE_PX - (topFor(M, c.tx, c.tx + c.tw) > m ? r * 3.6 - SAFE_PX : 0));
      if (extra > 1) { c.card.tighten(extra); c.th = c.card.inner.offsetHeight; }
      const at = fitBare(c, c.tx, c.ty);
      c.tx = at.x; c.ty = at.y;
    }

    // Photos start right of every column the answer will have, not only the ones already there.
    const left = Math.max(right, m + main + (side ? GAP + side : 0)) + GAP;
    let rowTop = topFor(M, left, left + pw + GAP) + r * 0.4;
    if (M.stacked) {
      // The front card in full, the next two peeking out behind it, the rest hidden behind those.
      order = order.filter((p) => photos.includes(p));
      order.forEach((p, d) => {
        const at = FAN[Math.min(d, FAN.length - 1)];
        p.tx = left + r * 0.6 + at.x * r + stackPin.x;
        p.ty = rowTop + r * 0.8 + at.y * r + stackPin.y;
        p.rot = at.rot;
        p.z = 20 - d;
        p.shown = d < FAN.length;
        p.photo.root.classList.toggle('front', d === 0);
      });
    } else {
      for (const p of photos) {
        p.tx = left;
        p.ty = rowTop;
        rowTop += p.th + GAP;
      }
    }
    for (const p of photos) if (p.pin) { p.tx = p.pin.x; p.ty = p.pin.y; }

    for (const it of [...cards, ...photos]) {
      if (!it.placed) { it.x = it.tx; it.y = it.ty; it.w = it.tw; it.placed = true; }
    }
    kick();
  }

  const heights = new ResizeObserver((entries) => {
    for (const e of entries) {
      const it = cards.find((c) => c.card.inner === e.target) || photos.find((p) => p.photo.root === e.target);
      if (!it) continue;
      it.th = e.target.offsetHeight;
      it.measured = true;
    }
    requestLayout();
    // Something grew (a slider under a finished picture): the pills find a clear place again.
    onMoved?.();
  });

  // Every change of size or place is a timed glide (ease-in-out, ease-out for growing), never a jump:
  // a new goal starts a fresh glide from wherever the value is now.
  function frame(now) {
    last = now;
    const quick = reducedMotion();
    let moving = false;
    const ease = (it, key, to, ms, curve = inOut) => {
      const g = (it.glides ||= {});
      let run = g[key];
      // Long moves take longer, so nothing ever travels faster than about 750 px/s.
      if (!run || run.to !== to) run = g[key] = { from: it[key], to, t0: now, ms: Math.max(ms, Math.abs(to - it[key]) * 4) };
      const t = quick ? 1 : Math.min(1, (now - run.t0) / run.ms);
      if (t < 1) moving = true;
      return run.from + (to - run.from) * curve(t);
    };
    for (const c of cards) {
      c.h = ease(c, 'h', c.th, GROW_MS, out);
      c.x = ease(c, 'x', c.tx, MOVE_MS);
      c.y = ease(c, 'y', c.ty, MOVE_MS);
      const s = c.card.root.style;
      s.height = c.h.toFixed(1) + 'px';
      c.w = ease(c, 'w', c.tw, MOVE_MS);
      s.width = c.w.toFixed(1) + 'px';
      s.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0)`;
    }
    for (const p of photos) {
      p.x = ease(p, 'x', p.tx, MOVE_MS);
      p.y = ease(p, 'y', p.ty, MOVE_MS);
      p.r = ease(p, 'r', p.rot || 0, MOVE_MS);
      const s = p.photo.root.style;
      s.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) rotate(${p.r.toFixed(2)}deg)`;
      s.zIndex = p.z ?? '';
      s.opacity = p.shown === false ? '0' : '';
    }
    raf = moving ? requestAnimationFrame(frame) : 0;
  }

  function kick() {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  // Items leave softly: a short fade with a slight drop, staggered.
  function leave(node, i = 0) {
    const frames = reducedMotion()
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ opacity: 1, translate: '0 0', scale: '1' }, { opacity: 0, translate: '0 10px', scale: '.985' }];
    return whenDone(node.animate(frames, { duration: reducedMotion() ? 160 : 380, delay: i * 60, easing: EASE_OUT, fill: 'forwards' }), () => node.remove());
  }

  addEventListener('resize', layout);

  return {
    // How many cards and photos this answer will bring, so their places never change.
    plan({ cards: c = 1, photos: p = 0 }) {
      planned = { cards: Math.max(1, Math.min(MAX_CARDS, c)), photos: Math.min(MAX_PHOTOS, p) };
    },
    addCard({ id, label, bare = false }) {
      if (cards.length >= MAX_CARDS) return null;
      const c = { id, bare, h: 0, th: 0, tw: 0, x: 0, y: 0, tx: 0, ty: 0, placed: false, measured: false };
      c.card = createCard({ label, pen, bare });
      root.append(c.card.root);
      cards.push(c);
      layout();
      c.card.root.style.width = c.tw + 'px';
      c.th = c.card.inner.offsetHeight;
      heights.observe(c.card.inner);
      c.card.root.addEventListener('picture-width', (e) => { c.wants = e.detail; requestLayout(); });
      movable(c, c.card.root, bare ? { handle: '.pic-box', parts: true } : { handle: '.titlebar' });
      c.h = c.th;
      Object.assign(c.card.root.style, { height: c.h + 'px', transform: `translate3d(${c.x}px, ${c.y}px, 0)` });
      kick();
      c.card.appear();
      return c.card;
    },
    card(id) {
      const c = cards.find((x) => x.id === id);
      return c ? c.card : null;
    },
    // Where the first card will appear: the pointer waits there while the answer is prepared.
    homePoint() {
      const { m, main, H } = metrics();
      return { x: m + main * 0.5, y: Math.min(H * 0.3, m + 10 * rem()) };
    },
    // Room for a picture inside a card: its body width, and a height cap for its role.
    pictureRoom(card) {
      const M = metrics();
      const { H, main, side, pad } = M;
      const first = !cards.length || cards[0].card === card;
      if (cards.find((c) => c.card === card)?.bare) {
        const width = bareWidth(M);
        return { width, maxHeight: Math.round(Math.min(width * 0.9, H * 0.62)), tallHeight: Math.round(H * 0.7) };
      }
      const width = (first ? main : side) - pad;
      return {
        width,
        maxHeight: Math.round(Math.min(width * 0.52, H * (first ? 0.34 : 0.27))),
        // A tall subject (a rocket) stands about as tall as the card can be.
        tallHeight: Math.round(H * (first ? 0.64 : 0.44)),
        // A figure the answer explains (a model's architecture) stands as tall as the screen allows
        // under the card's title and above its step buttons (the pills find room beside it), and its
        // card may widen to about 46% of the screen.
        // (Title strip, padding, a two-line title and the step buttons take about 10.8 rem.)
        figureHeight: Math.round(first ? Math.min(H * 0.84, H - M.m * 2 - M.r * 10.8) : H * 0.5),
        figureWidth: Math.round((first ? figureCap(M) : side) - pad),
      };
    },
    // Everything on the stage, as screen rectangles (for placing the pills clear of it).
    get rects() {
      return [...cards.map((c) => { const o = c.over || { l: 0, t: 0, r: 0, b: 0 }; return { x: c.tx - o.l, y: c.ty - o.t, w: c.tw + o.l + o.r, h: c.th + o.t + o.b, card: true }; }), ...photos.filter((p) => p.shown !== false).map((p) => ({ x: p.tx, y: p.ty, w: p.photo.root.offsetWidth, h: p.th, photo: true }))];
    },
    addPhoto({ caption }) {
      if (photos.length >= MAX_PHOTOS) return null;
      const { pw, stacked, r } = metrics();
      const photo = createPhoto({ caption, width: pw, pen, stacked });
      // A second picture turns the first into the stack's back card.
      if (stacked) for (const q of photos) if (!q.stacked) { q.stacked = true; q.photo.stack(); order.push(q); }
      root.append(photo.root);
      const p = { photo, th: 0, x: 0, y: 0, r: 0, tx: 0, ty: 0, placed: false };
      photos.push(p);
      p.th = photo.root.offsetHeight;
      heights.observe(photo.root);
      p.stacked = stacked;
      movable(p, photo.root, { handle: '.photo' });
      photo.root.addEventListener('click', () => { if (p.stacked && order[0] === p) swap(); });
      // A new picture slides onto the front of the stack.
      if (stacked) order.unshift(p);
      layout();
      if (stacked) { p.x = p.tx + r * 3; p.r = 4; }
      photo.root.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) rotate(${p.r}deg)`;
      kick();
      return photo;
    },
    // A photo whose picture never came lifts away; the others close up.
    dropPhoto(photo) {
      const p = photos.find((q) => q.photo === photo);
      if (!p) return;
      heights.unobserve(photo.root);
      photo.fold().then(() => {
        const i = photos.indexOf(p);
        if (i >= 0) photos.splice(i, 1);
        requestLayout();
      });
    },
    finishTyping() {
      cards.forEach((c) => c.card.finishTyping());
      photos.forEach((p) => p.photo.finishTyping());
    },
    get empty() { return !cards.length && !photos.length; },
    clear(immediate = false) {
      cards.forEach((c) => { heights.unobserve(c.card.inner); c.card.stop(); });
      photos.forEach((p) => { heights.unobserve(p.photo.root); p.photo.stop(); });
      const leaving = [...cards.map((c) => c.card.root), ...photos.map((p) => p.photo.root)];
      cards.length = 0;
      photos.length = 0;
      order = [];
      stackPin = { x: 0, y: 0 };
      // A drag cut short by Clear leaves no grabbing cursor behind.
      document.documentElement.classList.remove('dragging', 'holding');
      planned = { cards: 1, photos: 0 };
      return Promise.all(leaving.map((node, i) => (immediate ? node.remove() : leave(node, i))));
    },
  };
}
