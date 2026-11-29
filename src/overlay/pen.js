import { reducedMotion, whenDone } from './motion.js';

const SIZE = 24;
// The face rests just right of the point it is working on, a little above the baseline.
const BESIDE = { x: 7 + SIZE / 2, y: -SIZE / 2 + 2 };
const JUMP_PX = 24;
// Main reads the desktop's brightness from the top 9 px of the screen's centre: nothing of ours goes there.
const REST_TOP = 13;
const IN_PILL = 0.84;
const LOOK_X = 0.13;
const LOOK_Y = 0.09;

// Sine ease-in-out: its top speed is pi/2 times the average, so a glide's length sets its time.
const easeInOut = (t) => (1 - Math.cos(Math.PI * t)) / 2;
const TOP_SPEED = 0.9;
const MAX_STEP_PX = 20;
const IDLE_MS = 2000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// Where the face waits by a card: fully outside its top-right corner (8 px clear), else just above it.
export function outsideCorner(r) {
  const x = r.right + 8 + SIZE / 2;
  if (x <= innerWidth - SIZE / 2 - 4) return { x, y: r.top + SIZE / 2 };
  return { x: r.right - SIZE / 2, y: Math.max(SIZE / 2 + 2, r.top - 8 - SIZE / 2) };
}

// The companion: a small dark rounded face with two cream eyes. Idle, it rests at the top centre and
// only its eyes follow the cursor. Listening and thinking, it sits at the left end of the status pill
// (eyes wide with the voice; glancing about while thinking). Speaking, it is the pen: it glides to
// whatever is being written or drawn, rests just beside it and looks at it. Every jump is an eased
// glide of 250–450 ms with a slight lean into the travel; small moves (the caret advancing) are smoothed.
// Resting at the top centre it is also a button: a click opens the notebook (`onOpen`).
export function createPen(root, { onOpen = null } = {}) {
  root.innerHTML = '<div class="face-body"><i class="face-eye"></i><i class="face-eye"></i></div>';
  const body = root.firstChild;
  const eyes = [...body.children];
  let dark = false;
  let press = null, pressedAt = 0;
  root.addEventListener('pointerdown', (e) => { press = { x: e.clientX, y: e.clientY }; pressedAt = performance.now(); });
  root.addEventListener('click', (e) => {
    const quick = performance.now() - pressedAt < 400;
    const still = press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4;
    press = null;
    if (!root.classList.contains('resting') || !quick || !still) return;
    pressed();
    onOpen?.();
  });

  // Pressed: it squeezes in with its eyes shut a moment, then springs back as a soft ring spreads.
  function pressed() {
    if (reducedMotion()) return;
    body.animate([{ scale: '1' }, { scale: '.94', offset: 0.35 }, { scale: '1.03', offset: 0.7 }, { scale: '1' }], { duration: 340, easing: 'cubic-bezier(.3, .7, .3, 1)' });
    blinkAt = performance.now();
    const ring = document.createElement('i');
    ring.className = 'face-ring';
    root.append(ring);
    whenDone(ring.animate([{ scale: '1', opacity: 0.45 }, { scale: '1.3', opacity: 0 }], { duration: 340, delay: 110, easing: 'cubic-bezier(.2, .7, .2, 1)', fill: 'both' }), () => ring.remove());
  }
  let mode = 'idle';
  let cursor = null, target = null, follower = null, perch = null;
  let home = () => null;
  let level = 0;
  const pos = { x: 0, y: 0, placed: false };
  const look = { x: 0, y: 0 };
  let glide = null, lastGoal = null, lean = 0, scale = 1;
  let last = performance.now();
  let blinkAt = performance.now() + 2500, glanceAt = 0, glance = { x: 0, y: -1 };

  const pill = () => document.querySelector('.status');

  // Speaking, it rests only beside what is being written, or at the top-right corner of the card it is
  // working on: after 2 s with nothing new to do, or whenever it has come to rest on the captions, the
  // pills, a picture beside the cards or a part note.
  let checkAt = 0, workedAt = performance.now(), cornerPerch = null;
  // (Words count too: text that moved under a face resting where it was written.)
  const AWAY = '.captions.on, .pills .pill, .stage .photo, .part-card.on, .stage .word';
  function corner() {
    const cards = [...document.querySelectorAll('#stage .card:not(.bare)')].map((n) => n.getBoundingClientRect()).filter((r) => r.width);
    if (!cards.length) return null;
    const near = cards.reduce((a, r) => (Math.hypot(r.right - pos.x, r.top - pos.y) < Math.hypot(a.right - pos.x, a.top - pos.y) ? r : a));
    return outsideCorner(near);
  }
  function aside(now, at) {
    checkAt = now + 250;
    if (Math.hypot(at.x - pos.x, at.y - pos.y) > 2) return;
    const me = { left: pos.x - SIZE / 2, right: pos.x + SIZE / 2, top: pos.y - SIZE / 2, bottom: pos.y + SIZE / 2 };
    const onSomething = [...document.querySelectorAll(AWAY)].some((n) => {
      const r = n.getBoundingClientRect();
      return r.width && me.left < r.right && me.right > r.left && me.top < r.bottom && me.bottom > r.top && parseFloat(getComputedStyle(n).opacity) > 0.05;
    });
    const idle = now - workedAt > IDLE_MS;
    if (!onSomething && !idle) return;
    if (cornerPerch && perch === cornerPerch) return;
    const c = corner();
    if (!c) return;
    cornerPerch = perch = { at: c, see: null };
    target = null;
  }

  // Where the face sits, and what it looks at.
  function spot() {
    if (mode === 'speaking') {
      if (perch && !follower) return { at: perch.at, see: perch.see, size: 1 };
      if (follower) {
        // A follow whose element is gone (removed, never shown) lets go at once.
        const p = follower();
        if (p) target = p;
        else follower = null;
      }
      if (target) return { at: { x: target.x + BESIDE.x, y: target.y + BESIDE.y }, see: target, size: 1 };
      const h = home();
      return { at: h || { x: innerWidth / 2, y: 26 }, see: null, size: 1 };
    }
    const r = pill()?.getBoundingClientRect();
    // Resting, it stays clear of the strip at the very top centre where main samples the desktop.
    const top = { x: innerWidth / 2, y: Math.max(REST_TOP + SIZE / 2, r && r.height ? r.top + r.height / 2 : 0) };
    if ((mode === 'listening' || mode === 'thinking') && r && r.width) {
      // It waits just outside the pill's left end until the slot there has opened, never over the label.
      const open = parseFloat(getComputedStyle(pill()).paddingLeft) >= SIZE * IN_PILL + 8;
      const x = open ? r.left + SIZE * IN_PILL / 2 + 6 : r.left - SIZE / 2 - 6;
      return { at: { x, y: r.top + r.height / 2 }, see: mode === 'listening' ? cursor : null, size: IN_PILL };
    }
    return { at: top, see: cursor, size: 1 };
  }

  const onControl = () => {
    const me = root.getBoundingClientRect();
    return [...document.querySelectorAll('.pills .pill, .typing .hit, .part-card.on')].some((n) => {
      const r = n.getBoundingClientRect();
      return r.width && me.left < r.right + 6 && me.right > r.left - 6 && me.top < r.bottom + 6 && me.bottom > r.top - 6;
    });
  };

  function frame(now) {
    const dt = Math.min(1 / 30, (now - last) / 1000);
    last = now;
    const quick = reducedMotion();
    const { at, see, size } = spot();
    if (!pos.placed) {
      Object.assign(pos, { x: at.x, y: at.y, placed: true });
    } else if (quick) {
      Object.assign(pos, at);
      glide = null;
    } else if (lastGoal && Math.hypot(at.x - lastGoal.x, at.y - lastGoal.y) > JUMP_PX) {
      const dist = Math.hypot(at.x - pos.x, at.y - pos.y);
      glide = { fx: pos.x, fy: pos.y, t0: now, ms: clamp((Math.PI / 2) * dist / TOP_SPEED, 250, 1400) };
    }
    const was = pos.x, wasY = pos.y;
    if (glide) {
      const t = Math.min(1, (now - glide.t0) / glide.ms);
      const k = easeInOut(t);
      pos.x = glide.fx + (at.x - glide.fx) * k;
      pos.y = glide.fy + (at.y - glide.fy) * k;
      if (t >= 1) glide = null;
    } else if (mode === 'listening' || mode === 'thinking') {
      // Seated in the pill, it moves with the pill's edge exactly, so the label never runs under it.
      pos.x = at.x;
      pos.y = at.y;
    } else if (!quick) {
      const a = 1 - Math.exp(-dt * (mode === 'speaking' ? 22 : 12));
      pos.x += (at.x - pos.x) * a;
      pos.y += (at.y - pos.y) * a;
    }
    // Never more than about 20 px in one frame (scaled for a late frame), however far it has to go.
    const step = Math.hypot(pos.x - was, pos.y - wasY), most = MAX_STEP_PX * Math.max(1, dt * 60);
    // (A glide is already paced by its length; capping it too restarted it every frame, a stutter.)
    if (step > most && !glide && !(mode === 'listening' || mode === 'thinking') && !quick) {
      pos.x = was + ((pos.x - was) * most) / step;
      pos.y = wasY + ((pos.y - wasY) * most) / step;
    }
    lastGoal = at;
    if (mode === 'speaking' && !glide && !follower && now > checkAt) aside(now, at);    const speed = dt ? (pos.x - was) / dt : 0;
    lean += (clamp(speed * 0.006, -5, 5) - lean) * (1 - Math.exp(-dt * 10));
    scale += (size - scale) * (1 - Math.exp(-dt * 10));

    // Eyes: toward what it sees; glancing about while thinking; now and then a blink.
    let lx = 0, ly = 0;
    if (mode === 'thinking') {
      if (now > glanceAt) {
        glanceAt = now + 900 + Math.random() * 900;
        glance = { x: [-1, 1, 0.4, -0.6][Math.floor(Math.random() * 4)], y: Math.random() < 0.6 ? -0.8 : 0.3 };
      }
      lx = glance.x; ly = glance.y;
    } else if (see) {
      const dx = see.x - pos.x, dy = see.y - pos.y, d = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, d / 60);
      lx = (dx / d) * reach; ly = (dy / d) * reach;
    }
    const ease = 1 - Math.exp(-dt * (mode === 'thinking' ? 7 : 14));
    look.x += (lx - look.x) * ease;
    look.y += (ly - look.y) * ease;
    if (now > blinkAt + 130) blinkAt = now + 2600 + Math.random() * 3400;
    const shut = now > blinkAt ? 0.12 : 1;
    const wide = mode === 'listening' ? 1.12 + level * 0.35 : 1;
    const shift = `translate(${(look.x * LOOK_X * SIZE).toFixed(2)}px, ${(look.y * LOOK_Y * SIZE).toFixed(2)}px)`;
    for (const e of eyes) e.style.transform = `${shift} scaleY(${(shut * wide).toFixed(3)})`;

    root.style.transform = `translate3d(${(pos.x - SIZE / 2).toFixed(2)}px, ${(pos.y - SIZE / 2).toFixed(2)}px, 0) rotate(${quick ? 0 : lean.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    root.classList.add('shown');
    // Parked and idle, it can be clicked; working, it is never in the way.
    // Only with nothing else on screen: over an answer it never takes a click meant for a control.
    const resting = mode === 'idle' && !glide && Math.hypot(at.x - pos.x, at.y - pos.y) < 1 && !document.querySelector('#stage > *') && !onControl();
    if (resting !== root.classList.contains('resting')) {
      root.classList.toggle('resting', resting);
      root.classList.toggle('hit', resting);
    }
    // Light on a dark desktop; always the dark tile while it works over our white cards.
    const light = dark && mode !== 'speaking';
    if (light !== (root.dataset.skin === 'light')) root.dataset.skin = light ? 'light' : 'dark';
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    setMode(next) {
      if (next === mode) return;
      mode = next;
      follower = null;
      perch = null;
      if (next !== 'speaking') target = null;
      root.dataset.mode = next;
    },
    setCursor(x, y) { cursor = { x, y }; },
    // The press animation on its own (main announces the notebook); skipped if a click just pressed it.
    press() { if (performance.now() - pressedAt > 600) pressed(); },
    // Whether the desktop behind its resting spot is dark (from main).
    setBackdrop(isDark) { dark = !!isDark; },
    // Voice level 0..1 while listening: the eyes open wider with it.
    setLevel(v) { level = clamp(v, 0, 1); },
    // Where the answer will appear: the face waits there before the first thing is written.
    setHome(fn) { home = fn; },
    moveTo(x, y) { follower = null; perch = null; target = { x, y }; workedAt = performance.now(); },
    // Sit exactly at `at` (centre of the face) looking at `see`: beside a drawing, never on it.
    // Returns a token; `isAt(token)` says whether nothing has moved it since.
    // While it is following words being written, the writing keeps it: one mover at a time.
    restAt(at, see = null) {
      if (follower) return { at, see };
      perch = { at, see };
      workedAt = performance.now();
      return perch;
    },
    isAt(token) { return !!token && perch === token && !follower; },
    // Track a moving point (a caret, the tip of a stroke). The returned function stops only this follow.
    follow(fn) {
      perch = null;
      follower = fn;
      workedAt = performance.now();
      return () => { if (follower === fn) follower = null; };
    },
    // The face's own box, so nothing else is placed on it.
    get rect() { const r = root.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; },
  };
}
