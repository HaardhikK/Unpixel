// What a question wants (the router), what it points at on screen (identify), and the drawing drafted from it.
import { decide, generateJson, imagePart } from '../partners/gemini.mjs';
import { MODELS } from '../models.mjs';
import { DRAFT_MS, IDENTIFY_MS, ROUTE_MS } from '../timing.mjs';

const MIN_CONFIDENCE = 0.6;

const FORMS = {
  list: 'A set of separate items, kinds, reasons or ideas to enumerate.',
  comparison: 'Two or more specific things weighed against each other; differences and similarities.',
  steps: 'How to do or solve something; an ordered procedure or worked solution.',
  timeline: 'Events ordered in time; history, origins, chronology.',
  numbers: 'Quantities, statistics, sizes or amounts compared as figures.',
  object: 'A single physical thing or system: what it is, its parts, how it works.',
  place: 'A city, country, region or landmark and where things are.',
};

// What the learner wants back. Each intent has its own path in answer.mjs.
const INTENTS = {
  explain: 'An answer: a question of any kind, or a request to explain, teach, describe, compare or summarise. Also when they ask for a picture and an explanation together.',
  draw: 'Only a picture: they ask to draw, show, sketch, generate or picture a thing, a 3D model or an interactive diagram of it ("draw me a model of that", "make me a 3D model of it", "make me an interactive diagram of this", "show me what a turbofan looks like") and ask nothing else.',
};

const QUESTIONS = {
  intent: { type: 'choice', instructions: 'What does the user want back?', criteria: INTENTS },
  form: { type: 'choice', instructions: 'Which layout best fits the answer to this question?', criteria: FORMS },
  difficulty: {
    type: 'choice',
    instructions: 'How much reasoning does a correct, well-explained answer need?',
    criteria: {
      easy: 'A clear factual or explanatory answer about a familiar subject that a knowledgeable teacher gives straight away.',
      hard: 'Several steps of careful reasoning, tricky maths, or a proof; or reading a dense table or detailed figures off a screenshot.',
    },
  },
  screen: {
    type: 'noul',
    instructions: 'Does the user refer to something on their screen (the page, paper, video, picture or object they are looking at), for example with words like it, this, that, the paper, the video, what am I looking at?',
  },
  physical: {
    type: 'noul',
    instructions: 'Is the main subject a physical thing (machine, vehicle, organism, organ, building, landmark) whose picture would help explain it?',
  },
};

const DEFAULT_ROUTE = { intent: 'explain', form: null, difficulty: 'easy', physical: false, screen: null };

