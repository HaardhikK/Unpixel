// F13 Espresso client: queued and shared requests, an on-disk cache by request, and words F13 refused never sent again.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { espresso, keys, ROOT } from '../config.mjs';
import { log } from '../log.mjs';
import { F13_GAP_MS, F13_MS, F13_RETRY_MS } from '../timing.mjs';
import { isAbort, parseJson, readText, withTimeout } from './http.mjs';

// Measured: three requests with reference pictures at once, started 0.6 s apart, all came back (no 429) in
// 19.9 s against 36.6 s one after another.
const MAX_INFLIGHT = 3;
const MAX_RESPONSE = 24 * 1024 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_REQUEST_CHARS = 8000;

class EspressoError extends Error {
  constructor(message, { status = 0, code = 'error' } = {}) {
    super(message);
    this.name = 'EspressoError';
    this.partner = 'espresso';
    this.status = status;
    this.code = code;
  }
}

const CODES = { 400: 'invalid', 401: 'auth', 422: 'unsupported', 429: 'rate_limited', 502: 'generation_failed', 504: 'timeout' };
// The same words are never sent again after these.
const FINAL = new Set(['unsupported', 'generation_failed']);

const cacheDir = path.join(ROOT, 'cache', 'espresso');
let tail = Promise.resolve();
let lastStart = 0;
const refused = new Map();
const inflight = new Map();

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });

let running = 0;
const slotWaiters = [];
const freeSlot = () => {
  running--;
  slotWaiters.shift()?.();
};

// Up to MAX_INFLIGHT requests at once, started in the order asked and at least F13_GAP_MS apart; a waiter that
// aborts gives up its turn.
function enqueue(task, signal) {
  const start = tail.then(async () => {
    if (signal?.aborted) throw signal.reason;
    if (running >= MAX_INFLIGHT) await new Promise((resolve) => slotWaiters.push(resolve));
    running++;
    try {
      await sleep(Math.max(0, lastStart + F13_GAP_MS - Date.now()), signal);
    } catch (err) {
      freeSlot();
      throw err;
    }
    lastStart = Date.now();
  });
  tail = start.catch(() => {});
  return start.then(() => task().finally(freeSlot));
}

function cacheKey({ request, labels, photo, language, image }) {
  const imageHash = image ? createHash('sha256').update(image).digest('hex') : null;
  return createHash('sha256')
    .update(JSON.stringify([espresso.model, request, labels, photo, language, imageHash]))
    .digest('hex')
    .slice(0, 32);
}

// Synchronous so that callers' requests join the queue in the order they were made.
function readCache(key) {
  const file = path.join(cacheDir, key);
  const read = (ext, encoding) => {
    try {
      return readFileSync(`${file}.${ext}`, encoding);
    } catch {
      return null;
    }
  };
  const svg = read('svg', 'utf8');
  if (!svg) return null;
  const png = read('png');
  return { svg, ...(png && { png }) };
}

async function writeCache(key, { svg, png }) {
  await mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, key);
  // Each file is written whole or not at all; the SVG last, since it marks the entry as present.
  const whole = async (target, data) => {
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, target);
  };
  if (png) await whole(`${file}.png`, png);
  await whole(`${file}.svg`, svg);
}

function cleanSvg(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('<svg');
  const end = text.lastIndexOf('</svg>');
  return start >= 0 && end > start ? text.slice(start, end + 6) : null;
}

function decodePng(b64) {
  if (typeof b64 !== 'string' || !b64) return null;
  const buf = Buffer.from(b64, 'base64');
  return buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47 ? buf : null;
}

async function call(body, signal) {
  if (!keys.espresso || !espresso.baseUrl) throw new EspressoError('ESPRESSO_API_KEY or ESPRESSO_BASE_URL is not set', { code: 'auth' });
  let res;
  try {
    res = await fetch(`${espresso.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${keys.espresso}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: withTimeout(signal, F13_MS),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new EspressoError(isAbort(err) ? 'timed out' : `network: ${err.message}`, { code: isAbort(err) ? 'timeout' : 'network' });
  }
  const text = await readText(res, MAX_RESPONSE);
  const j = parseJson(text);
  if (!res.ok) {
    const message = String(j?.error?.message ?? res.statusText).slice(0, 300);
    throw new EspressoError(`${res.status} ${message}`, { status: res.status, code: CODES[res.status] ?? 'error' });
  }
  const svg = cleanSvg(j?.choices?.[0]?.message?.content);
  if (!svg) throw new EspressoError('response without an SVG', { code: 'bad_response' });
  const png = decodePng(j?.generated_image?.image?.b64_json);
  return { svg, ...(png && { png }) };
}

export async function draw({ request, labels = false, photo = false, language = 'en', image, signal }) {
  const words = String(request ?? '').trim();
  if (!words || words.length > MAX_REQUEST_CHARS) throw new EspressoError('request must be 1 to 8000 characters', { code: 'invalid' });
  if (image && image.length > MAX_IMAGE) throw new EspressoError('reference image over 5 MB', { code: 'invalid' });

  const fields = { request: words, labels: !!labels, photo: !!photo, language, image };
  const key = cacheKey(fields);
  const started = Date.now();

  const hit = readCache(key);
  if (hit) return { ...hit, ms: Date.now() - started, cached: true };
  if (refused.has(key)) throw refused.get(key);
  // The same words already on their way are shared, not sent twice. The request runs on its own signal and is
  // stopped only when every caller sharing it has given up; each caller keeps its own signal.
  let shared = inflight.get(key);
  if (!shared) {
    const ctrl = new AbortController();
    const content = image
      ? [{ type: 'text', text: words }, { type: 'image_url', image_url: { url: `data:${imageMime(image)};base64,${image.toString('base64')}` } }]
      : words;
    const body = { model: espresso.model, messages: [{ role: 'user', content }], labels: !!labels, photo: !!photo, language };
    const job = enqueue(async () => {
      const sent = Date.now();
      try {
        const out = await call(body, ctrl.signal).catch(async (err) => {
          if (err.code !== 'rate_limited') throw err;
          await sleep(F13_RETRY_MS, ctrl.signal);
          return call(body, ctrl.signal);
        });
        await writeCache(key, out).catch((err) => log('F13 cache write failed:', err.message));
        return { ...out, ms: Date.now() - sent, cached: false };
      } catch (err) {
        if (FINAL.has(err.code)) refused.set(key, err);
        throw err;
      }
    }, ctrl.signal);
    shared = { job, ctrl, users: 0 };
    inflight.set(key, shared);
    job.catch(() => {}).finally(() => inflight.delete(key));
  }
  return join(shared, signal);
}

function join(shared, signal) {
  shared.users++;
  if (!signal) return shared.job;
  const leave = () => {
    if (--shared.users <= 0) shared.ctrl.abort(signal.reason);
  };
  return Promise.race([
    shared.job,
    new Promise((_, reject) => {
      const quit = () => {
        leave();
        reject(signal.reason);
      };
      if (signal.aborted) return quit();
      signal.addEventListener('abort', quit, { once: true });
      shared.job.finally(() => signal.removeEventListener('abort', quit)).catch(() => {});
    }),
  ]);
}

function imageMime(buffer) {
  if (buffer[0] === 0x89) return 'image/png';
  if (buffer[0] === 0xff) return 'image/jpeg';
  return 'image/webp';
}
