import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { keys, ROOT } from '../config.mjs';
import { draw } from '../partners/espresso.mjs';
import { decide, imagePart, mimeOf } from '../partners/gemini.mjs';
import { isAbort, parseJson, readText, withTimeout } from '../partners/http.mjs';
import { labelNames } from './check.mjs';
import { log } from '../log.mjs';
import { MODELS } from '../models.mjs';
import { LAYERS_DECIDE_MS, LAYERS_DRAW_MS, LAYERS_EDIT_MS, LAYERS_VERIFY_MS } from '../timing.mjs';

// Extra F13 pictures of the same object in the same view: `interior` (a cutaway, shown under an X-ray lens)
// and `exploded` (taken apart along its axis). F13 redraws a reference faithfully but does not edit it, so the
// Gemini image model first edits the exterior into the cutaway / exploded view, and F13 redraws that edit with
// part names. The edit is only ever a reference; what is shown is F13's drawing.

// Measured on 18 subjects: engines, organs, devices, rocket, piano, volcano 0.92+; mango 0.57, apple 0.62,
// office building 0.63, oak 0.71, bicycle 0.54, landmarks below 0.3. Take-apart: machines 0.81+, all else 0.21-.
const INTERIOR_PASS = 0.75;
const EXPLODE_PASS = 0.5;
// Good pictures scored 0.58-0.83, wrong subjects 0.11-0.22 (same scale as check.mjs).
const PICTURE_PASS = 0.4;
// The layer really shows the view asked for (cutaway or exploded).
const VIEW_PASS = 0.5;
// Measured: a cutaway that lines up scores 0.90-0.99; one that moved or changed shape falls well below.
const ALIGN_PASS = 0.8;
const ALPHA_ON = 32;
const breathe = () => new Promise((resolve) => setImmediate(resolve));
const GRID = 160;

class LayerError extends Error {
  constructor(message, code = 'error') {
    super(message);
    this.name = 'LayerError';
    this.code = code;
  }
}

// ---------- PNG (8-bit, non-interlaced) without native code ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = zlib.crc32 ?? ((buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
});

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

// -> { width, height, channels, data } with one byte per channel, rows unfiltered.
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new LayerError('not a PNG', 'invalid');
  let pos = 8;
  let width = 0, height = 0, depth = 0, type = -1, interlace = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      depth = body[8]; type = body[9]; interlace = body[12];
    } else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  const channels = CHANNELS[type];
  if (depth !== 8 || !channels || interlace) throw new LayerError(`unsupported PNG (depth ${depth}, type ${type}, interlace ${interlace})`, 'unsupported');
  if (!width || !height || width * height > 40e6) throw new LayerError('bad PNG size', 'invalid');
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (width * channels + 1) * height + 1 });
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new LayerError('truncated PNG', 'invalid');
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[row + x - channels] : 0;
      const b = y ? data[row - stride + x] : 0;
      const c = y && x >= channels ? data[row - stride + x - channels] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[row + x] = v & 0xff;
    }
  }
  return { width, height, channels, data };
}

