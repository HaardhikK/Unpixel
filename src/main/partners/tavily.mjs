// Tavily client: research passages, reference picture URLs and the YouTube title search.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEV, keys, ROOT } from '../config.mjs';
import { log } from '../log.mjs';
import { isAbort, parseJson, readText, withTimeout } from './http.mjs';

const ENDPOINT = 'https://api.tavily.com/search';
const MAX_RESPONSE = 2 * 1024 * 1024;
const PASSAGE_CHARS = 900;
const TOTAL_CHARS = 7000;

const REFERENCE_DOMAINS = [
  'britannica.com', 'en.wikipedia.org', 'nasa.gov', 'khanacademy.org', 'nationalgeographic.com',
  'bbc.co.uk', 'smithsonianmag.com', 'history.com', 'investopedia.com', 'mathsisfun.com', 'howstuffworks.com',
];

const PAPER_DOMAINS = ['arxiv.org', 'semanticscholar.org', 'paperswithcode.com', 'en.wikipedia.org', 'research.google', 'proceedings.neurips.cc'];

const IMAGE_DOMAINS = ['wikipedia.org', 'wikimedia.org', 'britannica.com', 'nationalgeographic.com', 'smithsonianmag.com', 'nasa.gov'];

class TavilyError extends Error {
  constructor(message, { status = 0, code = 'error' } = {}) {
    super(message);
    this.name = 'TavilyError';
    this.partner = 'tavily';
    this.status = status;
    this.code = code;
  }
}

// Picture URLs for a subject from reference sites, best first (web addresses only; nothing is fetched here).
// Open image search mostly returns watermarked stock photos, which make poor drawing references.
export async function findImages(query, { signal, timeoutMs = 5000 } = {}) {
  const j = await post({ query: query.slice(0, 380), search_depth: 'basic', max_results: 5, include_images: true, include_domains: IMAGE_DOMAINS }, signal, timeoutMs);
  return (Array.isArray(j?.images) ? j.images : [])
    .map((i) => (typeof i === 'string' ? i : i?.url))
    .filter((u) => typeof u === 'string' && u.length <= 2000 && /^https?:\/\//.test(u));
}

// Dev runs keep each search's response on disk, so repeating a test question costs no search credit.
const devCache = path.join(ROOT, 'cache', 'tavily');
const devKey = (body) => path.join(devCache, `${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}.json`);

async function post(body, signal, timeoutMs) {
  if (DEV) {
    const kept = parseJson(await readFile(devKey(body), 'utf8').catch(() => ''));
    if (kept) return kept;
    const fresh = await postLive(body, signal, timeoutMs);
    mkdir(devCache, { recursive: true }).then(() => writeFile(devKey(body), JSON.stringify(fresh))).catch((err) => log('search cache write failed:', err.message));
    return fresh;
  }
  return postLive(body, signal, timeoutMs);
}

async function postLive(body, signal, timeoutMs) {
  if (!keys.tavily) throw new TavilyError('TAVILY_API_KEY is not set', { code: 'auth' });
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${keys.tavily}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: withTimeout(signal, timeoutMs),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new TavilyError(isAbort(err) ? 'timed out' : `network: ${err.message}`, { code: isAbort(err) ? 'timeout' : 'network' });
  }
  const j = parseJson(await readText(res, MAX_RESPONSE));
  if (!res.ok) throw new TavilyError(`${res.status} ${String(j?.detail?.error ?? j?.error ?? res.statusText).slice(0, 200)}`, { status: res.status });
  return j;
}

// Raw results of an exact-title search on youtube.com ({ url, title, ... }), for matching a browser window's video.
export async function findVideos(title, { signal, timeoutMs } = {}) {
  const j = await post({ query: `"${title.replace(/"/g, '')}"`, search_depth: 'basic', max_results: 5, include_domains: ['youtube.com'] }, signal, timeoutMs);
  return Array.isArray(j?.results) ? j.results : [];
}

async function search(query, { signal, timeoutMs = 8000, ...opts } = {}) {
  const j = await post({ query: query.slice(0, 380), search_depth: 'basic', max_results: 5, ...opts }, signal, timeoutMs);
  const results = Array.isArray(j?.results) ? j.results : [];
  return results
    .filter((r) => typeof r?.url === 'string' && /^https?:\/\//.test(r.url) && typeof r.content === 'string')
    .map((r) => ({ title: String(r.title ?? '').slice(0, 200), url: r.url.slice(0, 500), content: r.content, score: Number(r.score) || 0 }));
}

const words = (text) => new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);

function similar(a, b) {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size)) > 0.7;
}

function clip(text) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= PASSAGE_CHARS) return clean;
  const cut = clean.slice(0, PASSAGE_CHARS);
  const stop = cut.lastIndexOf('. ');
  return stop > PASSAGE_CHARS / 2 ? cut.slice(0, stop + 1) : `${cut}…`;
}

// A few searches in parallel; a failed search only narrows the result.
// `subject` names the thing when the question alone does not; `title` adds the screen's context.
// `document`: the screen shows a paper or article, of which only one page is visible; one search then fetches its
// abstract and summaries, so the answer covers the whole work.
export async function research(question, { subject, title, document = false, signal } = {}) {
  const topic = (subject || question).trim();
  const work = topic.replace(/\b(the |research |scientific )?(paper|article|pdf|study)\b/gi, '').trim() || topic;
  const queries = document && subject
    ? [
      [`"${work}" paper abstract`, { include_domains: PAPER_DOMAINS }],
      [`${work} explained simply`, {}],
      [`${work} summary key ideas`, {}],
    ]
    : [
      [title ? `${question} ${title}` : question, {}],
      [subject ? `how ${subject} works` : `${question} explained simply`, {}],
      [topic, { include_domains: REFERENCE_DOMAINS }],
    ];
  if (subject && !(document && subject)) queries.push([`${subject} key facts`, {}]);

  const settled = await Promise.allSettled(queries.map(([q, opts]) => search(q, { ...opts, signal })));
  if (signal?.aborted) throw signal.reason;
  const all = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : [])).sort((a, b) => b.score - a.score);
  if (!all.length && settled.every((s) => s.status === 'rejected')) throw settled[0].reason;

  const passages = [];
  const seen = new Set();
  let total = 0;
  for (const r of all) {
    if (seen.has(r.url)) continue;
    const text = clip(r.content);
    const bag = words(text);
    if (text.length < 80 || passages.some((p) => similar(p.bag, bag))) continue;
    if (total + text.length > TOTAL_CHARS) break;
    seen.add(r.url);
    passages.push({ title: r.title, url: r.url, text, bag });
    total += text.length;
  }
  return passages.map(({ bag, ...p }) => p);
}
