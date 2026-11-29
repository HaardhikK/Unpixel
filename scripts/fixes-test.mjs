// Offline unit checks for the partner-side fixes (no network: fetch and the speech socket are stand-ins):
// a shared F13 request survives its first caller giving up, F13 cache files are written whole, a reference
// lookup never waits past its cap, web pictures only from public https addresses, a speech socket that never
// connects or goes quiet fails instead of hanging, and the cache folder is pruned oldest first.
// Run: node scripts/fixes-test.mjs
import './fixtures/keys.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const net = [];
let respond = async () => { throw new Error('network is off in this test'); };
globalThis.fetch = (url, init) => { net.push(String(url)); return respond(url, init); };
const stub = (code) => 'data:text/javascript,' + encodeURIComponent(code);
const STUBS = {
  '/partners/gemini.mjs': stub(`export const mimeOf = (b) => (b?.[0] === 0x89 ? 'image/png' : b?.[0] === 0xff ? 'image/jpeg' : null);
export const decide = async () => ({ usable: { noul: 0.9 } });
export const generateImage = () => new Promise(() => {});
export const imagePart = () => ({});`),
  '/partners/tavily.mjs': stub(`export const findImages = async () => globalThis.__images ?? [];`),
};
register(stub(`const STUBS = ${JSON.stringify(STUBS)};
const WS = ${JSON.stringify(stub(`import { EventEmitter } from 'node:events';
export default class FakeSocket extends EventEmitter { static OPEN = 1; static CONNECTING = 0; constructor() { super(); this.readyState = 0; } send() {} close() {} terminate() { this.readyState = 3; } }`))};
export async function resolve(spec, ctx, next) {
  if (spec === 'ws') return { url: WS, shortCircuit: true };
  const r = await next(spec, ctx);
  const hit = Object.keys(STUBS).find((k) => r.url.endsWith(k));
  return hit ? { url: STUBS[hit], shortCircuit: true } : r;
}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// two callers share one F13 request; the first gives up, the second still gets the picture.
{
  const { draw } = await import('../src/main/partners/espresso.mjs');
  const marker = `unpixel-fixes-test-${Date.now()}`;
  let calls = 0;
  let aborted = false;
  respond = async (url, init) => {
    calls++;
    init.signal?.addEventListener('abort', () => (aborted = true));
    await sleep(150);
    if (init.signal?.aborted) throw init.signal.reason;
    return new Response(JSON.stringify({ choices: [{ message: { content: `<svg viewBox="0 0 1 1"><!-- ${marker} --></svg>` } }] }), { status: 200 });
  };
  const first = new AbortController();
  const a = draw({ request: marker, signal: first.signal });
  const b = draw({ request: marker, signal: new AbortController().signal });
  await sleep(20);
  first.abort(new Error('first caller left'));
  await assert.rejects(a, /first caller left/);
  const out = await b;
  assert.ok(out.svg.includes(marker) && calls === 1 && !aborted, 'one request, not aborted, picture delivered to the caller still waiting');
  // Both callers leaving stops the request.
  respond = async (url, init) => { await sleep(2000); if (init.signal?.aborted) throw init.signal.reason; return new Response('{}'); };
  const c1 = new AbortController();
  const c2 = new AbortController();
  let stopped = false;
  const old = respond;
  respond = async (url, init) => { init.signal?.addEventListener('abort', () => (stopped = true)); return old(url, init); };
  const p1 = draw({ request: `${marker}-2`, signal: c1.signal }).catch(() => {});
  const p2 = draw({ request: `${marker}-2`, signal: c2.signal }).catch(() => {});
  // F13 requests start at least 0.6 s apart: wait until this one is on its way.
  await sleep(1300);
  c1.abort(new Error('x'));
  c2.abort(new Error('y'));
  await Promise.all([p1, p2]);
  await sleep(20);
  assert.ok(stopped, 'the request is stopped once every caller has left');
  // the cache entry was written whole: no temporary files left, the SVG readable.
  const dir = fileURLToPath(new URL('../cache/espresso/', import.meta.url));
  const names = await readdir(dir);
  assert.ok(!names.some((n) => n.endsWith('.tmp')), 'no half-written cache files');
  for (const n of names.filter((x) => x.endsWith('.svg'))) {
    const file = path.join(dir, n);
    if ((await stat(file)).mtimeMs > Date.now() - 60_000 && (await readFile(file, 'utf8')).includes(marker)) await rm(file);
  }
  console.log('ok   shared F13 request survives its first caller, stops when all leave; cache written whole');
}

// the reference lookup gives up at its cap; private or plain-http picture addresses are never fetched.
{
  const { findReference, publicHttps } = await import('../src/main/pipeline/reference.mjs');
  for (const [url, ok] of [['https://8.8.8.8/a.png', true], ['http://8.8.8.8/a.png', false], ['https://127.0.0.1/a.png', false], ['https://10.1.2.3/a.png', false],
    ['https://192.168.0.5/a.png', false], ['https://169.254.169.254/latest', false], ['https://[::1]/a.png', false], ['https://localhost/a.png', false], ['https://user:pw@8.8.8.8/', false], ['file:///c:/x.png', false]]) {
    assert.equal(await publicHttps(url), ok, url);
  }
  net.length = 0;
  respond = async () => { throw new Error('should not be fetched'); };
  globalThis.__images = ['https://127.0.0.1/a.png', 'http://8.8.8.8/b.png', 'https://169.254.169.254/c.png'];
  const t0 = Date.now();
  const found = await findReference(`unpixel test subject ${Date.now()}`, { timeoutMs: 300 });
  const took = Date.now() - t0;
  assert.equal(found, null);
  assert.ok(took >= 280 && took < 1000, `gave up at ${took} ms (generation never answers)`);
  assert.deepEqual(net, [], 'no private or plain-http picture was fetched');
  console.log(`ok   reference lookup capped (${took} ms); only public https pictures`);
}

// a speech socket that never connects fails within the connect limit; a session that goes quiet fails.
{
  const { speak } = await import('../src/main/partners/gradium.mjs');
  const t0 = Date.now();
  const s = speak();
  s.say('hello');
  s.end();
  await assert.rejects(s.done, /no connection within/);
  const took = Date.now() - t0;
  assert.ok(took >= 11900 && took < 13000, `connect timeout after ${took} ms`);
  const { createSpeech } = await import('../src/main/pipeline/speak.mjs');
  const quiet = new EventEmitter();
  quiet.say = () => {};
  quiet.end = () => {};
  quiet.done = new Promise(() => {});
  const speech = createSpeech({ emit() {}, trace() {}, first: quiet, stallMs: 300 });
  speech.say('A sentence that is never spoken.');
  speech.end();
  await assert.rejects(speech.done, /stalled/);
  console.log(`ok   no connection fails at ${took} ms; a silent session fails after its stall limit`);
}

// the cache is pruned oldest first to its size, only in its own folders; stale temporary files go.
{
  const { pruneCache } = await import('../src/main/pipeline/cache.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'unpixel-cache-'));
  try {
    await mkdir(path.join(root, 'espresso'), { recursive: true });
    await mkdir(path.join(root, 'smoke-user'), { recursive: true });
    const now = Date.now();
    const put = async (rel, kb, ageMin) => {
      const f = path.join(root, rel);
      await writeFile(f, Buffer.alloc(kb * 1024));
      const t = new Date(now - ageMin * 60_000);
      await utimes(f, t, t);
    };
    await put('espresso/old.svg', 400, 300);
    await put('espresso/mid.svg', 400, 200);
    await put('espresso/new.svg', 400, 1);
    await put('espresso/x.svg.1.tmp', 1, 120);
    await put('smoke-user/profile.bin', 2000, 900);
    const removed = await pruneCache(root, { maxBytes: 900 * 1024, now });
    const left = await readdir(path.join(root, 'espresso'));
    assert.deepEqual(left.sort(), ['mid.svg', 'new.svg'], `oldest removed first, stale temp file removed (${removed} removed)`);
    assert.ok((await readdir(path.join(root, 'smoke-user'))).length === 1, 'folders that are not caches are left alone');
    console.log('ok   cache pruned oldest first, temp files removed, other folders untouched');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

console.log('fixes ok');
process.exit(0);