export function encodePngRgb({ width, height, data }) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const chunk = (name, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(name, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// A transparent picture laid on white: the image model edits a plain picture far better than one with alpha.
function onWhite(img) {
  const { width, height, channels, data } = img;
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0, j = 0; i < data.length; i += channels, j += 3) {
    const gray = channels < 3;
    const r = data[i], g = gray ? r : data[i + 1], b = gray ? r : data[i + 2];
    const a = channels === 4 ? data[i + 3] : channels === 2 ? data[i + 1] : 255;
    out[j] = (r * a + 255 * (255 - a)) / 255;
    out[j + 1] = (g * a + 255 * (255 - a)) / 255;
    out[j + 2] = (b * a + 255 * (255 - a)) / 255;
  }
  return { width, height, data: out };
}

// Where the object is: alpha when the picture has it, otherwise anything clearly not white.
function isOn(img, x, y) {
  const { width, channels, data } = img;
  const i = (y * width + x) * channels;
  if (channels === 4) return data[i + 3] > ALPHA_ON;
  if (channels === 2) return data[i + 1] > ALPHA_ON;
  const r = data[i], g = channels === 3 ? data[i + 1] : r, b = channels === 3 ? data[i + 2] : r;
  return 765 - (r + g + b) > 60;
}

// The object's mask on a grid of `GRID` columns, and its bounding box in grid cells.
export function maskOf(img, cols = GRID) {
  const rows = Math.max(1, Math.round((cols * img.height) / img.width));
  const bits = new Uint8Array(cols * rows);
  let x0 = cols, y0 = rows, x1 = -1, y1 = -1;
  for (let gy = 0; gy < rows; gy++) {
    const py = Math.min(img.height - 1, Math.floor(((gy + 0.5) * img.height) / rows));
    for (let gx = 0; gx < cols; gx++) {
      const px = Math.min(img.width - 1, Math.floor(((gx + 0.5) * img.width) / cols));
      if (!isOn(img, px, py)) continue;
      bits[gy * cols + gx] = 1;
      if (gx < x0) x0 = gx; if (gx > x1) x1 = gx;
      if (gy < y0) y0 = gy; if (gy > y1) y1 = gy;
    }
  }
  return { cols, rows, bits, box: x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

// Intersection over union of two silhouettes, placed the way the overlay places a layer: in the same frame
// when both share the drawing's viewBox (`frame`), else the second fitted into the first one's box (`box`).
export function maskIoU(a, b, fit = 'frame') {
  if (!a.box || !b.box) return 0;
  let inter = 0, union = 0;
  let k, ox, oy;
  if (fit === 'box') {
    k = Math.min(a.box.w / b.box.w, a.box.h / b.box.h);
    ox = a.box.x + a.box.w / 2 - k * (b.box.x + b.box.w / 2);
    oy = a.box.y + a.box.h / 2 - k * (b.box.y + b.box.h / 2);
  }
  for (let y = 0; y < a.rows; y++) {
    for (let x = 0; x < a.cols; x++) {
      let bx, by;
      if (fit === 'box') { bx = Math.floor((x + 0.5 - ox) / k); by = Math.floor((y + 0.5 - oy) / k); }
      else { bx = Math.floor(((x + 0.5) * b.cols) / a.cols); by = Math.floor(((y + 0.5) * b.rows) / a.rows); }
      const inA = a.bits[y * a.cols + x] === 1;
      const inB = bx >= 0 && by >= 0 && bx < b.cols && by < b.rows && b.bits[by * b.cols + bx] === 1;
      if (inA && inB) inter++;
      if (inA || inB) union++;
    }
  }
  return union ? inter / union : 0;
}

const viewBoxOf = (svg) => String(svg ?? '').match(/viewBox="([^"]+)"/)?.[1]?.trim() ?? '';

// ---------- deciding ----------

const QUESTIONS = {
  interior: { type: 'noul', instructions: 'Seen from outside, does this thing hide internal parts that a learner would want to see through an X-ray or cutaway view (distinct named components, chambers or mechanisms inside a shell or casing), rather than being solid, hollow and empty, or the same material all the way through?' },
  explode: { type: 'noul', instructions: 'Is this a manufactured machine or device assembled from separate rigid parts that a mechanic could take apart and lay out as an exploded-view assembly drawing (a living thing, a building, a landmark, a natural object or a single-piece object is not)?' },
  opened: { type: 'noul', instructions: 'Does the picture already show the inside of the thing (a cutaway, a cut-open shell, a cross-section or a transparent view with internal parts visible), rather than only its outside?' },
  axis: {
    type: 'choice',
    instructions: 'If its parts were pulled apart in an exploded view, along which direction would they separate in a standard side or front picture of it?',
    criteria: {
      horizontal: 'Along a long horizontal shaft or centre line, front to back (jet engine, drill, pen, gearbox shaft, rocket lying on its side).',
      vertical: 'Stacked top to bottom (car engine: oil pan, block, head, cover; a layered stack; a standing rocket; a phone seen from the front).',
    },
  },
};

export function readDecision(answers) {
  const p = (k) => Number(answers?.[k]?.noul) || 0;
  // A picture that is already a cutaway gains nothing from an X-ray lens over it.
  const interior = p('interior') >= INTERIOR_PASS && p('opened') < 0.5;
  const explode = p('explode') >= EXPLODE_PASS;
  const choice = answers?.axis?.choice;
  return { interior, explode, axis: explode ? (choice === 'vertical' ? 'vertical' : 'horizontal') : null };
}

const NONE = Object.freeze({ interior: false, explode: false, axis: null });

// Which extra layers the subject deserves. Never throws: no answer in time means no layers.
export async function decideLayers({ subject, request, png, signal }) {
  const thing = clean(subject || request, 120);
  if (!thing) return { ...NONE };
  try {
    const answers = await decide(`Subject of the picture: ${thing}${request && request !== subject ? ` (drawn as: ${clean(request, 160)})` : ''}`, QUESTIONS, {
      ...(png && mimeOf(png) && { image: png }), signal, timeoutMs: LAYERS_DECIDE_MS,
    });
    return readDecision(answers);
  } catch {
    return { ...NONE };
  }
}

// ---------- making ----------

const clean = (s, max) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const bare = (s) => clean(s, 120).replace(/^(?:cutaway of|exploded view of|cross-section of)\s+/i, '').split(',')[0].trim();

export function editPrompt(layer, subject, axis) {
  const keep = 'Keep exactly the same camera angle, the same scale and the same position in the frame as the original picture, and the same overall outline, so the two pictures line up when laid on top of each other.';
  const plain = 'Plain pure white background, realistic studio photograph style, no text, no labels, no arrows, no numbers, no people, no hands.';
  if (layer === 'interior') {
    return `Edit this picture of ${subject} into a technical cutaway of the very same object. ${keep} Cut away the near side of the outer casing, shell or wall (about the front half) so the internal parts, chambers and mechanisms inside are clearly visible in their real places, while the rest of the outer shell stays as it is around them. ${plain}`;
  }
  const dir = axis === 'vertical'
    ? 'Lift each cover, layer and internal component straight up from the one below it, in their real order from bottom to top, with clear gaps between them'
    : 'Lift the outer casing or covers off (split lengthwise into an upper and a lower half, moved straight up and straight down) and slide the internal working components apart along the main horizontal centre line, in their real order, with clear gaps between them';
  return `Edit this picture of ${subject} into an exploded-view assembly picture of the very same object, seen from exactly the same camera angle and at the same scale. Take it apart into its 6 to 10 main components, including the internal working parts, not only the outer shell. ${dir}. Every component keeps its real shape. Keep the whole layout centred where the object was and every part fully inside the frame with a margin. ${plain}`;
}

function drawRequest(layer, subject) {
  return layer === 'interior'
    ? `cutaway of ${subject}, same view, revealing the internal parts`
    : `exploded view of ${subject}, same view, its main parts pulled apart`;
}

async function editImage({ image, prompt, signal }) {
  if (!keys.gemini) throw new LayerError('GEMINI_API_KEY is not set', 'auth');
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELS.image}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': keys.gemini, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [imagePart(image), { text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'] } }),
      signal: withTimeout(signal, LAYERS_EDIT_MS),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new LayerError(isAbort(err) ? 'image edit timed out' : `image edit network: ${err.message}`, isAbort(err) ? 'timeout' : 'network');
  }
  const j = parseJson(await readText(res, 16 * 1024 * 1024).catch(() => ''));
  if (!res.ok) throw new LayerError(`image edit ${res.status} ${String(j?.error?.message ?? '').slice(0, 200)}`, res.status === 429 ? 'rate_limited' : 'edit_failed');
  const data = j?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData.data;
  const out = data ? Buffer.from(data, 'base64') : null;
  if (!out || !mimeOf(out)) throw new LayerError('image edit returned no picture', 'edit_failed');
  return out;
}

