import { el } from './dom.js';
import { host } from './format.js';
import { annotation, arrow, inkButton, path, roughRect, sketch, stroke, svg } from './sketch.js';
import { createPicture } from '../overlay/elements/picture.js';
import { narrationText } from './narration.js';

const IMAGE = /^data:image\/png;base64,|^[\w./-]+\.(png|webp)$/;
const MAX_NOTE = 4000;
const SAVE_MS = 600;
// The note column's width, and the tallest a picture may stand in it (taller when it is the whole answer).
const PICTURE_W = 560;
const PICTURE_H = 340;
const ONLY_PICTURE_H = 440;

// A chart request lists its items after a colon; the caption keeps only what the picture is.
const caption = (request) => String(request ?? '').split(':')[0].trim();

// The saved extra views of a drawing that can still be shown: each needs its picture and its parts.
function layersOf(p) {
  const out = {};
  for (const name of ['interior', 'exploded']) {
    const l = p.layers?.[name];
    if (l && typeof l.svg === 'string' && l.svg && IMAGE.test(l.png ?? '')) out[name] = l;
  }
  return Object.keys(out).length ? out : null;
}

// A border that is mostly see-through: the picture is a cutout of its subject.
function cutout(img) {
  const n = 16;
  const c = Object.assign(document.createElement('canvas'), { width: n, height: n });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, n, n);
  const a = g.getImageData(0, 0, n, n).data;
  let clear = 0;
  for (let i = 0; i < n; i++) {
    for (const [x, y] of [[i, 0], [i, n - 1], [0, i], [n - 1, i]]) if (a[(y * n + x) * 4 + 3] < 200) clear++;
  }
  return clear > n * 4 * 0.6;
}

// A photo on the page: a cutout stands frameless with a soft shadow, a full picture is a plain rounded
// one; the caption sits beneath either.
function photo(src, name) {
  const img = el('img', { src, alt: name, decoding: 'async' });
  const figure = el('figure', { class: 'photo' }, img, el('figcaption', {}, name));
  img.decode().then(() => figure.classList.add(cutout(img) ? 'cut' : 'full'), () => figure.remove());
  return figure;
}

// The first drawing that can be looked inside gets one handwritten pointer to it, until the learner
// has tried it once.
let lookedInside = false;
function lookInside(box) {
  if (lookedInside || box.querySelector('.ann')) return;
  const note = annotation('hover to look inside', { cls: 'ann-look', box: [46, 30], from: [44, 6], to: [5, 27], bend: 0.3 });
  box.append(note);
  box.addEventListener('pointerenter', () => {
    lookedInside = true;
    note.classList.add('gone');
  }, { once: true });
}

// Each ready picture by asset id, in order. Photos are captioned as the voice captioned them.
// Drawings and charts are drawn the way the overlay drew them, once the page is in the document
// (`mounts`), since their text is measured to fit; `life.left` stops them.
function pictures(note, mounts, life) {
  const captions = new Map((note.script?.beats ?? []).filter((b) => b.show?.type === 'photo' && b.show.caption).map((b) => [b.show.asset, b.show.caption]));
  const out = new Map();
  for (const p of note.pictures ?? []) {
    if (p.status !== 'ready') continue;
    const png = IMAGE.test(p.png ?? '') ? p.png : null;
    const name = captions.get(p.asset) || caption(p.request);
    if (p.photo && png) {
      out.set(p.asset, photo(png, name));
    } else if (typeof p.svg === 'string' && p.svg) {
      // Shown finished at once; its saved X-ray and take-apart views come with it.
      const layers = layersOf(p);
      const picture = createPicture({ kind: p.kind, diagramFigure: p.figure, width: PICTURE_W, maxHeight: note.kind === 'picture' ? ONLY_PICTURE_H : PICTURE_H, pen: null, complete: true });
      mounts.push(async () => {
        const reveal = await picture.setSvg(p.svg, p.dropLabels ?? [], png, p.pngViewBox ?? '', layers);
        if (life.left) return reveal?.stop();
        if (layers?.interior && !life.hinted) {
          life.hinted = true;
          const box = picture.root.querySelector('.pic-box');
          if (box) lookInside(box);
        }
        if (reveal) life.stops.push(() => reveal.stop());
      });
      out.set(p.asset, picture.root);
    } else if (png) {
      out.set(p.asset, el('figure', { class: 'drawing' }, el('img', { src: png, alt: name })));
    }
  }
  return out;
}

// The learner's own words, saved a moment after they stop typing.
function ownNotes(note, save) {
  const area = el('textarea', { class: 'own', placeholder: 'your notes…', maxlength: MAX_NOTE, rows: 1, spellcheck: 'true', 'aria-label': 'Your notes' });
  area.value = note.userNote ?? '';
  let timer = 0;
  const fit = () => {
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
  };
  const flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
    save(note.id, area.value);
  };
  area.addEventListener('input', () => {
    fit();
    clearTimeout(timer);
    timer = setTimeout(flush, SAVE_MS);
  });
  area.addEventListener('blur', flush);
  requestAnimationFrame(fit);
  return { area, flush };
}

// A small pen arrow pointing up and out: the link leaves the notebook.
function outArrow(key) {
  const mark = svg({ class: 'out', viewBox: '0 0 10 10', width: 10, height: 10 });
  mark.append(...arrow(1.5, 8.5, 8.5, 1.5, { key, bend: 0.12 }).map((d) => path(d, 'sk-pen')));
  return mark;
}

