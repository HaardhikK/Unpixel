import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { log } from '../log.mjs';
import { isAssetId, isNoteId, LAYERS, rowKey, summary } from './note.mjs';

const MAX_JSON = 8 * 1024 * 1024;
const MAX_ASSET = 32 * 1024 * 1024;
const ASSET_EXTS = ['svg', 'png'];
// One plain file or folder name: no separators, no drive or stream colon, no NUL, no leading dot, no trailing dot.
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
// Windows opens these as devices whatever the folder or extension.
const DEVICE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

export class UnsafePathError extends Error {
  constructor(segments) {
    super(`unsafe path ${JSON.stringify(segments.map((s) => String(s).slice(0, 80)))}`);
    this.name = 'UnsafePathError';
    this.code = 'EUNSAFEPATH';
  }
}

// path.relative compares case-insensitively on Windows, so "C:\Notes" and "c:\notes" are the same folder.
function isInside(base, target, { orEqual = false } = {}) {
  const rel = path.relative(base, target);
  if (rel === '') return orEqual;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// The path of `segments` under `baseDir`, or UnsafePathError if any segment is not a plain name or the result is
// not strictly inside `baseDir`. Pure string work: nothing on disk is touched.
export function resolveInside(baseDir, ...segments) {
  const ok = segments.length > 0 && segments.every((s) => typeof s === 'string' && SEGMENT.test(s) && !s.endsWith('.') && !DEVICE.test(s));
  const base = path.resolve(baseDir);
  const target = ok ? path.resolve(base, ...segments) : null;
  if (!target || !isInside(base, target)) throw new UnsafePathError(segments);
  return target;
}

// The store that always works: one JSON file per note, its pictures beside it, and an index of summaries.
//   <dir>/index.json   <dir>/notes/<id>.json   <dir>/notes/<id>/<asset>[.<layer>].svg|.png
// Every file name is built from a checked id and passes resolveInside before the disk is touched.
export function createLocal(dir) {
  let index = null;
  let queue = Promise.resolve();
  let seq = 0;
  const refused = new Set();

  const refuse = (what, value) => {
    const shown = JSON.stringify(String(value).slice(0, 80));
    if (refused.size < 200 && !refused.has(`${what}${shown}`)) {
      refused.add(`${what}${shown}`);
      log(`note store: refused ${what} ${shown}`);
    }
    return null;
  };

  // Ids that match their pattern can still be Windows device names ("con"), so the guard checks the result too.
  const named = (what, value, segments) => {
    try {
      resolveInside(dir, ...segments);
      return segments;
    } catch {
      return refuse(what, value);
    }
  };
  const noteFile = (id) => (isNoteId(id) ? named('note id', id, ['notes', `${id}.json`]) : refuse('note id', id));
  const assetFile = (id, asset, layer, ext) => {
    if (!isNoteId(id)) return refuse('note id', id);
    if (!isAssetId(asset)) return refuse('asset id', asset);
    if (layer !== undefined && !LAYERS.includes(layer)) return refuse('layer', layer);
    if (!ASSET_EXTS.includes(ext)) return refuse('extension', ext);
    return named('picture', `${id}/${asset}`, ['notes', id, [asset, layer, ext].filter(Boolean).join('.')]);
  };

  // A link or junction inside the store must not lead out of it.
  async function realInside(file, options) {
    const [base, real] = await Promise.all([realpath(dir), realpath(file)]);
    if (!isInside(base, real, options)) throw new UnsafePathError([file]);
    return real;
  }

  // Resolves with the file's contents, or null if it is missing, too large, not a plain file or outside the store.
  async function readInside(segments, { max, encoding }) {
    try {
      const real = await realInside(resolveInside(dir, ...segments));
      const handle = await open(real, 'r');
      try {
        const s = await handle.stat();
        if (!s.isFile() || s.size > max) return null;
        const buf = await handle.readFile();
        if (buf.length > max) return null;
        return encoding ? buf.toString(encoding) : buf;
      } finally {
        await handle.close();
      }
    } catch (err) {
      if (err instanceof UnsafePathError) refuse('path', err.message);
      return null;
    }
  }

  // Never throws: a missing, oversized or malformed file is null.
  async function readJson(...segments) {
    const text = await readInside(segments, { max: MAX_JSON, encoding: 'utf8' });
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  const readAsset = (segments, encoding) => (segments ? readInside(segments, { max: MAX_ASSET, encoding }) : null);

  // A note is only what its own file says it is.
  async function readNote(id) {
    const file = noteFile(id);
    const note = file && (await readJson(...file));
    return note && typeof note === 'object' && note.id === id ? note : null;
  }

  // Writes go to a temporary file first, so a crash never leaves half a note.
  async function writeAtomic(segments, data) {
    const file = resolveInside(dir, ...segments);
    const tmp = resolveInside(dir, ...segments.slice(0, -1), `${segments.at(-1)}.${process.pid}.${++seq}.tmp`);
    await mkdir(path.dirname(file), { recursive: true });
    await realInside(path.dirname(file), { orEqual: true });
    await writeFile(tmp, data);
    await rename(tmp, file);
  }

  const isSummary = (s) => isNoteId(s?.id) && typeof s.createdAt === 'string';

  // The index is rebuilt from the note files if it is missing or unreadable.
  async function load() {
    if (index) return index;
    const stored = await readJson('index.json');
    if (Array.isArray(stored)) {
      index = stored.filter(isSummary);
    } else {
      const names = await readdir(resolveInside(dir, 'notes')).catch(() => []);
      const ids = names.map((n) => /^(.+)\.json$/.exec(n)?.[1]).filter(isNoteId);
      const notes = await Promise.all(ids.map(readNote));
      index = notes.filter(Boolean).map(summary).filter(isSummary);
    }
    index.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return index;
  }

  // Serialised so two saves never race on the index.
  const serial = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  // Steps not yet in the trace, each once.
  const newRows = (old, rows) => {
    const seen = new Set(old.map(rowKey));
    return rows.filter((r) => !seen.has(rowKey(r)) && seen.add(rowKey(r)));
  };

  // Saving a note again (its picture layers came in) without a trace keeps the trace and the learner's own note;
  // a trace given again is merged by row id. Resolves with the trace rows this save added.
  function save(note, files = {}) {
    return serial(async () => {
      if (!noteFile(note?.id)) return [];
      const before = await readNote(note.id);
      const old = Array.isArray(before?.trace) ? before.trace : [];
      const added = newRows(old, note.trace ?? []);
      if (before && !note.trace?.length) note.userNote = note.userNote || before.userNote || '';
      note.trace = [...old, ...added];
      // Keys are "<asset>" or "<asset>.<layer>".
      for (const [key, f] of Object.entries(files)) {
        const [asset, layer, extra] = key.split('.');
        if (extra !== undefined) {
          refuse('picture', key);
          continue;
        }
        for (const ext of ASSET_EXTS) {
          const file = f?.[ext] && assetFile(note.id, asset, layer, ext);
          if (file) await writeAtomic(file, f[ext]);
        }
      }
      await writeNote(note);
      return added;
    });
  }

  // Steps that finished after the note was saved; resolves with the rows that were not there yet.
  function appendEvents(id, rows = []) {
    return serial(async () => {
      const note = await readNote(id);
      if (!note) return [];
      const old = Array.isArray(note.trace) ? note.trace : [];
      const added = newRows(old, rows);
      if (!added.length) return [];
      note.trace = [...old, ...added];
      await writeNote(note);
      return added;
    });
  }

  // Callers pass a note whose id has been checked (from save or readNote).
  async function writeNote(note) {
    await writeAtomic(noteFile(note.id), JSON.stringify(note));
    const list = (await load()).filter((s) => s.id !== note.id);
    list.unshift(summary(note));
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    index = list;
    await writeAtomic(['index.json'], JSON.stringify(list));
  }

  // Returns the updated note (pictures not loaded), or null if there is no such note here.
  function setUserNote(id, text) {
    return serial(async () => {
      const note = await readNote(id);
      if (!note) return null;
      note.userNote = text;
      await writeNote(note);
      return note;
    });
  }

  const dataUrl = (png) => (png ? `data:image/png;base64,${png.toString('base64')}` : null);

  // `light`: SVGs only, no PNGs and no layers (the quiz's part lists).
  async function get(id, { light = false } = {}) {
    const note = await readNote(id);
    if (!note) return null;
    note.pictures = (Array.isArray(note.pictures) ? note.pictures : []).filter((p) => isAssetId(p?.asset) || refuse('asset id', p?.asset));
    for (const p of note.pictures) {
      p.svg = await readAsset(assetFile(id, p.asset, undefined, 'svg'), 'utf8');
      if (light) {
        p.png = null;
        delete p.layers;
        continue;
      }
      p.png = p.hasPng ?? p.photo ? dataUrl(await readAsset(assetFile(id, p.asset, undefined, 'png'))) : null;
      for (const [layer, l] of Object.entries(p.layers ?? {})) {
        l.svg = await readAsset(assetFile(id, p.asset, layer, 'svg'), 'utf8');
        l.png = dataUrl(await readAsset(assetFile(id, p.asset, layer, 'png')));
        if (!l.svg || !l.png) delete p.layers[layer];
      }
    }
    return note;
  }

  // Removes one path inside the store without ever following a link: a link or junction is unlinked itself, a real
  // folder is removed (with its files) only if it really is inside the store. Missing is fine.
  async function removeInside(segments) {
    const target = resolveInside(dir, ...segments);
    let s;
    try {
      s = await lstat(target);
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
    await realInside(path.dirname(target), { orEqual: true });
    if (s.isSymbolicLink()) {
      await rm(target, { force: true });
      return true;
    }
    await realInside(target);
    await rm(target, { recursive: s.isDirectory(), force: true });
    return true;
  }

  // Deletes a note: its file, its picture folder and its index entry (the index is written atomically).
  // Resolves true if anything of the note was there; a missing note is a no-op.
  function remove(id) {
    return serial(async () => {
      const file = noteFile(id);
      const folder = file && named('note folder', id, ['notes', id]);
      if (!folder) return false;
      const hadFile = await removeInside(file);
      const hadFolder = await removeInside(folder);
      const list = await load();
      const kept = list.filter((s) => s.id !== id);
      if (kept.length !== list.length) {
        index = kept;
        await writeAtomic(['index.json'], JSON.stringify(kept));
      }
      return hadFile || hadFolder || kept.length !== list.length;
    });
  }

  // Full notes, pictures excluded: for search and statistics without ClickHouse.
  async function all() {
    const ids = (await load()).map((s) => s.id);
    return (await Promise.all(ids.map(readNote))).filter(Boolean);
  }

  return { save, appendEvents, setUserNote, remove, get, all, list: async () => [...(await load())] };
}