// One decision call: right subject, and the view really is the one asked for.
async function verify({ layer, png, subject, signal }) {
  const view = layer === 'interior'
    ? { type: 'noul', instructions: 'Does this picture show the inside of the object, with internal parts, chambers or mechanisms visibly revealed (a cutaway or cut-open view), rather than only its closed outside?' }
    : { type: 'noul', instructions: 'Is this an exploded view: the object taken apart, its components clearly separated from each other with gaps, rather than one assembled object?' };
  const answers = await decide(`A picture drawn for a teaching app. It was requested as: "${drawRequest(layer, subject)}".`, {
    correct: { type: 'noul', instructions: 'Does this picture clearly and correctly show the requested thing, with no obvious factual error such as a wrong object, a wrong number of major parts or parts in impossible places? Style and simplification do not matter.' },
    view,
  }, { image: png, signal, timeoutMs: LAYERS_VERIFY_MS });
  return { correct: Number(answers.correct?.noul) || 0, view: Number(answers.view?.noul) || 0 };
}

const cacheDir = path.join(ROOT, 'cache', 'layers');
export function cacheKey({ subject, request, layer, exteriorPng, prompt = '' }) {
  const ext = exteriorPng ? createHash('sha256').update(exteriorPng).digest('hex').slice(0, 16) : '';
  return createHash('sha256').update(JSON.stringify([2, clean(subject, 200).toLowerCase(), clean(request, 400).toLowerCase(), layer, ext, prompt])).digest('hex').slice(0, 32);
}

