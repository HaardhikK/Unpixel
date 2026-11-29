// Gemini client: decision questions, streamed schema-constrained JSON, and image generation.
import { keys } from '../config.mjs';
import { MODELS } from '../models.mjs';
import { isAbort, parseJson, readText, withTimeout } from './http.mjs';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_RESPONSE = 4 * 1024 * 1024;

class GeminiError extends Error {
  constructor(message, { status = 0, code = 'error' } = {}) {
    super(message);
    this.name = 'GeminiError';
    this.partner = 'gemini';
    this.status = status;
    this.code = code;
  }
}

const headers = () => ({ 'x-goog-api-key': keys.gemini, 'Content-Type': 'application/json' });

export function mimeOf(buffer) {
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  if (buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function imagePart(buffer) {
  const mimeType = mimeOf(buffer);
  if (!mimeType) throw new GeminiError('unsupported image type', { code: 'invalid' });
  return { inlineData: { mimeType, data: buffer.toString('base64') } };
}

async function post(url, body, signal, timeoutMs) {
  if (!keys.gemini) throw new GeminiError('GEMINI_API_KEY is not set', { code: 'auth' });
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: withTimeout(signal, timeoutMs) });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new GeminiError(isAbort(err) ? 'timed out' : `network: ${err.message}`, { code: isAbort(err) ? 'timeout' : 'network' });
  }
  if (!res.ok) {
    const j = parseJson(await readText(res, 64 * 1024).catch(() => ''));
    const message = String(j?.error?.message ?? res.statusText).slice(0, 300);
    const code = res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'unavailable' : 'invalid';
    throw new GeminiError(`${res.status} ${message}`, { status: res.status, code });
  }
  return res;
}

// questions: map of key -> { type: 'noul'|'choice'|'score', instructions, criteria? }
export async function decide(input, questions, { image, signal, timeoutMs = 6000 } = {}) {
  const blocks = image
    ? [{ type: 'text', text: input }, { type: 'image', data: image.toString('base64'), mime_type: mimeOf(image) }]
    : input;
  const res = await post(`${BASE}/decisions`, { model: MODELS.decision, input: blocks, questions }, signal, timeoutMs);
  const j = parseJson(await readText(res, MAX_RESPONSE));
  if (!j?.answers || typeof j.answers !== 'object') throw new GeminiError('decision response without answers', { code: 'bad_response' });
  return j.answers;
}

function eventText(block) {
  const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
  if (!data) return { text: '' };
  const ev = parseJson(data);
  if (!ev) throw new GeminiError('unreadable stream event', { code: 'bad_response' });
  const candidate = ev.candidates?.[0];
  const text = (candidate?.content?.parts ?? []).map((p) => (typeof p.text === 'string' && !p.thought ? p.text : '')).join('');
  return { text, finish: candidate?.finishReason, blocked: ev.promptFeedback?.blockReason };
}

// Schema-constrained JSON, streamed: yields each new piece of the JSON text as it is written.
// Throws if the stream breaks or stops for any reason other than a normal finish.
export async function* streamJson({ model, system, parts, schema, thinkingLevel = 'low', signal, timeoutMs = 90_000 }) {
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, thinkingConfig: { thinkingLevel } },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const res = await post(`${BASE}/models/${model}:streamGenerateContent?alt=sse`, body, signal, timeoutMs);

  const decoder = new TextDecoder();
  let buffer = '';
  let finish;
  let size = 0;
  const take = (block) => {
    const ev = eventText(block);
    if (ev.blocked) throw new GeminiError(`prompt blocked: ${ev.blocked}`, { code: 'blocked' });
    finish = ev.finish ?? finish;
    return ev.text;
  };
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_RESPONSE) throw new GeminiError('response too large', { code: 'bad_response' });
      buffer += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const text = take(buffer.slice(0, i));
        buffer = buffer.slice(i).replace(/^\r?\n\r?\n/, '');
        if (text) yield text;
      }
    }
  } catch (err) {
    if (signal?.aborted || err instanceof GeminiError) throw err;
    throw new GeminiError(isAbort(err) ? 'timed out' : `stream: ${err.message}`, { code: isAbort(err) ? 'timeout' : 'network' });
  }
  if (buffer.trim()) {
    const text = take(buffer);
    if (text) yield text;
  }
  if (finish && finish !== 'STOP') throw new GeminiError(`generation stopped: ${finish}`, { code: 'incomplete' });
}

// One picture from a text prompt; resolves with the image bytes.
export async function generateImage({ model, prompt, signal, timeoutMs = 20_000 }) {
  const res = await post(`${BASE}/models/${model}:generateContent`, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ['IMAGE'] },
  }, signal, timeoutMs);
  const j = parseJson(await readText(res, 16 * 1024 * 1024));
  const data = j?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData.data;
  const image = data ? Buffer.from(data, 'base64') : null;
  if (!image || !mimeOf(image)) throw new GeminiError('no image in response', { code: 'bad_response' });
  return image;
}

export async function generateJson(options) {
  let text = '';
  for await (const piece of streamJson(options)) text += piece;
  const json = parseJson(text);
  if (json === null) throw new GeminiError('model returned invalid JSON', { code: 'bad_response' });
  return json;
}
