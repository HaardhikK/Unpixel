import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { ROOT } from '../config.mjs';
import { log } from '../log.mjs';
import { MODELS } from '../models.mjs';
import { decide, generateImage, mimeOf } from '../partners/gemini.mjs';
import { withTimeout } from '../partners/http.mjs';
import { findImages } from '../partners/tavily.mjs';
import { DOWNLOAD_MS, IMAGE_MODEL_MS, IMAGE_SEARCH_MS, PREFER_SEARCH_MS, REFERENCE_MS } from '../timing.mjs';

// F13 draws far faster and more faithfully from a reference picture than from words alone. The reference is
// only ever sent to F13; what the learner sees is always F13's drawing of it.
const MAX_BYTES = 5 * 1024 * 1024;
const CANDIDATES = 4;
const USABLE = 0.6;

// Addresses a web picture may never come from: loopback, private, link-local and similar ranges.
const PRIVATE = [/^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^(::1|::|fc|fd|fe8|fe9|fea|feb)/i, /^::ffff:(127|10|192\.168|169\.254)\./i];
export async function publicHttps(raw) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.local$|\.internal$/i.test(host)) return false;
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  return addresses.length > 0 && addresses.every(({ address }) => !PRIVATE.some((r) => r.test(address)));
}

// Web pictures are untrusted bytes: public https addresses only (also after redirects), image types only,
// bounded in size and time.
async function download(url, signal) {
  if (!(await publicHttps(url))) throw new Error('not a public https address');
  const res = await fetch(url, { signal: withTimeout(signal, DOWNLOAD_MS), redirect: 'follow', headers: { Accept: 'image/jpeg,image/png,image/webp', 'User-Agent': 'Unpixel/0.1 (desktop learning app)' } });
  if (!res.ok || (res.url && res.url !== url && !(await publicHttps(res.url)))) {
    await res.body?.cancel();
    throw new Error(`download ${res.status}`);
  }
  if (!/^image\/(jpeg|png|webp)\b/i.test(res.headers.get('content-type') ?? '')) {
    await res.body?.cancel();
    throw new Error('not a picture');
  }
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_BYTES) {
    await res.body?.cancel();
    throw new Error('picture too large');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('picture too large');
    chunks.push(chunk);
  }
  const image = Buffer.concat(chunks);
  if (!mimeOf(image)) throw new Error('not a picture');
  return image;
}

async function usable(image, subject, figure, signal) {
  const answers = await decide(`Candidate reference picture for drawing: "${subject}".`, {
    usable: figure
      ? { type: 'noul', instructions: 'Is this a clear published diagram or figure of exactly that structure, with its blocks and arrows readable, not a photograph or an unrelated chart?' }
      : { type: 'noul', instructions: 'Is this a photograph (not a diagram, drawing, map or chart) that clearly shows exactly that thing, one main subject seen whole, without heavy text or watermarks?' },
  }, { image, signal });
  return Number(answers.usable?.noul) || 0;
}

// Source A: a real picture from the web: the first of a few candidates (checked in parallel) that passes.
// A figure is looked for as a diagram of the structure with its parts ("the Transformer model architecture,
// encoder and decoder stacks" -> "the Transformer model architecture encoder and decoder stacks diagram").
async function fromSearch(subject, figure, signal) {
  // The thing itself, without the view words ("the Brandenburg Gate, front view" -> "the Brandenburg Gate").
  const query = figure ? `${subject.replace(/,/g, ' ')} diagram` : subject.split(',')[0];
  const urls = (await findImages(query, { signal, timeoutMs: IMAGE_SEARCH_MS })).slice(0, CANDIDATES);
  return new Promise((resolve) => {
    let left = urls.length;
    if (!left) resolve(null);
    for (const url of urls) {
      (async () => {
        const image = await download(url, signal);
        const score = await usable(image, subject, figure, signal);
        if (score >= USABLE) resolve({ image, source: `search ${new URL(url).hostname}`, score });
      })().catch(() => {}).finally(() => --left || resolve(null));
    }
  });
}

// Source B: a generated reference picture.
async function fromModel(subject, signal) {
  const image = await generateImage({
    model: MODELS.image,
    prompt: `A clear, realistic reference photograph of ${subject}, seen from the outside and fully assembled. The whole thing, one main subject, plain uncluttered background, no people, no text, no signs, no captions.`,
    signal,
    timeoutMs: IMAGE_MODEL_MS,
  });
  return { image, source: 'generated' };
}

// The reference picture for a subject, or null. Search and generation start together; a real picture is
// preferred when it passes within a few seconds, otherwise the generated one is used.
// Measured over four subjects: both take about 3 s; F13 then needs 11-15 s, against 17-24 s from words.
// The reference found for a subject is kept on disk: the same words then reach F13 with the same picture,
// so its cached drawing is used again (a follow-up about the same thing gets its picture at once).
const cacheDir = path.join(ROOT, 'cache', 'reference');
const cacheFile = (subject, figure) => path.join(cacheDir, createHash('sha256').update(`${figure ? 'figure:' : ''}${subject.trim().toLowerCase()}`).digest('hex').slice(0, 32));

// Never waits longer than `timeoutMs`: a lookup still running then is left to finish into the cache.
export async function findReference(subject, { timeoutMs = REFERENCE_MS, ...options } = {}) {
  const file = cacheFile(subject, !!options.figure);
  const kept = await readFile(`${file}.img`).catch(() => null);
  if (kept && mimeOf(kept)) return { image: kept, source: `kept ${await readFile(`${file}.src`, 'utf8').catch(() => '')}`.trim() };
  const searching = lookUp(subject, options).then((found) => {
    if (found) mkdir(cacheDir, { recursive: true }).then(() => Promise.all([atomicWrite(`${file}.src`, found.source), atomicWrite(`${file}.img`, found.image)])).catch((err) => log('reference cache write failed:', err.message));
    return found;
  });
  return Promise.race([searching, new Promise((resolve) => setTimeout(resolve, timeoutMs, null))]);
}

// A cache file is written whole or not at all, so a crash never leaves a truncated picture to be served.
async function atomicWrite(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

// A figure is only ever taken from the web: a generated one would invent the structure.
async function lookUp(subject, { figure = false, signal } = {}) {
  if (figure) return fromSearch(subject, true, signal).catch(() => null);
  const ctrl = new AbortController();
  const sig = AbortSignal.any([signal, ctrl.signal].filter(Boolean));
  const search = fromSearch(subject, false, sig).catch(() => null);
  const generated = fromModel(subject, sig).catch(() => null);
  try {
    const early = await Promise.race([search, new Promise((resolve) => setTimeout(resolve, PREFER_SEARCH_MS, null))]);
    return early ?? (await generated) ?? (await search);
  } finally {
    ctrl.abort();
  }
}