async function readCached(key) {
  const file = path.join(cacheDir, key);
  const meta = parseJson(await readFile(`${file}.json`, 'utf8').catch(() => ''));
  if (!meta?.svg) return null;
  const [svg, png] = await Promise.all([readFile(`${file}.svg`, 'utf8').catch(() => null), readFile(`${file}.png`).catch(() => null)]);
  return svg && png ? { ...meta, svg, png } : null;
}

async function writeCached(key, { svg, png, edit, ...meta }) {
  await mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, key);
  await Promise.all([writeFile(`${file}.svg`, svg), writeFile(`${file}.png`, png), edit && writeFile(`${file}.edit${mimeOf(edit) === 'image/jpeg' ? '.jpg' : '.png'}`, edit)]);
  await writeFile(`${file}.json.tmp`, JSON.stringify({ ...meta, svg: true }));
  await rename(`${file}.json.tmp`, `${file}.json`);
}

async function makeOne({ layer, subject, request, exteriorPng, exteriorSvg, exteriorMask, axis, signal, trace }) {
  const started = Date.now();
  const prompt = editPrompt(layer, subject, axis);
  const key = cacheKey({ subject, request, layer, exteriorPng, prompt });
  const hit = await readCached(key);
  if (hit) return { ...hit, ms: Date.now() - started, cached: true };

  // Each stage's time goes on `trace` (`<stage>Ms`), and the stage that failed as `failedAt`.
  const stage = async (name, fn) => {
    const t = Date.now();
    try {
      return await fn();
    } catch (err) {
      trace.failedAt ??= name;
      throw err;
    } finally {
      trace[`${name}Ms`] = Date.now() - t;
    }
  };
  const fail = (name, err) => {
    trace.failedAt ??= name;
    throw err;
  };

  // The image model sees the exterior on white; the cutaway it returns is the reference F13 redraws.
  // Picture decoding is synchronous work: the event loop gets a turn before each piece, so speech keeps flowing.
  await breathe();
  let reference = exteriorPng;
  try { reference = encodePngRgb(onWhite(decodePng(exteriorPng))); } catch { /* not a PNG we read: send as it is */ }
  const edit = await stage('edit', () => editImage({ image: reference, prompt, signal }));
  trace.edit = edit;

  const out = await stage('draw', () => draw({ request: drawRequest(layer, subject), labels: true, photo: true, image: edit, signal: withTimeout(signal, LAYERS_DRAW_MS) }));
  if (!out.png) fail('draw', new LayerError('F13 returned no picture', 'no_picture'));

  let iou = null;
  if (layer === 'interior' && exteriorMask) {
    await stage('align', async () => {
      let mine;
      await breathe();
      try { mine = maskOf(decodePng(out.png)); } catch { mine = null; }
      if (mine) {
        const fit = viewBoxOf(out.svg) && viewBoxOf(out.svg) === viewBoxOf(exteriorSvg) ? 'frame' : 'box';
        iou = maskIoU(exteriorMask, mine, fit);
        trace.fit = fit;
        trace.iou = iou;
        if (iou < ALIGN_PASS) throw Object.assign(new LayerError(`interior does not line up (IoU ${iou.toFixed(2)})`, 'misaligned'), { iou });
      }
    });
  }
  trace.iou = iou;
  // A check that does not answer in time does not block the layer: its reference was already the right view.
  const v = await stage('verify', () => verify({ layer, png: out.png, subject, signal }).catch((err) => {
    if (signal?.aborted) throw err;
    return null;
  }));
  trace.verify = v;
  if (v && v.correct < PICTURE_PASS) fail('verify', new LayerError(`wrong subject (p=${v.correct.toFixed(2)})`, 'wrong_subject'));
  if (v && v.view < VIEW_PASS) fail('verify', new LayerError(`not a ${layer} view (p=${v.view.toFixed(2)})`, 'wrong_view'));

  const result = { svg: out.svg, png: out.png, pngViewBox: viewBoxOf(out.svg), parts: labelNames(out.svg), iou };
  await writeCached(key, { ...result, edit }).catch((err) => log('layer cache write failed:', err.message));
  return { ...result, ms: Date.now() - started, cached: false };
}

