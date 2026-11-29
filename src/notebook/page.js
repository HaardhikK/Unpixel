import { el } from './dom.js';
import { count, dayName, duration, host, partnerLabel, stepLabel } from './format.js';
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
// one with a hairline edge; the caption sits beneath either.
function photo(src, name) {
  const img = el('img', { src, alt: name, decoding: 'async' });
  const figure = el('figure', { class: 'photo' }, img, el('figcaption', {}, name));
  img.decode().then(() => figure.classList.add(cutout(img) ? 'cut' : 'full'), () => figure.remove());
  return figure;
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
      const picture = createPicture({ kind: p.kind, diagramFigure: p.figure, width: PICTURE_W, maxHeight: note.kind === 'picture' ? ONLY_PICTURE_H : PICTURE_H, pen: null, complete: true });
      mounts.push(async () => {
        const reveal = await picture.setSvg(p.svg, p.dropLabels ?? [], png, p.pngViewBox ?? '', layersOf(p));
        if (!reveal) return;
        if (life.left) return reveal.stop();
        life.stops.push(() => reveal.stop());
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

// Where the answer came from and what it connects to, kept small at the foot of the note.
function footer(note, related, open, show) {
  const sources = (note.sources ?? []).map((s) =>
    el('button', { type: 'button', class: 'chip', title: s.url, onclick: () => open(s.url) }, s.title || host(s.url)));
  const links = (related ?? []).map((n) =>
    el('button', { type: 'button', class: 'link', onclick: () => show(n.id) }, n.question || n.topic));
  if (!sources.length && !links.length) return null;
  return el('footer', { class: 'foot' },
    sources.length ? el('div', { class: 'chips' }, sources) : null,
    links.length ? el('div', { class: 'links' }, links) : null);
}

export function notePage(note, { related, open, replay, show, save }) {
  const own = ownNotes(note, save);
  const mounts = [];
  const life = { left: false, stops: [] };
  const figures = pictures(note, mounts, life);
  // Pictures follow the sentence that introduced them; the told text is built first so the rest lead.
  const told = narrationText(note, figures);
  return {
    mounted: () => mounts.forEach((mount) => mount()),
    leave: () => {
      own.flush();
      life.left = true;
      life.stops.forEach((stop) => stop());
    },
    node: el('article', { class: 'note' },
      el('header', {},
        el('h1', {}, note.question || note.topic),
        el('button', { type: 'button', class: 'pill', onclick: () => replay(note.id) }, 'replay')),
      [...figures.values()],
      told,
      own.area,
      footer(note, related, open, show)),
  };
}

function block(label, content) {
  return el('section', { class: 'block' }, el('h2', {}, label), content);
}

function week(days) {
  if (!days?.length) return el('p', { class: 'quiet' }, 'nothing yet this week');
  return el('ul', { class: 'week' }, days.map((d) => el('li', {},
    el('span', { class: 'day' }, dayName(`${d.day}T12:00:00`).toLowerCase()),
    el('span', {}, d.topics.map((t) => t.topic).join(', ')))));
}

function steps(list) {
  if (!list?.length) return el('p', { class: 'quiet' }, 'no timings yet');
  return el('table', { class: 'steps' }, el('tbody', {}, list.map((s) => el('tr', {},
    el('td', {}, stepLabel(s.step).toLowerCase()),
    el('td', { class: 'who' }, [partnerLabel(s.partner), s.model].filter(Boolean).join(' · ')),
    el('td', { class: 'num' }, duration(s.avgMs))))));
}

export function activityPage(stats, days) {
  return {
    node: el('article', { class: 'note' },
      el('header', {}, el('h1', {}, `${count(stats.notes, 'note')}, ${count(stats.pictures, 'picture')}`)),
      block('this week', week(days)),
      block('average time per step', steps(stats.steps))),
  };
}

export function emptyPage(searching) {
  return {
    node: el('article', { class: 'note empty' },
      el('h1', {}, searching ? 'nothing matches' : 'no notes yet'),
      searching ? null : el('p', {}, 'press ctrl + shift + enter to ask')),
  };
}
