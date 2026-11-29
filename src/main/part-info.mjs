// A short note on one clicked part of a drawing, for the overlay's part cards and the notebook.
import { generateJson } from './partners/gemini.mjs';
import { MODELS } from './models.mjs';
import { PART_INFO_MS } from './timing.mjs';

const MAX_CACHE = 200;
const MAX_TEXT = 320;
const SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string', description: '1 to 3 short plain sentences, at most 50 words in all.' } },
  required: ['text'],
};
const SYSTEM = `A learner is looking at a drawing and clicked one named part of it. In 1 to 3 short, plain sentences (at most 50 words), say what that part is and what it does in this subject. No preamble, no repeating the question, no lists, no markdown. If the part name is unclear, describe what it most likely is in this subject.`;

const cache = new Map();
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// A short note on one part of the drawing on screen, kept per subject and part for the session.
export function partInfo({ subject, part, context }) {
  const key = `${subject.toLowerCase()}|${part.toLowerCase()}`;
  if (!cache.has(key)) {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    const job = generateJson({
      model: MODELS.flash,
      system: SYSTEM,
      parts: [{ text: `Subject: ${subject || 'unknown'}\nPart: ${part}${context ? `\nWhat was said about it: ${context}` : ''}` }],
      schema: SCHEMA,
      thinkingLevel: 'low',
      timeoutMs: PART_INFO_MS,
    }).then((out) => clean(out?.text, MAX_TEXT));
    job.then((text) => { if (!text) cache.delete(key); }, () => cache.delete(key));
    cache.set(key, job);
  }
  return cache.get(key);
}
