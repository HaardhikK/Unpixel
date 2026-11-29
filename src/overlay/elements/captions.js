import { el, rem } from '../motion.js';
import { edge } from './edge.js';

const GAP = 10;
const LINES = 2;
// Words show a moment before they are heard, like the visuals.
const LEAD_S = 0.05;
const SWAP_MS = 320;
const MOVE_MS = 200;
// A new place must hold this long before the strip moves there (a card that is still arriving).
const SETTLE_MS = 220;
const AVOID = '.stage .card, .stage .photo, .status-wrap .status, .pills .pill, .part-card';

const split = (say) => String(say || '').trim().split(/\s+/).filter(Boolean);
// A card's sheet may stand taller than the card while its height catches up with its content.
function bounds(node) {
  const a = node.getBoundingClientRect();
  const sheet = node.querySelector(':scope > .sheet');
  if (!sheet) return a;
  const b = sheet.getBoundingClientRect();
  return { left: a.left, right: a.right, top: a.top, width: a.width, height: Math.max(a.bottom, b.bottom) - a.top, bottom: Math.max(a.bottom, b.bottom) };
}
const overlaps = (a, b) => a.x < b.right && a.x + a.w > b.left && a.y < b.bottom && a.y + a.h > b.top;

// When each word of a sentence is heard: the times the speech service gave, and between them (or
// without them) the sentence's time spread over its words by their length in characters.
function wordTimes(words, known, start, end) {
  const pos = [];
  let total = 0;
  for (const w of words) { pos.push(total); total += w.length + 1; }
  const anchors = [[0, start]];
  words.forEach((_, k) => {
    const at = known?.get(k);
    if (Number.isFinite(at) && at >= anchors.at(-1)[1]) anchors.push([pos[k], at]);
  });
  const [lastPos, lastAt] = anchors.at(-1);
  anchors.push([total, Math.max(end, lastAt + (total - lastPos) / 15)]);
  return words.map((_, k) => {
    const at = known?.get(k);
    if (Number.isFinite(at)) return at;
    const j = anchors.findIndex(([p]) => p > pos[k]);
    const [p0, t0] = anchors[j - 1], [p1, t1] = anchors[j];
    return t0 + ((pos[k] - p0) / (p1 - p0)) * (t1 - t0);
  });
}