// Words that make a request an explanation even when it also asks for a picture.
const EXPLAIN_WORDS = /\b(explain|why|how|what(?:'s| is| are| does)|tell me|teach|describe|summar|compare|difference)\b/i;
// A request that may be for a picture only: the research waits for the router before it starts.
export const DRAW_HINT = /\b(draw|sketch|show me|picture|model|image|render|generate|illustrat|diagram|visuali[sz]e|what .* looks? like)\b/i;
// A request plainly for a picture alone ("make me an interactive diagram of this", "diagram this", "draw the
// architecture") takes the picture path whatever the router says, unless it also asks for an explanation.
const DRAW_ONLY = /^\s*(?:(?:hey|ok|okay|so|now|please|pls)[\s,]+)*(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:(?:draw|sketch|diagram|illustrate|render|visuali[sz]e|animate)\b|(?:generate|make|create|build|give|produce|show)(?:\s+(?:me|us))?\s+(?:(?:an?|the|one|some|this|that)\s+)?(?:[\w-]+\s+){0,2}?(?:diagram|drawing|picture|model|figure|sketch|illustration|visual|image|animation|schematic)s?\b)/i;
// "show me what this looks like", "what does it look like".
const LOOKS_LIKE = /\b(?:show (?:me|us) )?what (?:does )?(?:it|this|that|they|these|those|the [\w-]+(?: [\w-]+)?) (?:looks?|look) like\b/i;
export const isDrawOnly = (text) => {
  const t = String(text ?? '');
  return (DRAW_ONLY.test(t) && !EXPLAIN_WORDS.test(t)) || (LOOKS_LIKE.test(t) && !/\b(explain|why|how)\b/i.test(t));
};
// The request names no thing of its own ("make a 3D model of it", "show me what this looks like"): what it means
// comes from the attached source, the screen, the previous answer or a search.
const NAMELESS = /\b(?:of|draw|model|render|show(?: me)?|visuali[sz]e|diagram|illustrate|sketch)\s+(?:it|this|that|them|these|those)\b|\bwhat (?:does )?(?:it|this|that|they) (?:looks?|look) like\b|^\s*(?:draw|sketch|diagram|visuali[sz]e|illustrate|render|animate)\s+(?:it|this|that)?\s*[.!?]?\s*$/i;
export const isNameless = (text) => NAMELESS.test(String(text ?? ''));
// A research paper or article on screen: its abstract and summaries are searched for.
const DOCUMENT = /\.pdf\b|\barxiv\b|\b(paper|article|thesis|study|preprint)\b/i;
export const isDocument = (...texts) => texts.some((t) => DOCUMENT.test(String(t ?? '')));

const DEICTIC = /\b(this|that one|these|those|here|on (?:my |the )?screen|in the (?:video|picture|image))\b/i;

export const isDeictic = (text) => DEICTIC.test(text);

// Browser titles end in the browser's name and often the profile ("\u2026 - Personal - Microsoft\u200b Edge", with a
// zero-width space) and "and 2 more pages"; only the page's own title is kept.
export function cleanTitle(title = '') {
  return String(title)
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s+[-\u2013\u2014|]\s+(?:YouTube|Google Chrome|Chromium|Mozilla Firefox|Microsoft Edge|Opera|Brave)\b.*$/i, '')
    .replace(/\s+and \d+ more pages?\b.*$/i, '')
    .replace(/\s+[-\u2013\u2014|]\s+(?:Personal|Work|Profile \d+|Guest|InPrivate)\s*$/i, '')
    .trim()
    .slice(0, 200);
}

// document: the question points at a paper or article on screen.
export async function route({ text, frame, title, document = false, signal }) {
  const input = `User question: ${text}\n${title ? `Window title: ${title}\n` : ''}${frame ? 'The screenshot shows their screen.\n' : ''}`;
  try {
    const answers = await decide(input, QUESTIONS, { image: frame ?? undefined, signal, timeoutMs: ROUTE_MS });
    const form = answers.form?.confidence >= MIN_CONFIDENCE ? answers.form.choice : null;
    const hard = document || (answers.difficulty?.confidence >= MIN_CONFIDENCE && answers.difficulty.choice === 'hard');
    // A picture only when the router is sure and nothing in the words asks for an explanation as well.
    const draw = isDrawOnly(text) || (answers.intent?.choice === 'draw' && answers.intent.confidence >= MIN_CONFIDENCE && !EXPLAIN_WORDS.test(text));
    return {
      intent: draw ? 'draw' : 'explain',
      form: form in FORMS ? form : null,
      difficulty: hard ? 'hard' : 'easy',
      physical: Number(answers.physical?.noul) >= MIN_CONFIDENCE,
      document,
      screen: Number.isFinite(Number(answers.screen?.noul)) ? Number(answers.screen.noul) : null,
      confidence: { intent: answers.intent?.confidence, form: answers.form?.confidence, difficulty: answers.difficulty?.confidence },
    };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ...DEFAULT_ROUTE, intent: isDrawOnly(text) || (DRAW_HINT.test(text) && !EXPLAIN_WORDS.test(text)) ? 'draw' : 'explain', document, error: err.message };
  }
}

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    drawing: { type: 'boolean', description: 'True only if the answer is best built around a labelled drawing of one concrete physical thing.' },
    request: { type: 'string', description: 'The real thing and the view, e.g. "a turbofan jet engine, side cutaway view". Empty when drawing is false.' },
  },
  required: ['drawing', 'request'],
};

