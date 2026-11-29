// Notes: saved on disk, mirrored to ClickHouse (with embeddings) and Qontext, read back for the notebook and recall.
import { log } from '../log.mjs';
import { createClickHouse } from '../partners/clickhouse.mjs';
import { createQontext } from '../partners/qontext.mjs';
import { createEmbedder, EMBED_DIMS } from './embed.mjs';
import { createLocal } from './local.mjs';
import { bestSentences, cleanUserNote, embeddingText, isNoteId, stepName, summary, tokens, toNote, traceRow, whenText } from './note.mjs';
import { DB, ensureSchema } from './schema.mjs';
import { MODELS } from '../models.mjs';

const RETRY_MS = 60_000;
// embed.mjs sends at most this many characters.
const EMBED_CHARS = 6000;
const RECALL_CHARS = 1200;
const RECALL_ITEM = 300;
const QUERY_EMBED_MS = 1500;
const REEMBED_MS = 20_000;
// Cosine distance beyond which a note is another subject. Measured on sample notes: a question to its own
// note 0.15-0.23, to other notes 0.32 and up; note to note 0.29-0.30 for neighbouring subjects, 0.31 and up otherwise.
const SAME_SUBJECT = 0.3;
// A notebook read never waits longer than this for ClickHouse (schema check included); then the notes on disk answer.
const READ_CAP_MS = 1500;
const TABLES_BY_SESSION = [['sessions', 'id'], ['events', 'session_id'], ['pictures', 'session_id'], ['user_notes', 'session_id']];
// Resolves with `promise`'s value, or rejects once `ms` have passed.
const capped = (promise, ms, what) => {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

const toIso = (ts) => (typeof ts === 'string' ? `${ts.replace(' ', 'T')}Z` : new Date().toISOString());
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const VALID_TZ = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/;
const localTz = () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return VALID_TZ.test(tz) ? tz : 'UTC';
};
const localDay = (iso, tz) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
// A stored trace row as a ClickHouse `events` row (the row id stays on disk; the table has no column for it).
const eventRow = (sessionId, r) => ({ session_id: sessionId, step: r.step, partner: r.partner, model: r.model, started_at: r.at, ms: r.ms, status: r.status, detail: r.detail });
let embedSeq = 0;