// Makes the wanted layers side by side (two F13 requests at most) and reports each through onLayer as it
// finishes. Resolves with one result per layer; never rejects except when `signal` aborts.
export async function makeLayers({ subject, request, exteriorPng, exteriorSvg, want = {}, axis = null, signal, onLayer = () => {} }) {
  const thing = bare(subject || request);
  if (!thing) throw new LayerError('no subject', 'invalid');
  if (!Buffer.isBuffer(exteriorPng) || !mimeOf(exteriorPng)) throw new LayerError('exterior picture missing', 'invalid');
  let exteriorMask = null;
  await breathe();
  try { exteriorMask = maskOf(decodePng(exteriorPng)); } catch { /* alignment cannot be measured; the overlay checks boxes */ }
  const layers = [want.interior && 'interior', want.explode && 'exploded'].filter(Boolean);
  return Promise.all(layers.map(async (layer) => {
    const started = Date.now();
    const trace = {};
    try {
      const r = await makeOne({ layer, subject: thing, request: clean(request, 300), exteriorPng, exteriorSvg, exteriorMask, axis: axis ?? 'horizontal', signal, trace });
      const done = { layer, status: 'ready', svg: r.svg, png: r.png, pngViewBox: r.pngViewBox, parts: r.parts, ms: r.ms, iou: r.iou ?? null, cached: !!r.cached };
      if (!signal?.aborted) onLayer(done);
      return { ...done, trace, timing: timingOf(trace, done.cached) };
    } catch (err) {
      if (signal?.aborted) throw err;
      const failed = { layer, status: 'failed', ms: Date.now() - started, reason: err.code ?? 'error', detail: String(err.message).slice(0, 200), ...(err.iou != null && { iou: err.iou }) };
      onLayer(failed);
      return { ...failed, trace, timing: timingOf(trace, false) };
    }
  }));
}

// A layer's stage times for the trace, without its pictures: edit, F13 redraw, alignment and view check (checkMs
// is the two checks together), the IoU and the stage that failed. A cached layer ran none of them.
function timingOf(t, cached) {
  const checkMs = t.alignMs != null || t.verifyMs != null ? (t.alignMs ?? 0) + (t.verifyMs ?? 0) : null;
  return {
    cached, editMs: t.editMs ?? null, drawMs: t.drawMs ?? null, alignMs: t.alignMs ?? null, verifyMs: t.verifyMs ?? null, checkMs,
    iou: t.iou ?? null, fit: t.fit ?? null, verify: t.verify ?? null, failedAt: t.failedAt ?? null,
  };
}
