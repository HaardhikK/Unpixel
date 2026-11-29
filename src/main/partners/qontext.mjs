// Qontext client: notes written as Markdown files and searched for recall; a no-op without a key.
import { parseJson, readText, withTimeout } from './http.mjs';

const BASE = 'https://api.qontext.ai/v1';
const FOLDER = '/learning';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT = 51_200;

const slug = (s, max = 40) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, max) || 'note';
const line = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// Model and web text goes into Markdown as text: characters that would start markup are escaped.
const md = (s) => line(s).replace(/([\\`*_[\]<>#|])/g, '\\$1');

function notePath(note) {
  const name = note.id.startsWith(slug(note.topic)) ? note.id : `${slug(note.topic)}-${note.id}`;
  return `${FOLDER}/${note.createdAt.slice(0, 10)}-${name}.md`;
}

function noteMarkdown(note) {
  const out = [`# ${md(note.question) || md(note.topic)}`, '', `${note.createdAt.slice(0, 10)} · ${md(note.topic)}`];
  if (note.title) out.push(`Watching: ${md(note.title)}`);
  out.push('', md(note.answer));
  if (note.userNote) out.push('', '## My notes', '', md(note.userNote));
  if (note.points.length) out.push('', '## Key points', '', ...note.points.map((p) => `- ${md(p.head)}${p.sub ? `: ${md(p.sub)}` : ''}`));
  const drawn = note.pictures.filter((p) => p.status === 'ready');
  if (drawn.length) out.push('', '## Pictures', '', ...drawn.map((p) => `- ${md(p.request)} (${p.photo ? 'photo' : p.kind})`));
  if (note.sources.length) out.push('', '## Sources', '', ...note.sources.map((s) => `- [${md(s.title) || md(new URL(s.url).host)}](<${s.url.replace(/[<>\s]/g, encodeURIComponent)}>)`));
  return out.join('\n').slice(0, MAX_CONTENT);
}

// Every call is a no-op returning nothing when no key is configured.
export function createQontext({ key = '' } = {}) {
  const configured = Boolean(key);

  async function call(method, route, body) {
    const res = await fetch(BASE + route, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: withTimeout(null, TIMEOUT_MS),
    });
    const json = parseJson(await readText(res, MAX_BYTES)) ?? {};
    if (!res.ok) throw Object.assign(new Error(`qontext ${res.status} ${json.code ?? ''}: ${line(json.detail).slice(0, 200)}`), { code: json.code });
    return json;
  }

  let folder = null;
  const ensureFolder = () => {
    folder ??= call('POST', '/folders', { path: FOLDER }).catch((err) => {
      if (err.code === 'path_already_exists') return;
      folder = null;
      throw err;
    });
    return folder;
  };

  // Creates the note; if a note already has that path, its content is replaced.
  async function writeNote(note) {
    if (!configured) return null;
    const path = notePath(note);
    const content = noteMarkdown(note);
    await ensureFolder();
    try {
      return await call('POST', '/files', { path, content });
    } catch (err) {
      if (err.code !== 'path_already_exists') throw err;
    }
    const found = await call('GET', `/files?limit=1&path=${encodeURIComponent(path)}`);
    const file = found.data?.[0];
    if (!file) throw new Error(`qontext: ${path} exists but was not found`);
    return call('PUT', `/files/${encodeURIComponent(file.id)}/content`, { baseChangeId: file.lastChangeId, content });
  }

  // Passages best first: [{ text, path }].
  async function search(query, limit = 5) {
    if (!configured || !line(query)) return [];
    const json = await call('POST', '/search/hybrid', { mode: 'passages', query: line(query).slice(0, 500), limit });
    return (json.data ?? [])
      .filter((d) => typeof d?.text === 'string')
      .map((d) => ({ text: line(d.text), path: String(d.file?.path ?? '') }));
  }

  return { configured, writeNote, search };
}
