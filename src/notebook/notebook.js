import { el } from './dom.js';
import { dayKey, dayName } from './format.js';
import { emptyPage, notePage } from './page.js';
import { topicPicker } from './topics.js';
import { quizPage, quizPool } from './quiz.js';
import { watchFace } from './face.js';
import { hatch, inkButton, roughRect, sketch, stroke } from './sketch.js';
import { watchNames } from '../overlay/elements/names.js';
import { watchLayers } from '../overlay/elements/layers.js';
import { watchPartCards } from '../overlay/elements/part-card.js';

if (!window.notebook && new URLSearchParams(location.search).has('demo')) await import('./demo.js');
const api = window.notebook;

const entries = document.getElementById('entries');
const page = document.getElementById('page');
const searchBox = document.getElementById('search');
const sort = document.getElementById('sort');
const sortButtons = [...sort.querySelectorAll('[data-order]')];
const thumb = sort.querySelector('.thumb');
const quizButton = inkButton('quiz', () => startQuiz(), { key: 'quiz' });
quizButton.hidden = true;
document.getElementById('quiz-slot').replaceWith(quizButton);

// How the list is ordered (by date, newest first, or by topic); remembered between visits.
const ORDER_KEY = 'unpixel.notebook.order';
const remembered = () => {
  try { return localStorage.getItem(ORDER_KEY); } catch { return null; }
};
const remember = (order) => {
  try { localStorage.setItem(ORDER_KEY, order); } catch { /* private window: not kept */ }
};

const state = {
  order: remembered() === 'topic' ? 'topic' : 'date',
  quiz: false, notes: [], pool: [], query: '', selected: null, topic: null, seq: 0,
};

function entry(note) {
  const current = note.id === state.selected && !state.quiz;
  const label = el('span', { class: 'label' }, el('span', {}, note.question || note.topic));
  // The open note is marked with a little pencil hatching behind its words, like a highlighter.
  if (current) sketch(label, (w, h) => [[hatch(w + 8, h, { key: note.id, gap: 3.6, angle: 62, inset: 2 }), 'sk-fill']], { key: `sel:${note.id}` });
  return el('li', {}, el('button', {
    type: 'button',
    class: 'entry',
    'aria-current': current ? 'true' : null,
    onclick: () => show(note.id),
  }, label));
}

function groups(notes, keyOf, nameOf) {
  const by = new Map();
  for (const n of notes) {
    const key = keyOf(n);
    if (!by.has(key)) by.set(key, { name: nameOf(n), notes: [] });
    by.get(key).notes.push(n);
  }
  return [...by.values()];
}

const newestFirst = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));

// By topic, past topics sit as a small cluster above the list; picking one keeps only its notes.
const picker = topicPicker({
  onPick(topic) {
    state.topic = state.topic === topic ? null : topic;
    const first = state.topic && !state.notes.some((n) => n.id === state.selected && n.topic === state.topic)
      && state.notes.find((n) => n.topic === state.topic);
    if (first) show(first.id);
    else renderIndex();
  },
});

function renderIndex() {
  const { query, order } = state;
  const notes = query ? state.notes : [...state.notes].sort(newestFirst);
  let sections;
  // Search results keep their relevance order.
  if (query) sections = notes.length ? [{ name: null, notes }] : [];
  else if (order === 'topic') {
    sections = groups(notes, (n) => n.topic, (n) => n.topic);
    if (!sections.some((s) => s.name === state.topic)) state.topic = null;
    picker.update(sections.map((s) => ({ name: s.name, count: s.notes.length })), state.topic);
    if (state.topic) sections = sections.filter((s) => s.name === state.topic);
  } else sections = groups(notes, (n) => dayKey(n.createdAt), (n) => dayName(n.createdAt).toLowerCase());
  const list = sections.map((s) => el('section', {},
    s.name ? el('h2', {}, s.name) : null,
    el('ol', {}, s.notes.map(entry))));
  // Re-attaching the topic picker would drop the keyboard focus inside it; it is given back.
  const focused = picker.root.contains(document.activeElement) ? document.activeElement : null;
  entries.replaceChildren(...(order === 'topic' && !query ? [picker.root] : []), ...list);
  if (focused?.isConnected) focused.focus();
}

// ---- by date | by topic -------------------------------------------------------------------------

sketch(sort, (w, h) => roughRect(w, h, { r: h / 2, key: 'sort-track', passes: 1, wobble: 0.6 }).map((d) => [d, 'sk-pencil sk-light']));
// The thumb is hatching only (no outline), the same mark as the open note in the list: chosen.
sketch(thumb, (w, h) => [[hatch(w, h, { key: 'sort-thumb', gap: 3.2, angle: 60, inset: 2 }), 'sk-fill']]);
function placeThumb() {
  const on = sortButtons.find((b) => b.dataset.order === state.order);
  for (const b of sortButtons) b.setAttribute('aria-checked', String(b === on));
  thumb.style.width = `${on.offsetWidth}px`;
  thumb.style.transform = `translateX(${on.offsetLeft}px)`;
}
function setOrder(order) {
  if (order === state.order) return;
  state.order = order;
  remember(order);
  placeThumb();
  renderIndex();
}
for (const b of sortButtons) b.addEventListener('click', () => setOrder(b.dataset.order));
sort.addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  setOrder(state.order === 'date' ? 'topic' : 'date');
  sortButtons.find((b) => b.dataset.order === state.order).focus();
});
document.fonts.ready.then(() => {
  placeThumb();
  requestAnimationFrame(() => sort.classList.add('ready'));
});