const DRAFT_SYSTEM = `You decide, from a learner's question alone, whether a good teacher would explain it around a labelled drawing of one concrete physical thing (a machine, vehicle, instrument, organ, plant, animal or structure whose parts matter). An event centred on one real thing counts: draw that thing (the Berlin Wall's history: "a standing section of the Berlin Wall, front view"; the Colosseum's games: "the Roman Colosseum, exterior view"). Pure processes, numbers, comparisons, advice and definitions are not drawings.
If yes, write the picture request: name the whole real thing and a clear, standard, recognisable view, nothing else ("a two-stage orbital rocket, full side view", "cutaway of a turbofan jet engine, side view", "the human heart, front view", "a bicycle, side view"). A question about one aspect of the thing ("bypass air", "why the blades do not melt") still gets the whole thing, never the concept. Never use the words how, process, works, diagram, labelled, comparison or textbook.`;

// Drafts the main drawing straight from the question, so the slow picture can start before the plan exists.
export async function draftDrawing({ text, frame, title, signal }) {
  const out = await generateJson({
    model: MODELS.flash,
    system: DRAFT_SYSTEM,
    parts: [...(frame ? [imagePart(frame)] : []), { text: `Question: ${text}${title ? `\nWindow title: ${title}` : ''}` }],
    schema: DRAFT_SCHEMA,
    signal,
    timeoutMs: DRAFT_MS,
  });
  const request = String(out?.request ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return out?.drawing === true && request.length > 5 ? request : '';
}

const SUBJECT_SCHEMA = {
  type: 'object',
  properties: {
    subject: { type: 'string', description: 'The specific thing the user points at, in 2 to 6 words, e.g. "turbofan jet engine". Empty if unclear.' },
    figure: {
      type: 'object',
      description: 'The one figure, diagram or photo on screen that shows the subject itself, if there is one.',
      properties: {
        present: { type: 'boolean', description: 'True only if a figure, diagram or photo of the subject is clearly visible.' },
        kind: { type: 'string', enum: ['diagram', 'photo', 'none'], description: 'diagram: a drawn figure, chart or schematic (e.g. in a paper); photo: a photograph or video frame of a real object.' },
        what: { type: 'string', description: 'Words naming what the figure shows, e.g. "the Transformer model architecture, encoder and decoder stacks".' },
        box: {
          type: 'object',
          description: 'Generous bounding box of the whole figure, as fractions of the screenshot width and height (0 to 1).',
          properties: { x0: { type: 'number' }, y0: { type: 'number' }, x1: { type: 'number' }, y1: { type: 'number' } },
          required: ['x0', 'y0', 'x1', 'y1'],
        },
        whole: { type: 'boolean', description: 'True if the whole figure is visible, not cut off by the screen edge.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'The text labels visible inside the figure, up to 20.' },
      },
      required: ['present', 'kind', 'what', 'box', 'whole', 'labels'],
    },
  },
  required: ['subject', 'figure'],
};

// Names what "this" refers to, so the research can search for the right thing, and finds the figure on screen
// that shows it (a diagram in a paper, a paused video frame), so F13 can redraw that figure.
// `previous`: the subject of the answer a moment ago, which "it" may mean (its card may still be on screen).
export async function identify({ text, frame, title, previous = '', signal }) {
  const out = await generateJson({
    model: MODELS.vision,
    system: 'You look at a screenshot of the user\'s screen and name the one thing their question refers to. Be specific and literal ("V8 car engine", not "engine"). If nothing on screen fits, leave the subject empty. Then say whether a figure, diagram or photo on screen shows that thing, and where.',
    parts: [imagePart(frame), { text: `Question: ${text}\n${title ? `Window title: ${title}\n` : ''}${previous ? `Their previous question, a moment ago, was answered about: ${previous}. Its card may still be on screen.\n` : ''}` }],
    schema: SUBJECT_SCHEMA,
    signal,
    timeoutMs: IDENTIFY_MS,
  });
  const f = out?.figure;
  const figure = f?.present === true && f.whole !== false && ['diagram', 'photo'].includes(f.kind) && String(f.what ?? '').trim()
    ? {
      kind: f.kind,
      what: String(f.what).replace(/\s+/g, ' ').trim().slice(0, 160),
      box: f.box,
      labels: (Array.isArray(f.labels) ? f.labels : []).map((l) => String(l).replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean).slice(0, 20),
    }
    : null;
  return { subject: String(out?.subject ?? '').trim().slice(0, 80), figure };
}
