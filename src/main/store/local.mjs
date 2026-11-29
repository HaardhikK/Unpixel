import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isNoteId, rowKey, summary } from './note.mjs';

// The store that always works: one JSON file per note, its pictures beside it, and an index of summaries.
//   <dir>/index.json   <dir>/notes/<id>.json   <dir>/notes/<id>/<asset>.svg|.png
export function createLocal(dir) {
  const notesDir = path.join(dir, 'notes');
  const indexFile = path.join(dir, 'index.json');
  let index = null;
  let queue = Promise.resolve();
  let seq = 0;

  // Writes go to a temporary file first, so a crash never leaves half a note.
  async function writeAtomic(file, data) {
    const tmp = `${file}.${process.pid}.${++seq}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(tmp, data);
    await rename(tmp, file);
  }

  const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

  // The index is rebuilt from the note files if it is missing or unreadable.
  async function load() {
    if (index) return index;
    try {
      index = await readJson(indexFile);
      if (!Array.isArray(index)) throw new Error('bad index');
    } catch {
      const names = await readdir(notesDir).catch(() => []);
      const notes = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => readJson(path.join(notesDir, n)).catch(() => null)));
      index = notes.filter((n) => n && isNoteId(n.id)).map(summary);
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
      const before = await readJson(path.join(notesDir, `${note.id}.json`)).catch(() => null);
      const old = Array.isArray(before?.trace) ? before.trace : [];
      const added = newRows(old, note.trace ?? []);
      if (before && !note.trace?.length) note.userNote = note.userNote || before.userNote || '';
      note.trace = [...old, ...added];
      const assetDir = path.join(notesDir, note.id);
      await mkdir(assetDir, { recursive: true });
      for (const [asset, f] of Object.entries(files)) {
        if (f.svg) await writeAtomic(path.join(assetDir, `${asset}.svg`), f.svg);
        if (f.png) await writeAtomic(path.join(assetDir, `${asset}.png`), f.png);
      }
      await writeNote(note);
      return added;
    });
  }

  // Steps that finished after the note was saved; resolves with the rows that were not there yet.
  function appendEvents(id, rows = []) {
    return serial(async () => {
      const note = isNoteId(id) ? await readJson(path.join(notesDir, `${id}.json`)).catch(() => null) : null;
      if (!note) return [];
      const old = Array.isArray(note.trace) ? note.trace : [];
      const added = newRows(old, rows);
      if (!added.length) return [];
      note.trace = [...old, ...added];
      await writeNote(note);
      return added;
    });
  }

  async function writeNote(note) {
    await writeAtomic(path.join(notesDir, `${note.id}.json`), JSON.stringify(note));
    const list = (await load()).filter((s) => s.id !== note.id);
    list.unshift(summary(note));
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    index = list;
    await writeAtomic(indexFile, JSON.stringify(list));
  }

  // Returns the updated note (pictures not loaded), or null if there is no such note here.
  function setUserNote(id, text) {
    return serial(async () => {
      const note = isNoteId(id) ? await readJson(path.join(notesDir, `${id}.json`)).catch(() => null) : null;
      if (!note) return null;
      note.userNote = text;
      await writeNote(note);
      return note;
    });
  }

  async function get(id) {
    if (!isNoteId(id)) return null;
    const note = await readJson(path.join(notesDir, `${id}.json`)).catch(() => null);
    if (!note) return null;
    const assetDir = path.join(notesDir, id);
    for (const p of note.pictures) {
      p.svg = await readFile(path.join(assetDir, `${p.asset}.svg`), 'utf8').catch(() => null);
      const png = p.hasPng ?? p.photo ? await readFile(path.join(assetDir, `${p.asset}.png`)).catch(() => null) : null;
      p.png = png ? `data:image/png;base64,${png.toString('base64')}` : null;
      for (const [layer, l] of Object.entries(p.layers ?? {})) {
        l.svg = await readFile(path.join(assetDir, `${p.asset}.${layer}.svg`), 'utf8').catch(() => null);
        const lpng = await readFile(path.join(assetDir, `${p.asset}.${layer}.png`)).catch(() => null);
        l.png = lpng ? `data:image/png;base64,${lpng.toString('base64')}` : null;
        if (!l.svg || !l.png) delete p.layers[layer];
      }
    }
    return note;
  }

  // Full notes, pictures excluded: for search and statistics without ClickHouse.
  async function all() {
    const ids = (await load()).map((s) => s.id);
    const notes = await Promise.all(ids.map((id) => readJson(path.join(notesDir, `${id}.json`)).catch(() => null)));
    return notes.filter(Boolean);
  }

  return { save, appendEvents, setUserNote, get, all, list: async () => [...(await load())] };
}
