// The transparent, click-through overlay window over the work area, and the input it is fed from main.
import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV } from './config.mjs';
import { log } from './log.mjs';
import { ORIGIN } from './security.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CURSOR_MS = 16;

export function createOverlay() {
  const { workArea } = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    ...workArea,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: DEV,
    },
  });

  // At fractional scales the constructor rounds the size up; setting the bounds again lands closer.
  const fit = () => {
    if (!win.isDestroyed()) win.setBounds(screen.getPrimaryDisplay().workArea);
  };

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  // A crashed renderer is loaded again; its did-finish-load resets the app to idle.
  win.webContents.on('render-process-gone', (_e, details) => {
    log('overlay renderer gone:', details.reason);
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload();
  });
  if (DEV) {
    win.webContents.on('console-message', (e) => log(`[overlay ${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`));
  }
  win.once('ready-to-show', () => {
    fit();
    win.showInactive();
    log('overlay shown', JSON.stringify(win.getBounds()), 'scale', screen.getPrimaryDisplay().scaleFactor);
    if (DEV) win.webContents.openDevTools({ mode: 'detach', activate: false });
  });

  screen.on('display-metrics-changed', fit);
  screen.on('display-added', fit);
  screen.on('display-removed', fit);
  win.on('closed', () => {
    screen.off('display-metrics-changed', fit);
    screen.off('display-added', fit);
    screen.off('display-removed', fit);
  });

  win.loadURL(`${ORIGIN}/src/overlay/index.html`);
  return win;
}

export function emitter(win) {
  return (name, payload = {}) => {
    if (!win.isDestroyed()) win.webContents.send(`unpixel:${name}`, payload);
  };
}

export function setInteractive(win, on) {
  win.setIgnoreMouseEvents(!on, { forward: true });
}

// The overlay never takes focus except while the typing box is open; handing focus back is the caller's job.
export function setTyping(win, on) {
  win.setFocusable(on);
  win.setSkipTaskbar(true);
  win.setIgnoreMouseEvents(!on, { forward: true });
  if (on) {
    win.focus();
    win.webContents.focus();
  }
}

// While click-through, the page sees the pointer only when it moves, so a card that appears under a resting
// pointer never gets its pointer-over and stays click-through. After something appears, the pointer's position
// is sent to the page as one synthetic move (only when the pointer is over the window).
const NUDGE_MS = 350;
export function hoverNudge(win) {
  let timer = null;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (win.isDestroyed()) return;
      const point = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const x = point.x - b.x;
      const y = point.y - b.y;
      if (x < 0 || y < 0 || x >= b.width || y >= b.height) return;
      // A move to the position the page already knows changes nothing, so it goes one pixel aside and back.
      win.webContents.sendInputEvent({ type: 'mouseMove', x: x + 1, y });
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    }, NUDGE_MS);
  };
}

export function cursorFeed(win, emit) {
  let timer = null;
  let last = '';
  const tick = () => {
    if (win.isDestroyed()) return;
    const point = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const x = point.x - bounds.x;
    const y = point.y - bounds.y;
    const key = `${x},${y}`;
    if (key === last) return;
    last = key;
    emit('cursor', { x, y });
  };
  return {
    start() {
      if (timer) return;
      last = '';
      timer = setInterval(tick, CURSOR_MS);
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
