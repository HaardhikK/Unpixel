import { el } from './dom.js';
import { dayKey, dayName } from './format.js';
import { activityPage, emptyPage, notePage } from './page.js';
import { topicPicker } from './topics.js';
import { quizPage, quizPool } from './quiz.js';
import { watchNames } from '../overlay/elements/names.js';
import { watchLayers } from '../overlay/elements/layers.js';
import { watchPartCards } from '../overlay/elements/part-card.js';

if (!window.notebook && new URLSearchParams(location.search).has('demo')) await import('./demo.js');
const api = window.notebook;

const entries = document.getElementById('entries');
const page = document.getElementById('page');
const searchBox = document.getElementById('search');
const viewMenu = document.getElementById('views');
const viewButtons = [...document.querySelectorAll('[data-view]')];
const quizButton = document.getElementById('quiz');

// How the list is ordered; remembered between visits. 'activity' is a page, not an order.
const ORDERS = ['newest', 'oldest', 'topic', 'pictures'];
const ORDER_KEY = 'unpixel.notebook.order';
const remembered = () => {
  try { return localStorage.getItem(ORDER_KEY); } catch { return null; }
};
const remember = (order) => {
  try { localStorage.setItem(ORDER_KEY, order); } catch { /* private window: not kept */ }
};

const state = {
  order: ORDERS.includes(remembered()) ? remembered() : 'newest',
  activity: false, quiz: false, notes: [], meta: new Map(), pool: [], query: '', selected: null, topic: null, seq: 0,
};

function entry(note) {
  return el('li', {},
    el('button', {
      type: 'button',
      class: 'entry',
      'aria-current': note.id === state.selected && !state.quiz && !state.activity ? 'true' : null,
      onclick: () => show(note.id),
    }, note.question || note.topic));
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
const byDay = (notes) => groups(notes, (n) => dayKey(n.createdAt), (n) => dayName(n.createdAt).toLowerCase());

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
  if (query) sections = [{ name: notes.length ? 'found' : 'nothing found', notes }];
  else if (order === 'topic') {
    sections = groups(notes, (n) => n.topic, (n) => n.topic);
    if (!sections.some((s) => s.name === state.topic)) state.topic = null;
    picker.update(sections.map((s) => ({ name: s.name, count: s.notes.length })), state.topic);
    if (state.topic) sections = sections.filter((s) => s.name === state.topic);
  } else if (order === 'oldest') sections = byDay(notes.reverse());
  else if (order === 'pictures' && state.meta.size) {
    const drawn = notes.filter((n) => state.meta.get(n.id)?.pictures > 0);
    const rest = notes.filter((n) => !(state.meta.get(n.id)?.pictures > 0));
    sections = [{ name: 'with pictures', notes: drawn }, { name: 'words only', notes: rest }].filter((s) => s.notes.length);
  } else sections = byDay(notes);
  const list = sections.map((s) => el('section', {},
    el('h2', {}, s.name),
    el('ol', {}, s.notes.map(entry))));
  // Re-attaching the topic picker would drop the keyboard focus inside it; it is given back.
  const focused = picker.root.contains(document.activeElement) ? document.activeElement : null;
  entries.replaceChildren(...(order === 'topic' && !query ? [picker.root] : []), ...list);
  if (focused?.isConnected) focused.focus();
}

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
  if (state.activity) setActivity(false);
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

async function showActivity() {
  const mine = ++state.seq;
  const [stats, week] = await Promise.all([api.stats(), api.weekly ? api.weekly() : []]);
  if (mine === state.seq) setPage(() => activityPage(stats, week));
}

// The quiz takes the page; leaving it returns to the note that was open.
function startQuiz() {
  if (state.pool.length < 2) return;
  ++state.seq;
  state.quiz = true;
  if (state.activity) setActivity(false);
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
quizButton.addEventListener('click', startQuiz);

function setActivity(on) {
  state.activity = on;
  for (const b of viewButtons) {
    const pressed = on ? b.dataset.view === 'activity' : b.dataset.view === state.order;
    b.setAttribute('aria-pressed', String(pressed));
  }
}

// What the list alone cannot say (pictures in each note, named parts for the quiz), asked once
// the list is up.
async function loadMeta() {
  const list = await (api.meta ? api.meta().catch(() => []) : []);
  state.meta = new Map(list.map((m) => [m.id, m]));
  state.pool = quizPool(list, state.notes.length && !state.query ? state.notes : await api.list());
  quizButton.hidden = state.pool.length < 2;
  if (state.order === 'pictures' && !state.query) renderIndex();
}

async function load({ keepPage = false } = {}) {
  state.notes = state.query ? await api.search(state.query) : await api.list();
  renderIndex();
  if (keepPage) return;
  if (state.activity) return showActivity();
  if (state.quiz) return;
  const first = state.notes.find((n) => n.id === state.selected) ?? state.notes[0];
  if (first) show(first.id);
  else setPage(() => emptyPage(Boolean(state.query)));
}

for (const b of viewButtons) {
  b.addEventListener('click', () => {
    const view = b.dataset.view;
    const leaving = state.activity;
    viewMenu.open = false;
    if (view === 'activity') {
      state.selected = null;
      state.quiz = false;
      setActivity(true);
      load();
      return;
    }
    state.order = view;
    remember(view);
    setActivity(false);
    if (leaving) load();
    else renderIndex();
  });
}
// The menu closes on a click outside it or on Esc.
addEventListener('pointerdown', (e) => { if (viewMenu.open && !viewMenu.contains(e.target)) viewMenu.open = false; });
viewMenu.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !viewMenu.open) return;
  e.stopPropagation();
  viewMenu.open = false;
  viewMenu.querySelector('summary').focus();
});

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

window.addEventListener('beforeunload', () => leavePage());
api.onChange?.(() => {
  load({ keepPage: state.quiz || (!state.activity && state.selected !== null) });
  loadMeta();
});
setActivity(false);
load().then(loadMeta);
searchBox.focus();
