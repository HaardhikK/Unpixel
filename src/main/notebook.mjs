// The notebook window and its IPC.
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV } from './config.mjs';
import { log } from './log.mjs';
import { partInfo } from './part-info.mjs';
import { ORIGIN } from './security.mjs';
import { isNoteId } from './store/note.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE = `${ORIGIN}/src/notebook/index.html`;
const PAPER = '#f6efe1';
// The window fades in when shown and out before it hides (opacity stepped from main, ~60 Hz).
const FADE_IN_MS = 160;
const FADE_OUT_MS = 120;
const FADE_STEP_MS = 16;
const ICON = path.join(here, '..', '..', 'assets', 'icons', 'unpixel.ico');

const text = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
const id = (v) => (isNoteId(v) ? v : null);
const webUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2000) return null;
  try {
    const u = new URL(v);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};

// What the list cannot tell without opening a note: the named parts of its drawings (for the quiz). Each note is opened once, newest first, a few at
// a time, and kept until a note changes.
const META_NOTES = 120;
const META_AT_ONCE = 4;
function noteMeta(note) {
  const drawings = (note?.pictures ?? [])
    .filter((p) => p.status === 'ready' && !p.photo && (p.kind ?? 'drawing') === 'drawing' && typeof p.svg === 'string' && p.svg)
    .map((p) => {
      const drop = new Set((p.dropLabels ?? []).map((n) => String(n).toLowerCase()));
      return { asset: p.asset, parts: (p.parts ?? []).filter((n) => !drop.has(String(n).toLowerCase())) };
    })
    .filter((d) => d.parts.length);
  return { id: note.id, drawings };
}

// The notebook window and its IPC. `onReplay(id)` replays a saved note on the overlay.
// `onOpen()` runs just before the window appears (the overlay's face announces it).
export function createNotebook({ store, onReplay, onOpen = () => {} }) {
  let win = null;
  let quitting = false;
  app.on('before-quit', () => { quitting = true; });
  const metas = new Map();
  async function meta() {
    const ids = (await store.list({ limit: 500 })).slice(0, META_NOTES).map((n) => n.id);
    const todo = ids.filter((nid) => !metas.has(nid));
    const work = async () => {
      for (let nid = todo.shift(); nid; nid = todo.shift()) {
        const note = await store.get(nid, { light: true }).catch(() => null);
        if (note) metas.set(nid, noteMeta(note));
      }
    };
    await Promise.all(Array.from({ length: META_AT_ONCE }, work));
    return ids.map((nid) => metas.get(nid)).filter(Boolean);
  }
  const trusted = (event) => Boolean(win) && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame?.url.startsWith(PAGE);

  // Requests the page answers from the store; every argument is checked before it is used.
  const reads = {
    list: () => store.list({ limit: 500 }),
    get: (v) => (id(v) ? store.get(v) : null),
    search: (v) => (text(v, 200) ? store.search(v) : store.list({ limit: 500 })),
    related: (v) => (id(v) ? store.related(v) : []),
    meta,
    // Deletes a note for good (the page asked the learner first); its quiz entry goes with it.
    remove: async (v) => {
      if (!id(v)) return false;
      metas.delete(v);
      const done = await store.remove(v);
      if (done) log('notebook: note deleted', v);
      return done;
    },
    'set-note': (v) => (id(v?.id) && typeof v.text === 'string' ? store.setUserNote(v.id, v.text) : false),
    // The small note on a clicked part of a saved picture, from the same call the overlay uses.
    'part-info': (v) => {
      const part = text(v?.part, 120);
      if (!part) return '';
      return partInfo({ part, subject: text(v.subject, 200) ?? '', context: text(v.context, 600) ?? '' }).catch((err) => {
        log('notebook: part info failed:', err.message);
        return '';
      });
    },
  };
  for (const [name, fn] of Object.entries(reads)) {
    ipcMain.handle(`notebook:${name}`, (event, arg) => {
      if (!trusted(event)) throw new Error('untrusted sender');
      return fn(arg);
    });
  }

  const actions = {
    // The notebook steps aside so the replay plays over the screen; the hotkey or tray brings it back.
    replay: (v) => {
      if (!id(v)) return;
      hide();
      onReplay(v);
    },
    open: (v) => webUrl(v) && shell.openExternal(webUrl(v)),
  };
  for (const [name, fn] of Object.entries(actions)) {
    ipcMain.on(`notebook:${name}`, (event, arg) => {
      if (!trusted(event)) return log('notebook: untrusted sender for', name);
      fn(arg);
    });
  }

  // Opacity toward `to` over `ms`; a newer fade replaces a running one, so rapid toggling stays right.
  let fade = 0;
  function fadeTo(to, ms, done) {
    clearInterval(fade);
    const from = win.getOpacity(), t0 = Date.now();
    fade = setInterval(() => {
      if (!win || win.isDestroyed()) { clearInterval(fade); fade = 0; return; }
      const k = Math.min(1, (Date.now() - t0) / ms);
      win.setOpacity(from + (to - from) * (to > from ? 1 - (1 - k) ** 2 : k * k));
      if (k < 1) return;
      clearInterval(fade);
      fade = 0;
      done?.();
    }, FADE_STEP_MS);
  }
  function hide() {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    fadeTo(0, FADE_OUT_MS, () => win.hide());
  }

  function open() {
    try { onOpen(); } catch (err) { log('notebook: open notice failed:', err.message); }
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      // Shown and focused at once (typing works immediately); only its opacity eases in.
      if (!win.isVisible()) win.setOpacity(0);
      win.show();
      win.focus();
      win.webContents.focus();
      win.webContents.send('notebook:shown');
      fadeTo(1, FADE_IN_MS);
      return win;
    }
    win = new BrowserWindow({
      width: 1100,
      height: 720,
      minWidth: 760,
      minHeight: 480,
      // Shown at once, while the key press or click that opened it still lets Windows hand over the
      // foreground; shown later (on ready-to-show) it is drawn on top but keystrokes stay with the previous app.
      // It starts see-through and fades in once the page has drawn.
      show: true,
      opacity: 0,
      title: 'Notebook',
      icon: ICON,
      backgroundColor: PAPER,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(here, 'notebook-preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: DEV,
      },
    });
    win.removeMenu();
    win.focus();
    const reveal = () => { if (win && !win.isDestroyed() && win.isVisible() && win.getOpacity() < 1 && !fade) fadeTo(1, FADE_IN_MS); };
    win.once('ready-to-show', reveal);
    win.webContents.once('did-finish-load', () => { win.webContents.focus(); reveal(); });
    setTimeout(reveal, 700);
    if (DEV) win.webContents.on('console-message', (e) => log(`[notebook ${e.level}] ${e.message}`));
    // Closing hides it after a short fade, so the next opening is instant; quitting really closes it.
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      hide();
    });
    win.on('closed', () => { clearInterval(fade); win = null; });
    win.loadURL(PAGE);
    return win;
  }

  // Tells an open notebook that a note was added, so it can refresh its list.
  function changed() {
    metas.clear();
    if (win && !win.isDestroyed()) win.webContents.send('notebook:changed');
  }

  return { open, changed, get webContents() { return win?.webContents ?? null; } };
}