// Notes on disk always; ClickHouse (with embeddings) and Qontext in the background when configured.
// Reads prefer ClickHouse and fall back to the notes on disk.
export function createStore({ dir, clickhouse = {}, qontext = {}, geminiKey = '' }) {
  const local = createLocal(dir);
  const ch = createClickHouse(clickhouse);
  const qx = createQontext(qontext);
  const embedder = createEmbedder({ key: geminiKey });
  const pending = new Set();
  const reembeds = new Map();
  // Notes deleted in this run: a late save (picture layers coming in) must not bring one back.
  const removed = new Set();
  let ready = null;
  let downUntil = 0;

  const markDown = () => {
    ready = null;
    downUntil = Date.now() + RETRY_MS;
  };

  // Resolves true once the schema exists; after a failure ClickHouse is left alone for a minute.
  function remote() {
    if (!ch.configured || Date.now() < downUntil) return Promise.resolve(false);
    ready ??= ensureSchema(ch).then(
      (info) => (log('clickhouse ready', info.version, info.textIndex ? 'with text index' : 'without text index'), true),
      (err) => (log('clickhouse unavailable:', err.message), markDown(), false),
    );
    return ready;
  }

  // ClickHouse first, for at most READ_CAP_MS in all; a slow answer falls back to the disk without marking it down.
  async function read(name, viaClickHouse, viaLocal) {
    const until = Date.now() + READ_CAP_MS;
    const up = await capped(remote(), READ_CAP_MS, 'clickhouse check').catch(() => false);
    if (up) {
      try {
        return { ...(await capped(viaClickHouse(), Math.max(1, until - Date.now()), `clickhouse ${name}`)), from: 'clickhouse' };
      } catch (err) {
        log(`clickhouse ${name} failed, reading local notes:`, err.message);
        if (!/took over/.test(err.message)) markDown();
      }
    }
    return { ...(await viaLocal()), from: 'local' };
  }

  const background = (name, work) => {
    const job = work().catch((err) => log(`${name} failed:`, err.message)).finally(() => pending.delete(job));
    pending.add(job);
  };

  // `events`: only the trace rows this save added (a note saved again never inserts its steps twice).
  async function pushToClickHouse(note, files, events = []) {
    if (!(await remote())) return;
    const t = Date.now();
    const { embedding, rows } = await pushSession(note);
    await Promise.all([
      ch.insert(`${DB}.events`, [...events, ...rows].map((r) => eventRow(note.id, r))),
      ch.insert(`${DB}.pictures`, note.pictures.map((p) => ({
        session_id: note.id, asset_id: p.asset, ts: note.createdAt, request: p.request, kind: p.kind,
        svg: files[p.asset]?.svg ?? '', has_photo: p.photo, ms: p.ms, cached: p.cached, status: p.status,
      }))),
    ]);
    log(`clickhouse saved ${note.id} in ${Date.now() - t} ms${embedding.length ? ' with embedding' : ''}`);
  }

  // The session row with a fresh embedding; written again (same key and version) when the learner's note changes.
  // Resolves with the embedding and its trace row, which is also added to the note on disk.
  async function pushSession(note) {
    let embedding = [];
    const rows = [];
    if (embedder.configured) {
      const t = Date.now();
      const text = embeddingText(note);
      const row = (status, detail) => rows.push(traceRow({ id: `embed-${t.toString(36)}-${++embedSeq}`, step: 'embed note', partner: 'gemini', model: MODELS.embedding,
        at: new Date(t).toISOString(), ms: Date.now() - t, status, detail: JSON.stringify(detail) }));
      try {
        embedding = await embedder.embed(text);
        row('ok', { dims: embedding.length, chars: Math.min(text.length, EMBED_CHARS) });
      } catch (err) {
        log('note embedding failed:', err.message);
        row('error', { error: String(err.message).slice(0, 120) });
      }
      await local.appendEvents(note.id, rows).catch((err) => log('embedding step not kept:', err.message));
    }
    await ch.insert(`${DB}.sessions`, [{
      id: note.id,
      ts: note.createdAt,
      question: note.question,
      screen_title: note.title,
      answer_text: note.answer,
      topic: note.topic,
      script_json: JSON.stringify(note.script),
      sources: note.sources.map((s) => ({ url: s.url, title: s.title })),
      model: note.model,
      total_ms: note.totalMs,
      embedding,
    }]);
    return { embedding, rows };
  }

  async function save(record, traceRows = []) {
    const { note, files } = toNote(record, traceRows);
    if (removed.has(note.id)) return summary(note);
    const added = await local.save(note, files);
    background('clickhouse save', () => pushToClickHouse(note, files, added));
    if (qx.configured) background('qontext note', () => qx.writeNote(note));
    return summary(note);
  }

  // Steps that finished after the note was saved (the picture's layers, the video description, the recall):
  // kept with the note on disk and inserted into ClickHouse, each row once however often this is called.
  async function appendEvents(id, rows = []) {
    if (!isNoteId(id) || !rows.length) return 0;
    const added = await local.appendEvents(id, rows.map((r) => traceRow(r)));
    if (added.length) {
      background('clickhouse events', async () => {
        if (await remote()) await ch.insert(`${DB}.events`, added.map((r) => eventRow(id, r)));
      });
    }
    return added.length;
  }

  // The learner's own note on a saved answer. Kept on disk at once; ClickHouse gets the text now and a
  // new embedding once the typing has settled.
  async function setUserNote(id, value) {
    if (!isNoteId(id)) return false;
    const text = cleanUserNote(value);
    const note = await local.setUserNote(id, text);
    if (!note) return false;
    background('clickhouse user note', async () => {
      if (await remote()) await ch.insert(`${DB}.user_notes`, [{ session_id: id, ts: new Date().toISOString(), text }]);
    });
    clearTimeout(reembeds.get(id)?.timer);
    const timer = setTimeout(() => runReembed(id), REEMBED_MS);
    reembeds.set(id, { timer, note });
    return true;
  }

  function runReembed(id) {
    const job = reembeds.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    reembeds.delete(id);
    background('note re-embedding', async () => {
      if (!(await remote())) return;
      const { rows } = await pushSession(job.note);
      await ch.insert(`${DB}.events`, rows.map((r) => eventRow(id, r)));
    });
  }

  const COLUMNS = 'id, ts, question, screen_title, topic, answer_text';
  const WITH_USER_NOTES = `LEFT JOIN (SELECT session_id AS id, argMax(text, ts) AS user_note FROM ${DB}.user_notes GROUP BY session_id) AS u USING id`;
  const fromRow = (r) => ({ id: r.id, createdAt: toIso(r.ts), question: r.question, topic: r.topic, title: r.screen_title, answer: r.answer_text, userNote: r.user_note ?? '' });

  async function list({ limit = 200 } = {}) {
    const n = Math.max(1, Math.min(1000, Number(limit) || 200));
    // From the index on disk: the list appears at once whatever the network does (every note made here is on disk).
    return (await local.list()).slice(0, n);
  }

  // Keyword search, ranked by how many of the query's words a note contains (words in the question count double).
  async function search(text, options) {
    return (await searchFrom(text, options)).notes;
  }

  // The same, with where the notes came from ('clickhouse' or 'local'). The notebook's search reads the disk only, so
  // typing never waits on the network; recall (`remoteOk`) asks ClickHouse first, capped like every read.
  async function searchFrom(text, { limit = 30, remoteOk = false } = {}) {
    const words = tokens(text);
    if (!words.length) return { notes: await list(), from: 'list' };
    const viaLocal = async () => {
      const score = (s) => {
        const q = new Set(tokens(`${s.question} ${s.userNote ?? ''}`, 1000));
        const rest = new Set(tokens(`${s.topic} ${s.answer}`, 2000));
        return words.reduce((n, w) => n + (q.has(w) ? 2 : 0) + (rest.has(w) ? 1 : 0), 0);
      };
      const ranked = (await local.list()).map((s) => [score(s), s]).filter(([n]) => n > 0);
      ranked.sort((a, b) => b[0] - a[0] || b[1].createdAt.localeCompare(a[1].createdAt));
      return { notes: ranked.slice(0, limit).map(([, s]) => s) };
    };
    if (!remoteOk) return { ...(await viaLocal()), from: 'local' };
    return read('search',
      async () => ({
        notes: (await ch.query(`
          SELECT ${COLUMNS}, user_note,
                 2 * length(arrayIntersect(tokens(lower(concat(question, ' ', user_note))), {w:Array(String)}))
                   + length(arrayIntersect(tokens(lower(concat(topic, ' ', answer_text))), {w:Array(String)})) AS score
          FROM ${DB}.sessions FINAL ${WITH_USER_NOTES}
          WHERE hasAnyTokens(lower(question), {w:Array(String)}) OR hasAnyTokens(lower(answer_text), {w:Array(String)})
             OR hasAnyTokens(lower(topic), {w:Array(String)}) OR hasAnyTokens(lower(user_note), {w:Array(String)})
          ORDER BY score DESC, ts DESC LIMIT {n:UInt32}`, { params: { w: words, n: limit } })).map(fromRow),
      }),
      viaLocal);
  }

  // Nearest notes to a vector by cosine distance, closer than `cutoff`.
  const nearest = async (vector, { cutoff, limit, exclude = '' }) =>
    (await ch.query(`
      SELECT ${COLUMNS}, cosineDistance(embedding, {v:Array(Float32)}) AS distance
      FROM ${DB}.sessions FINAL
      WHERE length(embedding) = {dims:UInt32} AND id != {exclude:String} AND distance < {cutoff:Float32}
      ORDER BY distance LIMIT {n:UInt32}`, { params: { v: vector, dims: EMBED_DIMS, exclude, cutoff, n: limit } }))
      .map((r) => ({ ...fromRow(r), distance: r.distance }));

  // The note on this machine is complete (photos live only here); ClickHouse fills in notes made elsewhere.
  // `light`: drawings' SVGs only (no PNGs, no layers), for the quiz's part lists. ClickHouse is asked only for a note
  // that is not on disk, for at most READ_CAP_MS.
  async function get(id, { light = false } = {}) {
    if (!isNoteId(id)) return null;
    const mine = await local.get(id, { light });
    if (mine || removed.has(id)) return mine;
    try {
      return await capped(getRemote(id), READ_CAP_MS, 'clickhouse get');
    } catch (err) {
      log('clickhouse get failed:', err.message);
      return null;
    }
  }

  async function getRemote(id) {
    if (!(await remote())) return null;
    try {
      const [row] = await ch.query(`SELECT ${COLUMNS}, user_note, script_json, sources, model, total_ms FROM ${DB}.sessions FINAL ${WITH_USER_NOTES} WHERE id = {id:String} LIMIT 1`, { params: { id } });
      if (!row) return null;
      const pics = await ch.query(`SELECT asset_id, request, kind, svg, ms, cached, status FROM ${DB}.pictures FINAL WHERE session_id = {id:String} ORDER BY asset_id`, { params: { id } });
      const { note } = toNote({ id, createdAt: toIso(row.ts), question: row.question, title: row.screen_title, script: JSON.parse(row.script_json || '{}'), sources: row.sources, userNote: row.user_note });
      return {
        ...note,
        model: row.model,
        totalMs: row.total_ms,
        pictures: pics.map((p) => ({
          asset: p.asset_id, request: p.request, kind: p.kind, photo: false, hasPng: false, status: p.status, ms: p.ms, cached: Boolean(p.cached), svg: p.svg || null, png: null,
        })),
      };
    } catch (err) {
      log('clickhouse get failed:', err.message);
      return null;
    }
  }

  // Notes on the same subject as note `id`: by embedding on ClickHouse, by shared words otherwise.
  async function related(id, { limit = 4 } = {}) {
    if (!isNoteId(id)) return [];
    const { notes } = await read('related',
      async () => {
        const [row] = await ch.query(`SELECT embedding FROM ${DB}.sessions FINAL WHERE id = {id:String} LIMIT 1`, { params: { id } });
        if (row?.embedding?.length !== EMBED_DIMS) throw new Error('note has no embedding');
        return { notes: await nearest(row.embedding, { cutoff: SAME_SUBJECT, limit, exclude: id }) };
      },
      async () => {
        const note = (await local.list()).find((s) => s.id === id);
        return { notes: note ? (await search(`${note.topic} ${note.question}`, { limit: limit + 1 })).filter((s) => s.id !== id).slice(0, limit) : [] };
      });
    return notes.map(({ id: nid, createdAt, question, topic }) => ({ id: nid, createdAt, question, topic }));
  }

  // The last seven days, newest first: [{ day: 'yyyy-mm-dd', count, topics: [{ topic, count }] }] in the local time zone.
  async function weekly() {
    const tz = localTz();
    const { rows } = await read('weekly',
      async () => ({
        rows: await ch.query(`
          SELECT toString(toDate(ts, {tz:String})) AS day, topic, count() AS count
          FROM ${DB}.sessions FINAL WHERE ts >= now() - INTERVAL 7 DAY
          GROUP BY day, topic ORDER BY day DESC, count DESC, topic`, { params: { tz } }),
      }),
      async () => {
        const since = Date.now() - 7 * 86_400_000;
        const by = new Map();
        for (const s of (await local.list()).filter((n) => Date.parse(n.createdAt) >= since)) {
          const key = `${localDay(s.createdAt, tz)}\u0000${s.topic}`;
          by.set(key, (by.get(key) ?? 0) + 1);
        }
        return { rows: [...by].map(([key, count]) => ({ day: key.split('\u0000')[0], topic: key.split('\u0000')[1], count })).sort((a, b) => b.day.localeCompare(a.day) || b.count - a.count) };
      });
    const days = new Map();
    for (const r of rows) {
      const d = days.get(r.day) ?? { day: r.day, count: 0, topics: [] };
      d.count += r.count;
      d.topics.push({ topic: r.topic, count: r.count });
      days.set(r.day, d);
    }
    return [...days.values()];
  }

  // Average time per pipeline step and partner, over every answer ever saved.
  async function stats() {
    return read('stats',
      async () => {
        const started = Date.now();
        const [steps, [counts]] = await Promise.all([
          ch.query(`
            SELECT replaceRegexpOne(step, '\\\\s+a\\\\d+$', '') AS name, partner, model,
                   round(avg(ms)) AS avg_ms, count() AS runs, countIf(status != 'ok') AS errors
            FROM ${DB}.events WHERE ms > 0
            GROUP BY name, partner, model ORDER BY avg_ms DESC`),
          ch.query(`SELECT (SELECT count() FROM ${DB}.sessions FINAL) AS notes,
                           (SELECT countIf(status = 'ready') FROM ${DB}.pictures FINAL) AS pictures,
                           (SELECT count() FROM ${DB}.events) AS events`),
        ]);
        return {
          ...counts,
          steps: steps.map((r) => ({ step: r.name, partner: r.partner, model: r.model, avgMs: r.avg_ms, runs: r.runs, errors: r.errors })),
          queryMs: Date.now() - started,
        };
      },
      async () => {
        const notes = await local.all();
        const by = new Map();
        for (const r of notes.flatMap((n) => n.trace).filter((r) => r.ms > 0)) {
          const step = stepName(r.step);
          const key = `${step}\u0000${r.partner}\u0000${r.model}`;
          const g = by.get(key) ?? { step, partner: r.partner, model: r.model, total: 0, runs: 0, errors: 0 };
          g.total += r.ms;
          g.runs++;
          if (r.status !== 'ok') g.errors++;
          by.set(key, g);
        }
        const steps = [...by.values()].map(({ total, ...g }) => ({ ...g, avgMs: Math.round(total / g.runs) })).sort((a, b) => b.avgMs - a.avgMs);
        return {
          notes: notes.length,
          pictures: notes.reduce((n, x) => n + x.pictures.filter((p) => p.status === 'ready').length, 0),
          events: notes.reduce((n, x) => n + x.trace.length, 0),
          steps,
        };
      });
  }

  // Earlier notes on the same subject: semantic on ClickHouse, keywords when embedding fails, local keywords offline.
  // `trace(step, partner, model, ms, status, detail)` gets the query embedding and the lookup itself.
  async function recallNotes(question, trace) {
    if (await remote()) {
      let step = 'embed query';
      let t = Date.now();
      try {
        if (embedder.configured) {
          const vector = await embedder.embed(question, { kind: 'query', timeoutMs: QUERY_EMBED_MS });
          trace('embed query', 'gemini', MODELS.embedding, Date.now() - t, 'ok', JSON.stringify({ dims: vector.length }));
          step = 'recall';
          t = Date.now();
          const notes = await nearest(vector, { cutoff: SAME_SUBJECT, limit: 4 });
          trace('recall', 'clickhouse', 'cosineDistance', Date.now() - t, 'ok', JSON.stringify({ how: 'semantic', hits: notes.length, cutoff: SAME_SUBJECT }));
          return { notes, how: 'semantic' };
        }
      } catch (err) {
        log('semantic recall failed, using keywords:', err.message);
        trace(step, step === 'recall' ? 'clickhouse' : 'gemini', step === 'recall' ? 'cosineDistance' : MODELS.embedding, Date.now() - t, 'error', JSON.stringify({ error: String(err.message).slice(0, 120) }));
      }
    }
    const t = Date.now();
    const { notes, from } = await searchFrom(question, { limit: 3, remoteOk: true });
    const hits = notes.slice(0, 3);
    trace('recall', from === 'clickhouse' ? 'clickhouse' : 'local', 'keywords', Date.now() - t, 'ok', JSON.stringify({ how: 'keywords', hits: hits.length }));
    return { notes: hits, how: 'keywords' };
  }

  async function qontextPassages(question, trace) {
    const t = Date.now();
    try {
      const found = await qx.search(question, 4);
      trace('recall', 'qontext', 'search', Date.now() - t, 'ok', JSON.stringify({ how: 'qontext', hits: found.length }));
      return found.map((p) => {
        const date = p.path.match(/\d{4}-\d{2}-\d{2}/)?.[0];
        const name = p.path.split('/').pop().replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/-/g, ' ');
        return `${name}${date ? `, ${whenText(date)}` : ''}: ${p.text}`;
      });
    } catch (err) {
      log('qontext recall failed:', err.message);
      trace('recall', 'qontext', 'search', Date.now() - t, 'error', JSON.stringify({ error: String(err.message).slice(0, 120) }));
      return [];
    }
  }

  // Short passages from earlier notes for the planner: topic, when, the question and its most relevant sentences.
  // `trace` (trace.mjs) records the embedding and the lookup with the question's other steps.
  async function recall(question, { trace = () => {} } = {}) {
    if (!tokens(question).length) return [];
    let items = qx.configured ? await qontextPassages(question, trace) : [];
    if (!items.length) {
      const { notes } = await recallNotes(question, trace);
      items = notes.map((n) => `"${n.topic}", ${whenText(n.createdAt)}: asked "${n.question}"; learned: ${bestSentences(n.answer, question)}`);
    }
    const out = [];
    let used = 0;
    for (const item of items) {
      const text = clip(item.replace(/\s+/g, ' ').trim(), RECALL_ITEM);
      if (used + text.length > RECALL_CHARS) break;
      used += text.length;
      out.push(text);
    }
    return out;
  }

  // Deletes a note: on disk at once (file, pictures, index entry); its ClickHouse rows by lightweight deletes in the
  // background, one parameterised statement per table (a failure is logged and the local delete stands). Qontext
  // has no per-note delete here, so nothing is sent there. Resolves true if the note was on disk.
  async function remove(id) {
    if (!isNoteId(id)) return false;
    const had = await local.remove(id);
    if (!had) return false;
    removed.add(id);
    clearTimeout(reembeds.get(id)?.timer);
    reembeds.delete(id);
    background('clickhouse delete', async () => {
      if (!(await remote())) return;
      const results = await Promise.allSettled(TABLES_BY_SESSION.map(([table, column]) =>
        ch.query(`DELETE FROM ${DB}.${table} WHERE ${column} = {id:String}`, { params: { id } })));
      results.forEach((r, i) => r.status === 'rejected' && log(`clickhouse delete from ${TABLES_BY_SESSION[i][0]} failed:`, r.reason?.message));
      log(`clickhouse deleted ${id} from ${results.filter((r) => r.status === 'fulfilled').length}/${results.length} tables`);
    });
    return true;
  }

  // Waits for background writes, e.g. before quitting.
  const flush = () => {
    for (const id of [...reembeds.keys()]) runReembed(id);
    return Promise.allSettled([...pending]);
  };

  return { save, appendEvents, setUserNote, remove, list, get, search, related, weekly, stats, recall, flush, warm: remote };
}
