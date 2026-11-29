import { MODELS } from '../models.mjs';
import { parseJson, readText, withTimeout } from '../partners/http.mjs';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const EMBED_DIMS = 768;
const MAX_CHARS = 6000;

// Text to vector for semantic recall. `kind` is 'query' for a new question, 'document' for a saved note.
export function createEmbedder({ key = '' } = {}) {
  const configured = Boolean(key);

  async function embed(text, { kind = 'document', timeoutMs = 4000, signal } = {}) {
    if (!configured) throw new Error('embeddings not configured');
    const res = await fetch(`${BASE}/${MODELS.embedding}:embedContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: { parts: [{ text: String(text).slice(0, MAX_CHARS) }] },
        taskType: kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
        outputDimensionality: EMBED_DIMS,
      }),
      signal: withTimeout(signal, timeoutMs),
    });
    const json = parseJson(await readText(res, 1024 * 1024));
    if (!res.ok) throw new Error(`embed ${res.status}: ${String(json?.error?.message ?? '').slice(0, 200)}`);
    const values = json?.embedding?.values;
    if (!Array.isArray(values) || values.length !== EMBED_DIMS || !values.every(Number.isFinite)) throw new Error('embed: malformed vector');
    return values;
  }

  return { configured, embed };
}
