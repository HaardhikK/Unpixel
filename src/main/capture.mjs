// Screenshots from a hidden window's low-rate screen stream, and the foreground window's title.
import { BrowserWindow, desktopCapturer, ipcMain, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURE } from './config.mjs';
import { BLANK } from './security.mjs';
import { BACKDROP_SAMPLE_MS } from './timing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = 4000;
const NOISE = /^(unpixel|program manager|windows input experience|settings)$|\bOSD\b|^(developer tools|devtools)\b/i;

const hwndOf = (id) => String(id).split(':')[1];

// Where the companion's face rests: the top centre of the overlay, in device pixels. Only a strip at the very top is
// sampled: from about 9 CSS px down the overlay draws its own status pill and pills, and the screen stream (unlike a
// question's grab) shows the overlay.
export const BACKDROP_REGION = Object.freeze({ width: 96, height: 12 });

// desktopCapturer.getSources stalls the main process for about a second, so it runs once at
// start (for the source id) and per question only for the window title, never for the frame.
export function createCapture(overlay) {
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(here, 'capture-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.loadURL(BLANK);

  const pending = new Map();
  let seq = 0;
  let source = null;
  let grabbing = Promise.resolve();

  const samples = new Map();
  ipcMain.on('capture:luma', (event, msg) => {
    if (event.sender !== win.webContents) return;
    const job = samples.get(msg?.id);
    if (!job) return;
    samples.delete(msg.id);
    if (msg.error || !Number.isFinite(msg.luma)) job.reject(new Error(msg.error ?? 'bad sample'));
    else job.resolve(msg.luma);
  });

  ipcMain.on('capture:frame', (event, msg) => {
    if (event.sender !== win.webContents) return;
    const job = pending.get(msg?.id);
    if (!job) return;
    pending.delete(msg.id);
    if (msg.error || !(msg.jpeg instanceof ArrayBuffer)) job.reject(new Error(msg.error ?? 'bad frame'));
    else job.resolve({ jpeg: Buffer.from(msg.jpeg), width: msg.width, height: msg.height });
  });

  async function screenSource() {
    const display = screen.getPrimaryDisplay();
    if (source?.display === display.id) return source.id;
    const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const match = screens.find((s) => s.display_id === String(display.id)) ?? screens[0];
    if (!match) throw new Error('no screen source');
    source = { display: display.id, id: match.id };
    return match.id;
  }

  function request(sourceId) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('frame timeout'));
      }, TIMEOUT_MS);
      pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      win.webContents.send('capture:grab', { id, sourceId, maxWidth: CAPTURE.maxWidth, quality: CAPTURE.jpegQuality / 100 });
    });
  }

  return {
    webContents: win.webContents,
    warm: () => screenSource(),

    // The overlay is excluded from capture only for the moment of the grab, so screen recordings still show it.
    // With `withOverlay` the answer already on screen stays in the picture, so a follow-up can be about it.
    // Grabs run one at a time so one cannot lift the exclusion while another is still capturing.
    grabFrame({ withOverlay = false } = {}) {
      const job = grabbing.then(async () => {
        const sourceId = await screenSource();
        if (!withOverlay) overlay.setContentProtection(true);
        try {
          return await request(sourceId);
        } finally {
          if (!overlay.isDestroyed()) overlay.setContentProtection(false);
        }
      });
      grabbing = job.catch(() => {});
      return job;
    },

    // Mean relative luminance of the screen at the face's resting spot, from the same screen stream as the grabs
    // (no second capture). Only the number comes back; the pixels stay in the capture window.
    async sampleBackdrop() {
      const sourceId = await screenSource();
      const { bounds, workArea, scaleFactor } = screen.getPrimaryDisplay();
      const w = BACKDROP_REGION.width / scaleFactor;
      const h = BACKDROP_REGION.height / scaleFactor;
      // As fractions of the display, which is what the stream shows.
      const region = { x: (workArea.x - bounds.x + (workArea.width - w) / 2) / bounds.width, y: (workArea.y - bounds.y) / bounds.height, w: w / bounds.width, h: h / bounds.height };
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          samples.delete(id);
          reject(new Error('sample timeout'));
        }, BACKDROP_SAMPLE_MS);
        samples.set(id, {
          resolve: (v) => (clearTimeout(timer), resolve(v)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        });
        win.webContents.send('capture:sample', { id, sourceId, region });
      });
    },

    // Window sources come back in z-order, so the first real one is the best guess at the foreground app.
    async foregroundTitle() {
      const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      const own = new Set(BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => hwndOf(w.getMediaSourceId())));
      return windows.find((w) => !own.has(hwndOf(w.id)) && w.name && !NOISE.test(w.name))?.name ?? '';
    },
  };
}
