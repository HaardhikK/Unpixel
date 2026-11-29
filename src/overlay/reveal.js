import { EASE_OUT, reducedMotion } from './motion.js';
import { buildSteps, leavesOf, score } from './steps.js';

const GHOST = 0.09;
const GHOST_MS = 500;
// Longest an item may take to ink in. Items waiting behind it get less, so a backlog catches up one
// item at a time without ever bunching up.
const STEP_MS = 600;
const HURRY_MS = 420;
const CATCH_UP_MS = 300;

// Charts, diagrams and maps. On its own sentence the picture comes in as a faint ghost of all its
// shapes (no words), so the card has its composition; each item then inks in to full strength on the
// sentence that names it, its words with it. Parts named in `quiet` are never picked out by name.
// With `complete` the picture is simply left as it is, finished.
export function createReveal(svg, { pen = null, labels = [], quiet = [], complete = false } = {}) {
  if (complete) return { reveal() {}, revealAll() {}, stop() {} };
  const { steps } = buildSteps(svg, labels);
  for (const s of steps) s.quiet = quiet.includes(s.name);
  const leavesOfStep = (s) => leavesOf([...s.nodes, ...s.labels.flatMap((l) => [...l.leaders, ...l.dots, ...l.texts])]);
  const full = new Map();
  for (const n of steps.flatMap(leavesOfStep)) {
    full.set(n, +getComputedStyle(n).opacity);
    n.style.opacity = '0';
  }
  const ghost = new Map();

  const running = new Set();
  const timers = new Set();
  const pending = [];
  let ghosted = false, busy = false, stopped = false, unfollow = null;

  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); };
  const wait = (ms) => new Promise((resolve) => later(resolve, ms));
  const track = (a) => { running.add(a); a.finished.catch(() => {}).then(() => running.delete(a)); return a; };

  // The ground a picture stands on (land and borders, an axis, loose framing) comes in whole with it.
  const ground = (s) => ['land', 'borders', 'base'].includes(s.name) || s.nodes.every((n) => /axis|grid/.test(n.dataset.role || ''));

  function showGhost() {
    ghosted = true;
    for (const s of steps.filter(ground)) {
      s.shown = true;
      for (const n of leavesOfStep(s)) {
        n.style.opacity = String(full.get(n));
        track(n.animate([{ opacity: 0 }, { opacity: full.get(n) }], { duration: reducedMotion() ? 160 : GHOST_MS, easing: 'ease-out' }));
      }
    }
    for (const n of steps.filter((s) => !ground(s)).flatMap((s) => leavesOf(s.nodes))) {
      if (n.localName === 'text') continue;
      const to = full.get(n) * GHOST;
      ghost.set(n, to);
      n.style.opacity = String(to);
      track(n.animate([{ opacity: 0 }, { opacity: to }], { duration: reducedMotion() ? 160 : GHOST_MS, easing: 'ease-out' }));
    }
    return wait(reducedMotion() ? 160 : GHOST_MS);
  }

  function ink(step, budget) {
    step.shown = true;
    const leaves = leavesOfStep(step);
    const each = reducedMotion() ? 160 : Math.min(budget, 420);
    const stagger = leaves.length > 1 ? Math.min(30, (budget - each) / leaves.length) : 0;
    leaves.forEach((n, i) => {
      const to = full.get(n);
      n.style.opacity = String(to);
      track(n.animate([{ opacity: ghost.get(n) || 0 }, { opacity: to }], { duration: each, delay: Math.max(0, i * stagger), easing: EASE_OUT, fill: 'backwards' }));
    });
    if (pen) {
      if (unfollow) unfollow();
      unfollow = pen.follow(besideOf(leaves));
      later(() => { if (unfollow) unfollow(); unfollow = null; }, budget);
    }
    return wait(budget);
  }

  // Beside an item: just off its top-right corner, clear of its words.
  const besideOf = (nodes) => () => {
    const boxes = nodes.map((n) => n.getBoundingClientRect()).filter((r) => r.width || r.height);
    if (!boxes.length) return null;
    return { x: Math.max(...boxes.map((r) => r.right)) + 12, y: Math.min(...boxes.map((r) => r.top)) };
  };

  const hidden = () => steps.filter((s) => !s.shown);

  function pick(match) {
    const open = hidden();
    if (!open.length) return null;
    let best = null, top = 0;
    for (const s of open) {
      const v = s.quiet ? 0 : score(s, match);
      if (v > top) { top = v; best = s; }
    }
    const step = top >= 25 ? best : open[0];
    step.shown = true;
    return step;
  }

  async function pump() {
    if (busy || stopped || !pending.length) return;
    busy = true;
    const job = pending.shift();
    if (!ghosted) await showGhost();
    if (job === 'all') {
      const open = hidden();
      const gap = open.length > 1 ? Math.min(140, 1600 / open.length) : 0;
      await Promise.all(open.map((s, i) => wait(i * gap).then(() => (stopped ? null : ink(s, 480)))));
    } else if (job !== null) {
      const step = pick(job);
      if (step) await ink(step, pending.length > 1 ? CATCH_UP_MS : pending.length ? HURRY_MS : STEP_MS);
    }
    busy = false;
    pump();
  }

  return {
    // No words: the ghost of the whole picture. Words: the item they name, else the next one.
    reveal(match) {
      pending.push(match ?? null);
      pump();
    },
    // Everything still faint inks in together, gently.
    revealAll() {
      pending.push('all');
      pump();
    },
    // Everything already moving lands at its end state; nothing further starts.
    stop() {
      stopped = true;
      pending.length = 0;
      timers.forEach(clearTimeout);
      timers.clear();
      if (unfollow) unfollow();
      unfollow = null;
      for (const a of [...running]) a.finish();
    },
  };
}
