import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../config.mjs';

// Offline stand-in: plays a fixture from src/overlay/fixtures so the whole loop runs without the network.
const FIXTURES = path.join(ROOT, 'src', 'overlay', 'fixtures');
const THINKING_MS = 1500;
const CHARS_PER_SECOND = 14;

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });

async function pickFixture(text) {
  const names = (await readdir(FIXTURES).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
  const fixtures = await Promise.all(names.map(async (n) => JSON.parse(await readFile(path.join(FIXTURES, n), 'utf8'))));
  const words = text.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  const score = (f) => words.filter((w) => JSON.stringify(f.script ?? {}).toLowerCase().includes(w)).length;
  return fixtures.reduce((best, f) => (score(f) > score(best) ? f : best), fixtures[0]);
}

async function loadAsset(id, spec) {
  async function read(name) {
    if (!name) return null;
    const file = path.resolve(FIXTURES, name);
    return file.startsWith(FIXTURES + path.sep) ? readFile(file).catch(() => null) : null;
  }
  const [svg, image] = await Promise.all([read(spec.svg), read(spec.png)]);
  if (spec.svg ? !svg : !image) return { id, status: 'failed' };
  const mime = spec.png?.endsWith('.webp') ? 'image/webp' : 'image/png';
  return { id, status: 'ready', ...(svg && { svg: svg.toString('utf8') }),
    ...(image && { png: `data:${mime};base64,${image.toString('base64')}`, pngViewBox: spec.pngViewBox }) };
}

export async function ask({ text = '', signal }, emit) {
  const done = { record: null, traceRows: [] };
  emit('state', { state: 'thinking' });
  const fixture = await pickFixture(text);
  if (!fixture?.script) {
    await wait(THINKING_MS, signal);
    emit('state', { state: 'idle' });
    return done;
  }

  const deliveries = Object.entries(fixture.assets ?? {}).map(async ([id, spec]) => {
    const asset = await loadAsset(id, spec);
    await wait((Number(spec.at) || 0) * 1000, signal);
    emit('asset', { ...asset, ms: Number(spec.ms) || 0 });
  });
  for (const d of deliveries) d.catch(() => {});

  await wait(THINKING_MS, signal);
  emit('script', { script: { ...fixture.script, partial: false }, partial: false });
  emit('script-end', { followups: fixture.script.followups ?? [] });
  emit('state', { state: 'speaking' });

  const chars = (fixture.script.beats ?? []).reduce((sum, b) => sum + String(b.say ?? '').length, 0);
  await Promise.all([...deliveries, wait((chars / CHARS_PER_SECOND) * 1000, signal)]);
  emit('state', { state: 'idle' });
  return done;
}
