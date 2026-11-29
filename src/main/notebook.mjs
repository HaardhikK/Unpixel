// The notebook window and its IPC.
import { BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV } from './config.mjs';
import { log } from './log.mjs';
import { partInfo } from './part-info.mjs';
import { ORIGIN } from './security.mjs';
import { isNoteId } from './store/note.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE = `${ORIGIN}/src/notebook/index.html`;
const PAPER = '#f8f8f9';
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

// What the list cannot tell without opening a note: how many pictures it holds and the named parts
// of its drawings (sorting by pictures, the quiz). Each note is opened once, newest first, a few at
// a time, and kept until a note changes.
const META_NOTES = 120;
const META_AT_ONCE = 4;
function noteMeta(note) {
  const ready = (note?.pictures ?? []).filter((p) => p.status === 'ready');
  const drawings = ready
    .filter((p) => !p.photo && (p.kind ?? 'drawing') === 'drawing' && typeof p.svg === 'string' && p.svg)
    .map((p) => {
      const drop = new Set((p.dropLabels ?? []).map((n) => String(n).toLowerCase()));
      return { asset: p.asset, parts: (p.parts ?? []).filter((n) => !drop.has(String(n).toLowerCase())) };
    })
    .filter((d) => d.parts.length);
  return { id: note.id, pictures: ready.length, drawings };
}

// The notebook window and its IPC. `onReplay(id)` replays a saved note on the overlay.
export function createNotebook({ store, onReplay }) {
  let win = null;
  const metas = new Map();
  async function meta() {
    const ids = (await store.list({ limit: 500 })).slice(0, META_NOTES).map((n) => n.id);
    const todo = ids.filter((nid) => !metas.has(nid));
    const work = async () => {
      for (let nid = todo.shift(); nid; nid = todo.shift()) {
        const note = await store.get(nid).catch(() => null);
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
    weekly: () => store.weekly(),
    stats: () => store.stats(),
    meta,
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
      win.hide();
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

  function open() {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.focus();
      return win;
    }
    win = new BrowserWindow({
      width: 1100,
      height: 720,
      minWidth: 760,
      minHeight: 480,
      // Shown at once, while the key press or click that opened it still lets Windows hand over the
      // foreground; shown later (on ready-to-show) it is drawn on top but keystrokes stay with the previous app.
      show: true,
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
    win.webContents.once('did-finish-load', () => win.webContents.focus());
    if (DEV) win.webContents.on('console-message', (e) => log(`[notebook ${e.level}] ${e.message}`));
    win.on('closed', () => (win = null));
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
