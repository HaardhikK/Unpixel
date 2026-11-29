import { el } from './dom.js';
import { createPicture } from '../overlay/elements/picture.js';
import { sound } from '../overlay/sound.js';
import { annotation, cross, inkButton, loop, path, roughRect, sketch, stroke, svg, tick } from './sketch.js';

// A short recap game on the learner's own drawings: six questions that take turns between naming a
// highlighted part ("name it") and finding a named part on the picture ("find it"). Only vector
// drawings with named parts can do this. No timers, no scores kept; Esc leaves.
const ROUND = 6;
// With a single drawing to ask about, a shorter round from that one picture.
const SHORT_ROUND = 4;
export const roundLength = (pool) => (pool.length >= 2 ? ROUND : Math.min(SHORT_ROUND, pool[0]?.names.length ?? 0));
const WORDS = { 4: "four", 5: "five", 6: "six" };
const MIN_NAMES = 4;
const RECENT = 6;
const NEXT_AFTER_RIGHT_MS = 1600;
const TALLY = 11;
let rounds = 0;
const PARTS = '[data-component-id][data-name], [data-part][data-name]';
const IMAGE = /^data:image\/png;base64,|^[\w./-]+\.(png|webp)$/;
// Names that say nothing about the thing: never asked, never offered as an answer.
const GENERIC = new Set(['pipe', 'pipes', 'casing', 'connection arrow', 'arrow', 'line', 'lines', 'body', 'part', 'parts',
  'component', 'shape', 'detail', 'frame', 'base', 'cover', 'outline', 'background', 'paper', 'label', 'shadow',
  'highlight', 'handle', 'panel', 'surface', 'edge', 'object', 'structure', 'section', 'piece', 'element', 'group',
  'unknown', 'misc', 'other']);
// A word that marks a drawing aid rather than a part ("casing cutaway edge", "cowling interior").
const AID = /\b(edge|cutaway|interior|exterior|outline|shading|highlight|shadow|background|handle)\b/;

const still = matchMedia('(prefers-reduced-motion: reduce)');
const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const letters = (s) => (s.match(/\p{L}/gu) ?? []).length;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// A drawing's part names that can be trusted in a question: deduplicated, not generic, readable.
export function goodNames(parts) {
  const out = [];
  for (const raw of parts ?? []) {
    const n = String(raw).trim().toLowerCase().replace(/\s+/g, ' ');
    if (!n || out.includes(n) || letters(n) < 3 || GENERIC.has(n) || AID.test(n) || /\d/.test(n) || /^(part|component|shape|group|layer|path)\b/.test(n)) continue;
    out.push(n);
  }
  return out;
}

// The drawings a round can ask about, newest first, each distinct picture once.
// `meta` is main's [{ id, drawings: [{ asset, parts }] }], `notes` the list (for dates).
export function quizPool(meta, notes) {
  const when = new Map(notes.map((n) => [n.id, n.createdAt ?? '']));
  const seen = new Set();
  const pool = [];
  const byDate = [...(meta ?? [])].sort((a, b) => String(when.get(b.id) ?? '').localeCompare(String(when.get(a.id) ?? '')));
  for (const m of byDate) {
    for (const d of m.drawings ?? []) {
      const names = goodNames(d.parts);
      const key = [...names].sort().join('|');
      if (names.length < MIN_NAMES || seen.has(key)) continue;
      seen.add(key);
      pool.push({ id: m.id, asset: d.asset, names });
    }
  }
  return pool;
}

// Recent drawings first, shuffled so neighbouring questions use different pictures where possible.
function plan(pool, round) {
  const pics = shuffle(pool.slice(0, RECENT));
  return Array.from({ length: round }, (_, i) => ({ pic: pics[i % pics.length], kind: i % 2 ? 'find' : 'name' }));
}

const partsNamed = (svg, name) => [...svg.querySelectorAll(PARTS)].filter((n) => !n.closest('[data-layer]') && n.dataset.name.toLowerCase() === name);

