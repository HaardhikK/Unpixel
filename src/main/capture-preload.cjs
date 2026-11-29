// Runs in a hidden window: keeps a low-rate screen stream open so frames come without blocking the main process.
// The capturer only delivers a frame when the screen changes, so the newest frame is kept and reused.
const { ipcRenderer } = require('electron');

let track = null;
let sourceId = '';
let latest = null;
let waiters = [];

async function pump(reader) {
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    latest?.close();
    latest = value;
    for (const wake of waiters.splice(0)) wake();
  }
}

const nextFrame = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    waiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });

async function openStream(id) {
  track?.stop();
  latest?.close();
  latest = null;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxFrameRate: 5 } },
  });
  track = stream.getVideoTracks()[0];
  sourceId = id;
  pump(new MediaStreamTrackProcessor({ track }).readable.getReader());
}

// One stream for grabs and samples: a request that comes while it is opening waits for that same opening.
let opening = null;
function ensureStream(wanted) {
  if (track && track.readyState === 'live' && sourceId === wanted) return Promise.resolve();
  opening ??= openStream(wanted).finally(() => { opening = null; });
  return opening;
}

async function grab({ id, sourceId: wanted, maxWidth, quality }) {
  await ensureStream(wanted);
  if (!latest) await nextFrame(3000);
  // Give the capturer a moment to deliver the frame that reflects the overlay being hidden.
  await nextFrame(400);
  if (!latest) throw new Error('no frame from screen stream');
  const scale = Math.min(1, maxWidth / latest.displayWidth);
  const width = Math.round(latest.displayWidth * scale);
  const height = Math.round(latest.displayHeight * scale);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').drawImage(latest, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { id, jpeg: await blob.arrayBuffer(), width, height };
}

// Mean relative luminance (sRGB, 0 to 1) of a region given as fractions of the screen.
const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
async function sample({ id, sourceId: wanted, region }) {
  await ensureStream(wanted);
  if (!latest) await nextFrame(800);
  if (!latest) throw new Error('no frame from screen stream');
  const fw = latest.displayWidth;
  const fh = latest.displayHeight;
  const sx = Math.max(0, Math.min(fw - 1, Math.round(region.x * fw)));
  const sy = Math.max(0, Math.min(fh - 1, Math.round(region.y * fh)));
  const w = Math.max(1, Math.min(fw - sx, Math.round(region.w * fw)));
  const h = Math.max(1, Math.min(fh - sy, Math.round(region.h * fh)));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(latest, sx, sy, w, h, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += 0.2126 * linear(data[i] / 255) + 0.7152 * linear(data[i + 1] / 255) + 0.0722 * linear(data[i + 2] / 255);
  return { id, luma: sum / (w * h) };
}

ipcRenderer.on('capture:sample', (_event, request) => {
  sample(request)
    .then((reply) => ipcRenderer.send('capture:luma', reply))
    .catch((err) => ipcRenderer.send('capture:luma', { id: request.id, error: String(err?.message ?? err ?? 'sample failed') }));
});

ipcRenderer.on('capture:grab', (_event, request) => {
  grab(request)
    .then((frame) => ipcRenderer.send('capture:frame', frame))
    .catch((err) => ipcRenderer.send('capture:frame', { id: request.id, error: String(err?.message ?? err ?? 'capture failed') }));
});