// The sentence being spoken, revealed word by word on the speech clock, in a paper strip docked
// under the card it belongs to (or at the bottom centre when there is no room there). A new sentence
// crossfades in; a long one scrolls up a line at a time, never more than two lines in view.
export function createCaptions(root) {
  const box = el('div', 'captions');
  const view = el('div', 'cap-view');
  box.append(view);
  root.append(box);
  edge(box, { r: 12, key: 'captions' });

  const heard = new Map();
  let line = null;
  let anchor = null;
  let moving = 0;
  let wanted = null, wantedSince = 0;
  let visible = false;
  let doneTimer = 0;

  const lineHeight = () => parseFloat(getComputedStyle(view).lineHeight) || rem() * 1.4;

  function build(key, say) {
    const node = el('div', 'cap-line');
    const text = el('div', 'cap-text');
    const spans = split(say).map((w) => el('span', 'cap-w', w));
    spans.forEach((s, i) => { if (i) text.append(' '); text.append(s); });
    node.append(text);
    view.append(node);
    if (line) {
      const old = line.node;
      old.classList.add('out');
      setTimeout(() => old.remove(), SWAP_MS);
    }
    line = { key, node, text, spans, words: split(say), lit: 0, shift: 0, rows: 1 };
    measure();
  }

  function measure() {
    if (!line) return;
    const lh = lineHeight();
    // As tall as the words heard so far need (one line until the sentence reaches a second).
    const last = line.spans[Math.max(0, line.lit - 1)] || line.spans.at(-1);
    line.rows = last ? Math.min(LINES, Math.round(last.offsetTop / lh) + 1) : 1;
    const height = (line.rows * lh).toFixed(1) + 'px';
    if (view.style.height !== height) view.style.height = height;
  }

  function scroll() {
    const lh = lineHeight();
    const current = line.spans[Math.max(0, line.lit - 1)];
    const row = current ? Math.round(current.offsetTop / lh) : 0;
    const shift = Math.max(0, row - (LINES - 1)) * lh;
    if (shift !== line.shift) {
      line.shift = shift;
      line.text.style.transform = `translateY(${-shift}px)`;
    }
  }

  function room(card) {
    const W = innerWidth, H = innerHeight, r = rem();
    const m = Math.max(16, Math.round(r * 1.6));
    const h = box.offsetHeight;
    const others = [...document.querySelectorAll(AVOID)]
      .filter((n) => n !== card && getComputedStyle(n).opacity !== '0')
      .map(bounds)
      .filter((b) => b.width && b.height);
    const clear = (c) => c.y >= 0 && c.y + c.h <= H - 8 && !others.some((b) => overlaps(c, b));
    const c = card && bounds(card);
    const w = Math.round(c ? c.width : Math.min(W * 0.44, 36 * r));
    const below = c && { mode: card, x: c.left, y: c.bottom + GAP, w, h };
    if (below && clear(below)) return below;
    // Along the bottom: centred, else whichever corner is free of cards.
    const y = H - m - h;
    const spots = [(W - w) / 2, m, W - m - w].map((x) => ({ mode: 'bottom', x, y, w, h }));
    return spots.find(clear) || spots[0];
  }

  function place(card) {
    const at = room(card);
    const go = (to = at) => {
      box.style.width = to.w + 'px';
      box.style.transform = `translate3d(${to.x.toFixed(1)}px, ${to.y.toFixed(1)}px, 0)`;
    };
    if (!visible) { anchor = at.mode; go(); return; }
    if (moving) return;
    if (at.mode === anchor) { wanted = null; box.classList.remove('moving'); go(); return; }
    const t = performance.now();
    if (at.mode !== wanted) { wanted = at.mode; wantedSince = t; }
    if (t - wantedSince < SETTLE_MS) {
      // Meanwhile it stays with its card if that still has room; if not (the card grew under it), it
      // fades at once rather than covering the card.
      const there = anchor !== 'bottom' && anchor && anchor.isConnected && room(anchor);
      if (there && there.mode === anchor) go(there);
      else box.classList.add('moving');
      return;
    }
    wanted = null;
    // Somewhere else: fade out, move, fade back in; never a slide across the cards.
    box.classList.add('moving');
    moving = setTimeout(() => {
      moving = 0;
      const now = room(card);
      anchor = now.mode;
      go(now);
      box.classList.remove('moving');
    }, MOVE_MS);
  }

  function show() {
    clearTimeout(doneTimer);
    if (visible) return;
    visible = true;
    box.classList.add('on');
  }

  function hide() {
    visible = false;
    box.classList.remove('on');
  }

  return {
    // Word times from the speech service: `list` is [{ k, at }], k the word's place in the sentence.
    words(index, list) {
      if (!Number.isInteger(index) || index < 0 || !Array.isArray(list)) return;
      if (!heard.has(index)) heard.set(index, new Map());
      for (const { k, at } of list) if (Number.isInteger(k) && k >= 0 && Number.isFinite(at)) heard.get(index).set(k, at);
    },
    // Each frame while the answer plays: the sentence that has started, when it started and about
    // when it ends, and the card it belongs to.
    update(now, { index, say, start, end, card }) {
      if (typeof say !== 'string' || !say.trim()) return;
      const key = index + '|' + say;
      if (!line || line.key !== key) build(key, say);
      const times = wordTimes(line.words, heard.get(index), start, end);
      let lit = 0;
      while (lit < times.length && times[lit] <= now + LEAD_S) lit++;
      lit = Math.min(line.spans.length, Math.max(lit, 1));
      for (let k = line.lit; k < lit; k++) line.spans[k].classList.add('on');
      line.lit = Math.max(line.lit, lit);
      place(card || null);
      measure();
      scroll();
      show();
    },
    // The speech is over: the last sentence stays a moment, then the strip fades.
    done() {
      clearTimeout(doneTimer);
      doneTimer = setTimeout(hide, 700);
    },
    // A new question, Clear or an interrupt.
    reset() {
      clearTimeout(doneTimer);
      clearTimeout(moving);
      moving = 0;
      wanted = null;
      heard.clear();
      hide();
      const old = line?.node;
      line = null;
      if (old) { old.classList.add('out'); setTimeout(() => old.remove(), SWAP_MS); }
    },
  };
}
