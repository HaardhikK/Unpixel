import { reducedMotion } from '../motion.js';

const PAUSES = { ',': 90, ';': 120, ':': 140, '.': 170, '!': 170, '?': 170, '—': 140, '–': 90 };

// Lay the whole text out at once with invisible letters, so line breaks never move, then set it
// letter by letter with the pen at the caret.
export function typeText(target, text, { cps = 32, pen = null, delay = 0 } = {}) {
  target.setAttribute('aria-label', text);
  const chars = [];
  for (const token of text.split(/(\s+)/)) {
    if (!token) continue;
    if (/^\s+$/.test(token)) { target.appendChild(document.createTextNode(' ')); continue; }
    const word = document.createElement('span');
    word.className = 'word';
    word.setAttribute('aria-hidden', 'true');
    for (const c of token) {
      const ch = document.createElement('span');
      ch.className = 'ch';
      ch.textContent = c;
      word.appendChild(ch);
      chars.push(ch);
    }
    target.appendChild(word);
  }

  const times = [];
  let t = delay;
  for (const ch of chars) {
    times.push(t);
    t += 1000 / cps + (PAUSES[ch.textContent] || 0);
  }

  let shown = 0, raf = 0, stopFollow = null, resolve;
  const done = new Promise((r) => { resolve = r; });

  const caret = () => {
    const ch = chars[Math.max(0, shown - 1)];
    if (!ch || !ch.isConnected) return null;
    const r = ch.getBoundingClientRect();
    // The foot of the caret, on the baseline just after the last letter set.
    return { x: shown ? r.right : r.left, y: r.bottom - r.height * 0.2 };
  };

  function finish() {
    cancelAnimationFrame(raf);
    for (; shown < chars.length; shown++) chars[shown].classList.add('on');
    // (With reduced motion the text comes at once and the face jumps straight past it.)
    if (stopFollow || (pen && reducedMotion() && chars.length)) {
      stopFollow?.();
      // The pen rests just past the last letter, clear of the words.
      const end = caret();
      if (end) pen.moveTo(end.x + 12, end.y - 12);
    }
    stopFollow = null;
    resolve();
  }

  if (reducedMotion() || !chars.length) {
    finish();
    return { done, finish };
  }

  const start = performance.now();
  if (pen) {
    const first = caret();
    if (first) pen.moveTo(first.x, first.y);
  }
  const tick = (now) => {
    const elapsed = now - start;
    if (pen && !stopFollow && elapsed >= delay) stopFollow = pen.follow(caret);
    while (shown < chars.length && times[shown] <= elapsed) chars[shown++].classList.add('on');
    if (shown >= chars.length) finish();
    else raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return { done, finish };
}
