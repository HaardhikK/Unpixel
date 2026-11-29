// The picture-only path: what to draw, in what words, and what to offer next.
import { generateJson, imagePart } from '../partners/gemini.mjs';
import { MODELS } from '../models.mjs';
import { DRAW_PLAN_MS } from '../timing.mjs';

const SCHEMA = {
  type: 'object',
  properties: {
    subject: { type: 'string', description: 'The thing to draw in 2 to 6 words, e.g. "turbofan jet engine".' },
    kind: { type: 'string', enum: ['drawing', 'figure', 'chart'] },
    request: { type: 'string', description: 'The exact words sent to the picture model.' },
    fromScreen: { type: 'boolean', description: 'True only if the thing fills most of the screenshot as a clear picture of it (a paused video frame, a photo), so it can be copied; false for a web page or document that mentions it.' },
    inside: { type: 'boolean', description: 'True if the thing has an inside worth seeing (a machine, organ, building).' },
  },
  required: ['subject', 'kind', 'request', 'fromScreen', 'inside'],
};

const SYSTEM = `The learner asked for a picture of something; you plan that one picture. Work out which thing they mean: from their words, or, when they say "it", "this" or "that", from what the request says it refers to, the screenshot and window title (a page about a turbofan means a turbofan; a paused video of a rocket means that rocket). Draw the specific thing ("V8 car engine", not "engine").
A real, visible thing (machine, vehicle, part, organism, organ, building, landmark): kind "drawing"; the request names the whole real thing and one clear, standard view, nothing else ("V8 car engine, three-quarter cutaway", "cutaway of a turbofan jet engine, side view", "a two-stage orbital rocket, full side view", "the human heart, front view"). A "3D model", "model" or "interactive diagram" of a real thing is a drawing of the thing itself, never a chart. Never use the words how, process, works, diagram, labelled, comparison or textbook.
An abstract structure with a well-known published figure (a neural-network architecture such as the Transformer, a molecule, an electric circuit, an atom): kind "figure"; the request names the structure, then after a colon its main blocks in the order data moves through them, joined by " -> ", each at most 3 words ("the Transformer model architecture: input embedding -> encoder self-attention -> encoder feed-forward -> decoder masked attention -> decoder cross-attention -> output probabilities").
Any other abstract thing (an algorithm, software, theory, process): kind "chart"; the request is "flowchart of <thing>: " then its 3 to 6 main blocks in order, each at most 3 words, joined by " -> " ("flowchart of the Transformer: input words -> encoder -> decoder -> output words").`;

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// Proper names ("Brandenburg Gate", "Falcon 9") take "the" or nothing better than "a"; capitals are a fair guess.
const article = (s) => (/^[A-Z]/.test(s) ? `the ${s}` : `${/^[aeiou]/i.test(s) ? 'an' : 'a'} ${s}`);

// `refersTo`: { subject, from } what "it"/"this" was resolved to (see answer.mjs); `context`: search passages about
// the page when nothing else said what it shows; `physical`: the router thinks the subject is a real thing.
export async function planDrawing({ text, frame, title, previous, refersTo = null, context = [], physical = false, signal }) {
  const lines = [`Request: ${text}`];
  if (title) lines.push(`Window title: ${title}`);
  if (refersTo?.subject) lines.push(`"It", "this" or "that" in the request means: ${refersTo.subject} (from ${refersTo.from}).`);
  else if (previous?.subject) lines.push(`The previous answer, a moment ago, was about: ${previous.subject}.`);
  if (context.length) lines.push('What the page or video is about, from a web search:', ...context.slice(0, 3).map((p) => `- ${p.title}: ${String(p.text).slice(0, 400)}`));
  const out = await generateJson({
    model: MODELS.flash,
    system: SYSTEM,
    parts: [...(frame ? [imagePart(frame)] : []), { text: lines.join('\n') }],
    schema: SCHEMA,
    signal,
    timeoutMs: DRAW_PLAN_MS,
  });
  const subject = clean(out?.subject, 60);
  let request = clean(out?.request, 300);
  if (!subject || request.length < 5) return null;
  let kind = ['chart', 'figure'].includes(out.kind) ? out.kind : 'drawing';
  // A model of a real thing is never boxes and arrows.
  if (kind === 'chart' && physical) [kind, request] = ['drawing', `${subject.replace(/^(a|an|the)\s+/i, '')}, three-quarter view`];
  const words = subject.toLowerCase().replace(/^(a|an|the)\s+/, '').split(' ');
  const followups = kind !== 'drawing'
    ? [`Explain the ${words.join(' ')}`, 'What does each part do?', 'Show a real example']
    : ['Explain how it works', ...(out.inside ? ['Show me the inside'] : ['Show it from another side']), 'What are the main parts?'];
  return {
    subject,
    label: words.slice(-3).join(' '),
    kind,
    request,
    fromScreen: kind === 'drawing' && !!frame && out.fromScreen === true,
    say: `Here is ${article(subject.replace(/^(a|an|the)\s+/i, ''))}.`,
    followups,
  };
}