// ---- the page ----------------------------------------------------------------------------------

// Takes a builder, so the page being left saves its unsaved words and stops drawing first.
let leavePage = () => {};
function setPage(build) {
  leavePage();
  partCards.close();
  const { node, leave, mounted } = build();
  leavePage = leave ?? (() => {});
  page.replaceChildren(node);
  page.scrollTop = 0;
  mounted?.();
}

watchNames();
watchLayers();
watchFace(document.getElementById('face'));

// A clicked part of a picture gets the overlay's small note; its text comes from main by `partInfo`.
let shown = null;
const replies = [];
const partCards = watchPartCards({
  bridge: {
    on: (name, fn) => name === 'part-info' && replies.push(fn),
    send(name, { id, ...ask } = {}) {
      if (name !== 'part-info') return;
      const answer = (text) => replies.forEach((fn) => fn({ id, text }));
      if (!api.partInfo) return answer('');
      api.partInfo(ask).then((text) => answer(typeof text === 'string' ? text : ''), () => answer(''));
    },
  },
  lesson: () => shown && { subject: shown.topic || shown.question || '', says: (shown.script?.beats ?? []).map((b) => b.say) },
  onAsk: () => {},
});
page.addEventListener('scroll', () => partCards.close(), { passive: true });

function saveNote(id, text) {
  api.setNote(id, text).catch(() => {});
  const listed = state.notes.find((n) => n.id === id);
  if (listed) listed.userNote = text;
}

async function show(id) {
  const mine = ++state.seq;
  state.selected = id;
  state.quiz = false;
  renderIndex();
  // The page being left saves its words before anything is fetched.
  leavePage();
  leavePage = () => {};
  const [note, related] = await Promise.all([api.get(id), api.related ? api.related(id).catch(() => []) : []]);
  if (mine !== state.seq) return;
  shown = note;
  if (!note) return setPage(() => emptyPage(false));
  setPage(() => notePage(note, { related, open: api.open, replay: api.replay, show, save: saveNote }));
}

// The quiz takes the page; leaving it returns to the note that was open.
function startQuiz() {
  if (state.pool.length < 2) return;
  ++state.seq;
  state.quiz = true;
  renderIndex();
  setPage(() => quizPage({ pool: state.pool, load: (id) => api.get(id), open: (id) => show(id), leave: endQuiz }));
}
function endQuiz() {
  if (!state.quiz) return;
  state.quiz = false;
  const back = state.notes.find((n) => n.id === state.selected) ?? state.notes[0];
  if (back) show(back.id);
  else setPage(() => emptyPage(Boolean(state.query)));
}

// The named parts of each note's drawings, for the quiz, asked once the list is up.
async function loadMeta() {
  const list = await (api.meta ? api.meta().catch(() => []) : []);
  state.pool = quizPool(list, state.notes.length && !state.query ? state.notes : await api.list());
  quizButton.hidden = state.pool.length < 2;
}

async function load({ keepPage = false } = {}) {
  state.notes = state.query ? await api.search(state.query) : await api.list();
  renderIndex();
  if (keepPage || state.quiz) return;
  const first = state.notes.find((n) => n.id === state.selected) ?? state.notes[0];
  if (first) show(first.id);
  else setPage(() => emptyPage(Boolean(state.query)));
}

let typing = 0;
searchBox.addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    state.query = searchBox.value.trim();
    load();
  }, 180);
});
searchBox.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && searchBox.value) {
    searchBox.value = '';
    state.query = '';
    load();
  }
});
const searchWrap = searchBox.parentElement;
// One pencil line under the field (two passes), darker while it has focus.
sketch(searchWrap, (w, h) => [
  [stroke(1, h - 2, w - 2, h - 1.6, { key: 'search', bow: 0.8 }), 'sk-pencil'],
  [stroke(4, h - 1.2, w - 6, h - 2, { key: 'search2', bow: 0.9 }), 'sk-pencil sk-light'],
]);

// The window fades in from main; the page rises a little and the list follows, on every opening.
const ENTER_MS = 500;
let entering = 0;
function enter() {
  clearTimeout(entering);
  document.body.classList.remove('enter');
  void document.body.offsetWidth;
  document.body.classList.add('enter');
  entering = setTimeout(() => document.body.classList.remove('enter'), ENTER_MS);
  if (!state.quiz) searchBox.focus({ preventScroll: true });
}
api.onShown?.(enter);

window.addEventListener('beforeunload', () => leavePage());
api.onChange?.(() => {
  load({ keepPage: state.quiz || state.selected !== null });
  loadMeta();
});
enter();
load().then(loadMeta);