// A source the answer was built from: a small pencil-outlined chip that opens the page.
function sourceChip(s, open) {
  const chip = el('button', { type: 'button', class: 'chip', title: s.url, onclick: () => open(s.url) },
    el('span', {}, s.title || host(s.url)), outArrow(s.url));
  sketch(chip, (w, h) => roughRect(w, h, { r: 5, key: s.url, wobble: 0.7 }).map((d, i) => [d, i ? 'sk-pencil sk-light' : 'sk-pencil']));
  return chip;
}

// Where the answer came from and what it connects to, kept small at the foot of the note.
function footer(note, related, open, show) {
  const sources = (note.sources ?? []).filter((s) => s?.url).map((s) => sourceChip(s, open));
  const links = (related ?? []).map((n) =>
    el('button', { type: 'button', class: 'link', onclick: () => show(n.id) }, n.question || n.topic));
  if (!sources.length && !links.length) return null;
  return el('footer', { class: 'foot' },
    sources.length ? el('div', { class: 'from' }, el('span', { class: 'from-label' }, 'from'), el('div', { class: 'chips' }, sources)) : null,
    links.length ? el('div', { class: 'links' }, el('span', { class: 'from-label' }, 'see also'), links) : null);
}

// Three pencil tally strokes drawing on in a loop beside the title while the note is still coming. It only shows
// if the wait passes ~150 ms (CSS), and goes with the page that is replaced once the note is in.
function loadingMark() {
  const mark = svg({ class: 'loading-mark', viewBox: '0 0 26 18', width: 26, height: 18 });
  mark.append(...[0, 1, 2].map((i) => path(stroke(4 + i * 8, 3, 5 + i * 8, 15, { key: `wait${i}`, bow: 0.6 }), 'sk-pencil')));
  return mark;
}

// One quiet "delete" pill that turns, in place, into a handwritten "delete this note?  yes · no". `no`, Esc or moving
// focus away cancels; `yes` (red-orange pen) calls `onYes`. No dialog, no undo.
function deleteControl(onYes) {
  const button = inkButton('delete', () => ask(), { key: 'delete', cls: 'del' });
  const yes = el('button', { type: 'button', class: 'del-yes', onclick: () => confirm() }, 'yes');
  const no = el('button', { type: 'button', class: 'del-no', onclick: () => cancel(true) }, 'no');
  const box = el('span', { class: 'del-confirm', role: 'group', 'aria-label': 'Delete this note?', hidden: true },
    el('span', { class: 'del-q' }, 'delete this note?'), yes, el('span', { class: 'del-dot', 'aria-hidden': 'true' }, '·'), no);
  const wrap = el('span', { class: 'del-wrap' }, button, box);
  function ask() {
    wrap.classList.add('asking');
    box.hidden = false;
    no.focus({ preventScroll: true });
  }
  function cancel(refocus) {
    if (box.hidden) return;
    box.hidden = true;
    wrap.classList.remove('asking');
    if (refocus) button.focus({ preventScroll: true });
  }
  function confirm() {
    yes.disabled = no.disabled = true;
    wrap.classList.add('going');
    onYes();
  }
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cancel(true);
  });
  wrap.addEventListener('focusout', (e) => {
    if (!wrap.contains(e.relatedTarget) && !yes.disabled) cancel(false);
  });
  return wrap;
}

// `pending`: only the list entry is known yet (title and answer text), drawn in the first frame; the full note
// replaces it a moment later. `remove(id)` deletes the note once the learner said yes.
export function notePage(note, { open, replay, show, save, remove, pending = false }) {
  const actions = el('div', { class: 'actions' },
    inkButton('replay', () => replay(note.id), { key: 'replay' }),
    remove ? deleteControl(() => remove(note.id)) : null);
  const header = el('header', {}, el('h1', {}, note.question || note.topic, pending ? loadingMark() : null), actions);
  if (pending) {
    const words = String(note.answer ?? '').trim();
    return {
      node: el('article', { class: 'note pending', 'aria-busy': 'true' }, header,
        words ? el('div', { class: 'told' }, el('p', {}, words)) : null),
    };
  }
  const own = ownNotes(note, save);
  const mounts = [];
  const life = { left: false, hinted: false, stops: [] };
  const figures = pictures(note, mounts, life);
  // Pictures follow the sentence that introduced them; the told text is built first so the rest lead.
  const told = narrationText(note, figures);
  const foot = el('div', { class: 'foot-slot' });
  return {
    mounted: () => mounts.forEach((mount) => mount()),
    leave: () => {
      own.flush();
      life.left = true;
      life.stops.forEach((stop) => stop());
    },
    // Related notes come on their own (they may ask ClickHouse); the foot is filled in when they do.
    setRelated: (related) => {
      if (!life.left) foot.replaceChildren(...[footer(note, related, open, show)].filter(Boolean));
    },
    node: el('article', { class: 'note' },
      header,
      [...figures.values()],
      told,
      own.area,
      foot),
  };
}

// The quiz needs pictures with named parts; until there are some, its pill says so here.
export function quizHintPage() {
  return {
    node: el('article', { class: 'note empty quiz-hint' },
      el('p', { class: 'hint-line' }, 'ask about a couple of things with parts first – an engine, a rocket, a heart')),
  };
}

export function emptyPage(searching) {
  return {
    node: el('article', { class: 'note empty' },
      el('h1', {}, searching ? 'nothing matches' : 'no notes yet'),
      searching ? null : el('div', { class: 'empty-hint' },
        annotation('press Ctrl + Shift + Enter and ask something', { cls: 'ann-empty', box: [40, 34], from: [36, 30], to: [6, 6], bend: -0.35 }))),
  };
}
