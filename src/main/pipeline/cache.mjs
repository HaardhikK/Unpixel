import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

// The caches of model results (pictures, searches, layers, video accounts) live under one folder. At start the
// oldest files go until the folder is under `maxBytes`, and half-written temporary files older than an hour go.
const CACHE_DIRS = ['espresso', 'reference', 'tavily', 'layers', 'youtube'];
const TMP_AGE_MS = 60 * 60_000;

async function files(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(full)));
    else if (e.isFile()) {
      const s = await stat(full).catch(() => null);
      if (s) out.push({ file: full, size: s.size, mtime: s.mtimeMs });
    }
  }
  return out;
}

// Returns the number of files removed. `dirs`: the folders under `root` that may be pruned (never anything else).
export async function pruneCache(root, { maxBytes = 400 * 1024 * 1024, dirs = CACHE_DIRS, now = Date.now() } = {}) {
  const all = (await Promise.all(dirs.map((d) => files(path.join(root, d))))).flat();
  const gone = new Set(all.filter((f) => f.file.endsWith('.tmp') && now - f.mtime > TMP_AGE_MS));
  let total = all.reduce((n, f) => n + (gone.has(f) ? 0 : f.size), 0);
  for (const f of all.filter((x) => !gone.has(x)).sort((a, b) => a.mtime - b.mtime)) {
    if (total <= maxBytes) break;
    gone.add(f);
    total -= f.size;
  }
  await Promise.all([...gone].map((f) => rm(f.file, { force: true }).catch(() => {})));
  return gone.size;
}

// Leftover temporary files of interrupted note writes.
export async function removeStaleTmp(dir, now = Date.now()) {
  const stale = (await files(dir)).filter((f) => f.file.endsWith('.tmp') && now - f.mtime > TMP_AGE_MS);
  await Promise.all(stale.map((f) => rm(f.file, { force: true }).catch(() => {})));
  return stale.length;
}