function rectOf(nodes) {
  const rs = nodes.map((n) => n.getBoundingClientRect()).filter((r) => r.width || r.height);
  if (!rs.length) return null;
  const left = Math.min(...rs.map((r) => r.left)), top = Math.min(...rs.map((r) => r.top));
  const right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

// How much of a part can really be seen and clicked: grid points over it that land on it.
function reach(svg, name) {
  const nodes = partsNamed(svg, name);
  const box = rectOf(nodes);
  if (!box || Math.min(box.width, box.height) < 12) return 0;
  let hits = 0;
  for (const n of nodes) {
    const r = n.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    for (let gx = 1; gx <= 5; gx++) {
      for (let gy = 1; gy <= 5; gy++) {
        const hit = document.elementFromPoint(r.left + (r.width * gx) / 6, r.top + (r.height * gy) / 6)?.closest?.(PARTS);
        if (hit && hit.closest('.pic-svg') === svg && hit.dataset.name.toLowerCase() === name) hits++;
      }
    }
  }
  return hits;
}

const NS = 'http://www.w3.org/2000/svg';
const svgNode = (tag, attrs) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};
let veils = 0;

// Dims the picture a little everywhere except the given part: a white veil with the part cut out.
function veil(svg, nodes) {
  const vb = svg.viewBox.baseVal;
  const root = svg.getScreenCTM()?.inverse();
  if (!vb?.width || !root) return null;
  const area = { x: vb.x, y: vb.y, width: vb.width, height: vb.height };
  const id = `quiz-veil-${++veils}`;
  const mask = svgNode('mask', { id, maskUnits: 'userSpaceOnUse', ...area });
  mask.append(svgNode('rect', { ...area, fill: '#fff' }));
  const k = 1 / (svg.getScreenCTM().a || 1);
  for (const n of nodes) {
    const parent = n.parentNode?.getScreenCTM?.();
    if (!parent) continue;
    const t = root.multiply(parent);
    const g = svgNode('g', { transform: `matrix(${t.a} ${t.b} ${t.c} ${t.d} ${t.e} ${t.f})` });
    const copy = n.cloneNode(true);
    for (const c of [copy, ...copy.querySelectorAll('*')]) {
      for (const a of ['style', 'class', 'id', 'filter', 'mask', 'clip-path']) c.removeAttribute(a);
      if (c.localName !== 'g') {
        c.setAttribute('fill', '#000');
        c.setAttribute('stroke', '#000');
        c.setAttribute('stroke-width', String(4 * k));
      }
    }
    g.append(copy);
    mask.append(g);
  }
  const defs = svgNode('defs', {});
  defs.append(mask);
  const rect = svgNode('rect', { ...area, class: 'quiz-veil', fill: '#fff', mask: `url(#${id})`, 'pointer-events': 'none' });
  svg.append(defs, rect);
  requestAnimationFrame(() => rect.classList.add('on'));
  return rect;
}

function shake(target, unit = 1) {
  if (still.matches) return;
  const d = 4 * unit;
  target.animate([
    { translate: '0 0' }, { translate: `${-d}px 0` }, { translate: `${d}px 0` },
    { translate: `${-d * 0.6}px 0` }, { translate: `${d * 0.3}px 0` }, { translate: '0 0' },
  ], { duration: 380, easing: 'ease-in-out' });
}

// `pool` from quizPool; `load(id)` fetches a full note; `open(id)` shows a note (leaving the quiz);
// `leave()` ends the quiz.
export function quizPage({ pool, load, open, leave }) {
  const round = roundLength(pool);
  const notes = new Map();
  const noteOf = (id) => {
    if (!notes.has(id)) notes.set(id, Promise.resolve(load(id)).catch(() => null));
    return notes.get(id);
  };

  // Progress as six pencil tally marks, inked as they are answered; the fifth strikes the first four.
  const width = 4 + Math.min(round, 5) * TALLY + (round > 5 ? 8 + (round - 5) * TALLY : 0);
  const tally = svg({ class: 'quiz-tally', viewBox: `0 0 ${width} 28`, width, height: 28 });
  const ticks = Array.from({ length: round }, (_, i) => {
    const x = 4 + i * TALLY + (i >= 5 ? 8 : 0);
    return path(stroke(x, 3, x + 1, 25, { key: `tally${i}`, bow: 0.7 }), 'sk-pencil sk-light');
  });
  tally.append(...ticks);
  const intro = annotation(`${WORDS[round] ?? round} quick ones`, { cls: 'ann-quiz', box: [40, 22], from: [38, 15], to: [6, 9], bend: -0.4 });
  const close = el('button', { type: 'button', class: 'quiz-close', onclick: () => leave() }, 'close');
  const top = el('div', { class: 'quiz-top' }, el('div', { class: 'quiz-progress' }, tally, intro), close);
  const live = el('p', { class: 'quiz-live', 'aria-live': 'polite' });
  let body = el('div', { class: 'quiz-body' });
  const node = el('article', { class: 'note quiz', tabindex: '-1', 'aria-label': 'Quiz' }, top, body, live);

  let questions = [], results = [], index = 0, q = null, gone = false, finished = false, timer = 0, seq = 0;
  const asked = new Map();

  let strike = null;
  function setTicks() {
    ticks.forEach((t, i) => {
      const done = i < results.length, now = !finished && i === index && !done;
      t.setAttribute('class', done ? 'sk-pen' : now ? 'sk-pencil' : 'sk-pencil sk-light');
    });
    if (round > 5 && results.length >= 5 && !strike) {
      strike = path(stroke(0, 20, 5 * TALLY + 4, 7, { key: 'strike', bow: 1 }), 'sk-pen sk-on');
      tally.append(strike);
    }
  }

  // A pen mark drawn on inside `host`: a tick or a cross.
  function mark(host, d, cls, size) {
    const m = svg({ class: `quiz-mark ${cls}`, viewBox: `0 0 ${size} ${size}`, width: size, height: size });
    m.append(path(d, `${cls} sk-on`));
    host.append(m);
    return m;
  }

  // The old question fades out, the new one fades in once it is ready.
  async function swap(next) {
    const old = body;
    body = next;
    next.style.opacity = '0';
    if (old.isConnected) {
      if (!still.matches) await old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out', fill: 'forwards' }).finished.catch(() => {});
      old.replaceWith(next);
    } else node.insertBefore(next, live);
  }
  const fadeIn = (part) => {
    part.style.opacity = '';
    part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: still.matches ? 120 : 240, easing: 'ease-out' });
  };

  // A part not asked yet that can be seen and clicked, drawn from the clearer half; else any that can.
  function choose(svg, pic) {
    const done = asked.get(pic) ?? new Set();
    for (const names of [pic.names.filter((n) => !done.has(n)), pic.names.filter((n) => done.has(n))]) {
      const seen = names.map((n) => [n, reach(svg, n)]).filter(([, r]) => r >= 3).sort((a, b) => b[1] - a[1]);
      if (seen.length) return shuffle(seen.slice(0, Math.max(1, Math.ceil(seen.length / 2))))[0][0];
    }
    return null;
  }

  async function ask(at) {
    const mine = ++seq;
    clearTimeout(timer);
    index = at;
    setTicks();
    const plain = questions[at];
    // The planned picture first; another one if it cannot be shown or has nothing clear to ask.
    const pics = [plain.pic, ...pool.filter((p) => p !== plain.pic)];
    const prompt = el('h1', { class: 'quiz-ask' });
    const stage = el('div', { class: 'quiz-stage' });
    const answers = el('div', { class: 'quiz-answers' });
    const next = inkButton(at === round - 1 ? 'see how it went' : 'next', () => advance(), { key: 'next', cls: 'quiz-next' });
    const row = el('div', { class: 'quiz-row' }, next);
    const view = el('div', { class: 'quiz-body' }, prompt, stage, answers, row);
    const ready = swap(view);
    await ready;
    if (mine !== seq || gone) return;
    const room = clamp(innerHeight - 340, 220, 480);
    let svg = null, pic = null, name = null;
    for (const p of pics) {
      const note = await noteOf(p.id);
      if (mine !== seq || gone) return;
      const saved = note?.pictures?.find((x) => x.asset === p.asset && typeof x.svg === 'string' && x.svg);
      if (!saved) continue;
      stage.replaceChildren();
      stage.style.height = `${room}px`;
      const picture = createPicture({ kind: 'drawing', width: stage.clientWidth, maxHeight: stage.clientHeight, pen: null, complete: true, only: [] });
      stage.append(picture.root);
      await picture.setSvg(saved.svg, saved.dropLabels ?? [], IMAGE.test(saved.png ?? '') ? saved.png : null, saved.pngViewBox ?? '', null);
      if (mine !== seq || gone) return;
      svg = picture.root.querySelector('.pic-svg');
      // The stage closes round the picture, so a wide drawing does not float in white.
      stage.style.height = '';
      name = svg && choose(svg, p);
      if (name) { pic = p; break; }
    }
    if (!name) return at + 1 < round ? ask(at + 1) : end();
    if (!asked.has(pic)) asked.set(pic, new Set());
    asked.get(pic).add(name);
    q = { kind: plain.kind, pic, name, svg, stage, answers, next, answered: false, buttons: [], aim: -1, aims: null };
    const unit = 1 / (svg.getScreenCTM()?.a || 1);
    q.unit = unit;
    if (q.kind === 'name') {
      prompt.textContent = 'What is this part called?';
      stage.classList.add('still');
      partsNamed(svg, name).forEach((n) => n.classList.add('quiz-part'));
      veil(svg, partsNamed(svg, name));
      const words = name.split(' ');
      const others = shuffle(pic.names.filter((n) => n !== name && !n.includes(name) && !name.includes(n)));
      // Closer-sounding names first (sharing a word), so the choice is not given away.
      others.sort((a, b) => Number(b.split(' ').some((w) => words.includes(w))) - Number(a.split(' ').some((w) => words.includes(w))));
      const pick = others.slice(0, 3);
      for (const n of pic.names) if (pick.length < 3 && n !== name && !pick.includes(n)) pick.push(n);
      q.buttons = shuffle([name, ...pick]).map((n, i) => el('button', { type: 'button', class: 'quiz-answer', 'data-name': n, onclick: () => answer(n) },
        el('span', { class: 'quiz-key', 'aria-hidden': 'true' }, String(i + 1)), el('span', { class: 'quiz-word' }, n)));
      answers.append(...q.buttons);
      q.buttons.forEach((b, i) => sketch(b, (w, h) => roughRect(w, h, { r: 12, key: `answer${i}` }).map((d, k) => [d, k ? 'sk-pencil sk-light' : 'sk-pencil'])));
      live.textContent = 'What is the highlighted part called? Press 1 to 4.';
    } else {
      prompt.textContent = `Tap the ${name}`;
      stage.classList.add('find');
      stage.setAttribute('tabindex', '0');
      stage.setAttribute('aria-label', `Picture. Arrow keys move between parts, Enter picks one. Find the ${name}.`);
      stage.addEventListener('click', (e) => {
        e.stopPropagation();
        if (q?.stage !== stage || q.answered) return;
        const part = svg.querySelector('.lit-part') || e.target.closest?.(PARTS);
        const quiet = (svg.dataset.quiet || '').split('|');
        if (!part || part.closest('[data-layer]') || quiet.includes(part.dataset.name.toLowerCase())) return;
        answer(part.dataset.name.toLowerCase());
      });
      live.textContent = `Find the ${name} on the picture.`;
    }
    fadeIn(view);
    node.focus({ preventScroll: true });
    noteOf(questions[at + 1]?.pic.id ?? pool[0].id);
  }

  // Every named part the keyboard can step through, left to right.
  function aims() {
    if (q.aims) return q.aims;
    const quiet = (q.svg.dataset.quiet || '').split('|');
    const names = [...new Set([...q.svg.querySelectorAll(PARTS)].filter((n) => !n.closest('[data-layer]')).map((n) => n.dataset.name.toLowerCase()))]
      .filter((n) => !quiet.includes(n) && reach(q.svg, n) > 0);
    const centre = (n) => { const r = rectOf(partsNamed(q.svg, n)); return r.left + r.width / 2 + (r.top + r.height / 2) / 1e4; };
    q.aims = names.sort((a, b) => centre(a) - centre(b));
    return q.aims;
  }
  function aim(step) {
    const list = aims();
    if (!list.length) return;
    q.svg.querySelectorAll('.quiz-aim').forEach((n) => n.classList.remove('quiz-aim'));
    q.aim = (q.aim + step + list.length) % list.length;
    partsNamed(q.svg, list[q.aim]).forEach((n) => n.classList.add('quiz-aim'));
  }

  // The part's name written beside it, inside the picture's area.
  function writeName(nodes, text) {
    // Beside the largest piece, so a part made of scattered pieces is named where it is clearest.
    const area = (n) => { const b = n.getBoundingClientRect(); return b.width * b.height; };
    const r = rectOf(nodes.length ? [nodes.reduce((a, b) => (area(b) > area(a) ? b : a))] : []);
    if (!r) return;
    const s = q.stage.getBoundingClientRect();
    const tag = el('span', { class: 'quiz-label' }, text);
    q.stage.append(tag);
    const w = tag.offsetWidth, h = tag.offsetHeight, gap = 10;
    const cy = r.top + r.height / 2 - s.top - h / 2;
    let x = r.right - s.left + gap, y = cy;
    if (x + w > s.width) x = r.left - s.left - gap - w;
    if (x < 0) {
      x = r.left + r.width / 2 - s.left - w / 2;
      y = r.top - s.top - gap - h;
      if (y < 0) y = r.bottom - s.top + gap;
    }
    tag.style.left = `${clamp(x, 0, Math.max(0, s.width - w))}px`;
    tag.style.top = `${clamp(y, 0, Math.max(0, s.height - h))}px`;
    tag.animate(still.matches
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0.4, clipPath: 'inset(0 100% 0 0 round 8px)' }, { opacity: 1, clipPath: 'inset(0 0 0 0 round 8px)' }],
    { duration: still.matches ? 150 : 520, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' });
    return tag;
  }

  function answer(choice) {
    if (!q || q.answered) return;
    q.answered = true;
    // Next may be pressed before the delayed marks land; they belong to this question only.
    const current = q;
    const right = choice === q.name;
    intro.classList.add('gone');
    results.push({ right, name: q.name, id: q.pic.id });
    setTicks();
    q.svg.querySelectorAll('.quiz-aim, .lit-part').forEach((n) => n.classList.remove('quiz-aim', 'lit-part'));
    q.stage.classList.add('answered');
    const target = partsNamed(q.svg, q.name);
    const reveal = () => {
      if (right) target.forEach((n) => { n.classList.remove('quiz-part'); n.classList.add('quiz-right'); });
      else target.forEach((n) => n.classList.add('quiz-part'));
      if (q.kind === 'find') veil(q.svg, target);
      const tag = writeName(target, q.name);
      if (right && tag) mark(tag, tick(18, { key: q.name }), 'sk-right', 18);
    };
    if (q.kind === 'name') {
      q.buttons.forEach((b) => { b.disabled = true; });
      const chosen = q.buttons.find((b) => b.dataset.name === choice);
      const correct = q.buttons.find((b) => b.dataset.name === q.name);
      if (right) {
        correct.classList.add('right');
        mark(correct, tick(20, { key: q.name }), 'sk-right', 20);
      } else {
        chosen.classList.add('wrong');
        mark(chosen, cross(16, { key: choice }), 'sk-wrong', 16);
        shake(chosen);
        // The right one gets the quiz's only pen underline.
        setTimeout(() => {
          if (q !== current) return;
          correct.classList.add('right');
          sketch(correct.querySelector('.quiz-word'), (w, h) => [[stroke(-1, h + 1, w + 2, h + 0.5, { key: q.name, bow: 1 }), 'sk-pen sk-on']]);
        }, still.matches ? 0 : 380);
      }
    } else if (!right) {
      const picked = partsNamed(q.svg, choice);
      picked.forEach((n) => { n.classList.add('quiz-wrong'); shake(n, q.unit); });
      setTimeout(() => picked.forEach((n) => n.classList.remove('quiz-wrong')), 700);
      // A small cross where the wrong part was picked.
      const r = rectOf(picked), s = q.stage.getBoundingClientRect();
      if (r) {
        const x = mark(q.stage, cross(16, { key: choice }), 'sk-wrong', 16);
        x.style.left = `${clamp(r.left + r.width / 2 - s.left - 8, 0, s.width - 16)}px`;
        x.style.top = `${clamp(r.top + r.height / 2 - s.top - 8, 0, s.height - 16)}px`;
      }
    }
    if (right) {
      sound.confirm();
      reveal();
    } else setTimeout(() => { if (!gone && q === current) reveal(); }, still.matches ? 0 : 420);
    live.textContent = right ? `Right, the ${q.name}.` : `That was the ${choice}. This is the ${q.name}.`;
    q.next.classList.add('on');
    q.next.focus({ preventScroll: true });
    if (right) timer = setTimeout(advance, NEXT_AFTER_RIGHT_MS);
  }

  function advance() {
    clearTimeout(timer);
    if (gone || !q?.answered) return;
    q = null;
    if (index + 1 < round) ask(index + 1);
    else end();
  }

  async function end() {
    const mine = ++seq;
    finished = true;
    q = null;
    setTicks();
    const missed = [];
    for (const r of results) if (!r.right && !missed.some((m) => m.name === r.name)) missed.push(r);
    const right = results.filter((r) => r.right).length;
    const again = inkButton('again', () => start(), { key: 'again' });
    const score = el('h1', { class: 'quiz-score' }, `${right} of ${results.length}`);
    const view = el('div', { class: 'quiz-body quiz-end' },
      score,
      missed.length ? el('ul', { class: 'quiz-missed', 'aria-label': 'Parts to look at again' }, missed.map((m) =>
        el('li', {}, el('span', {}, m.name), el('button', { type: 'button', class: 'link', onclick: () => open(m.id) }, 'show me →')))) : null,
      el('div', { class: 'quiz-row' }, again));
    await swap(view);
    // A loose pencil circle round the score, drawn on as the score appears.
    sketch(score, (w, h) => [[loop(w, h, { key: `score${right}` }), 'sk-pencil'], [loop(w - 5, h - 4, { key: `score${right}b` }), 'sk-pencil sk-light']], { key: `score${++rounds}` });
    if (mine !== seq || gone) return;
    fadeIn(view);
    live.textContent = `${right} of ${results.length}.`;
    again.focus({ preventScroll: true });
  }

  function start() {
    questions = plan(pool, round);
    results = [];
    finished = false;
    asked.clear();
    strike?.remove();
    strike = null;
    ask(0);
  }

  function onKey(e) {
    if (e.target.closest?.('input, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Escape') { e.preventDefault(); leave(); return; }
    if (!q) return;
    const onButton = !!e.target.closest?.('button');
    if (q.answered) {
      if (e.key === 'ArrowRight' || (e.key === 'Enter' && !onButton)) { e.preventDefault(); advance(); }
      return;
    }
    if (q.kind === 'name' && /^[1-4]$/.test(e.key) && q.buttons[+e.key - 1]) {
      e.preventDefault();
      answer(q.buttons[+e.key - 1].dataset.name);
    } else if (q.kind === 'find' && ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      aim(e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
    } else if (q.kind === 'find' && e.key === 'Enter' && !onButton && q.aim >= 0) {
      e.preventDefault();
      answer(aims()[q.aim]);
    }
  }

  return {
    node,
    mounted() {
      document.body.classList.add('quizzing');
      addEventListener('keydown', onKey);
      node.focus({ preventScroll: true });
      start();
    },
    leave() {
      gone = true;
      clearTimeout(timer);
      document.body.classList.remove('quizzing');
      removeEventListener('keydown', onKey);
    },
  };
}
