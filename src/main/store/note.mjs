// Turns an answer record into the stored note. Everything in it came from a model or the web: kept as plain text.

// Ids become file names. Note ids are a slug plus a time suffix ("attention-is-all-you-need-mx0stin4");
// asset ids are what the script allows ("a1", "p2").
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const ASSET_ID = /^[a-z][a-z0-9]{0,7}$/i;
const PNG_PREFIX = 'data:image/png;base64,';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const MAX_SVG = 4 * 1024 * 1024;

export const isNoteId = (id) => typeof id === 'string' && ID.test(id);
export const isAssetId = (id) => typeof id === 'string' && ASSET_ID.test(id);

const text = (v, max = 2000) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const ms = (v) => Math.max(0, Math.min(4_294_967_295, Math.round(Number(v) || 0)));
const isWebUrl = (u) => {
  try {
    return ['http:', 'https:'].includes(new URL(u).protocol);
  } catch {
    return false;
  }
};

const MAX_USER_NOTE = 4000;

// The learner's own words: plain text, line breaks kept, control characters dropped.
export const cleanUserNote = (v) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').slice(0, MAX_USER_NOTE);

// Card text in the order it was set: titles, points and tags, each with the card's label.
function points(script) {
  const labels = new Map((script.cards ?? []).map((c) => [c.id, text(c.label, 40)]));
  return (script.beats ?? [])
    .map((b) => b.show)
    .filter((s) => s && ['title', 'point', 'tag'].includes(s.type))
    .map((s) => ({ kind: s.type, card: labels.get(s.card) ?? '', head: text(s.text ?? s.head, 120) }))
    .filter((p) => p.head);
}

// Each spoken beat gets `at`, the second it started on the audio clock (lines with no words were not spoken).
function withTimes(script, times) {
  if (!Array.isArray(times) || !times.length || !Array.isArray(script.beats)) return script;
  let line = 0;
  const beats = script.beats.map((b) => {
    if (!String(b?.say ?? '').trim()) return b;
    const at = Number(times[line++]);
    return Number.isFinite(at) && at >= 0 ? { ...b, at: Math.round(at * 1000) / 1000 } : b;
  });
  return { ...script, beats };
}

function decodePng(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX)) return null;
  const buf = Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64');
  return buf.subarray(0, 4).equals(PNG_MAGIC) ? buf : null;
}

export const LAYERS = ['interior', 'exploded'];
const viewBoxText = (v) => (/^[-\d.\s]{1,80}$/.test(String(v ?? '')) ? String(v) : '');
const names = (list) => (Array.isArray(list) ? list : []).map((n) => text(n, 60)).filter(Boolean).slice(0, 60);

// Returns { note, files } where files maps an asset id to { svg?, png? (Buffer) }.
export function toNote(record, traceRows = []) {
  const script = withTimes(record.script ?? {}, record.beatTimes);
  const id = isNoteId(record.id) ? record.id : `note-${Date.now().toString(36)}`;
  const createdAt = Number.isNaN(Date.parse(record.createdAt)) ? new Date().toISOString() : new Date(record.createdAt).toISOString();
  const requests = new Map((script.assets ?? []).map((a) => [a.id, a]));
  const files = {};
  const pictures = (record.assets ?? [])
    .filter((a) => isAssetId(a?.id))
    .map((a) => {
      const asked = requests.get(a.id) ?? {};
      const svg = typeof a.svg === 'string' && a.svg.length <= MAX_SVG ? a.svg : null;
      const png = decodePng(a.png);
      if (svg || png) files[a.id] = { ...(svg && { svg }), ...(png && { png }) };
      // X-ray and take-apart views: their pictures are files "<asset>.<layer>", the rest stays in the note.
      const layers = {};
      for (const layer of LAYERS) {
        const l = a.layers?.[layer];
        const lsvg = typeof l?.svg === 'string' && l.svg.length <= MAX_SVG ? l.svg : null;
        const lpng = decodePng(l?.png);
        if (!lsvg || !lpng) continue;
        files[`${a.id}.${layer}`] = { svg: lsvg, png: lpng };
        layers[layer] = { pngViewBox: viewBoxText(l.pngViewBox), parts: names(l.parts) };
      }
      return {
        asset: a.id,
        request: text(asked.request, 600),
        kind: text(asked.kind, 20) || 'drawing',
        photo: Boolean(asked.photo),
        hasPng: Boolean(png),
        status: a.status === 'ready' && svg ? 'ready' : 'failed',
        ms: ms(a.ms),
        cached: Boolean(a.cached),
        // What a replay needs to show the picture exactly as it was: the PNG's area, the labels left out, the parts.
        figure: Boolean(asked.figure),
        pngViewBox: viewBoxText(a.pngViewBox),
        dropLabels: names(a.dropLabels),
        parts: names(a.parts),
        ...(Object.keys(layers).length && { layers }),
      };
    });
  const plan = (record.timings ?? []).filter((t) => t.step === 'plan' && t.status === 'ok').at(-1);
  const scriptMs = (record.timings ?? []).find((t) => t.step === 'script')?.ms ?? 0;
  const note = {
    id,
    createdAt,
    // 'picture' for a picture-only answer (no explanation text), 'answer' otherwise.
    kind: record.kind === 'picture' ? 'picture' : 'answer',
    question: text(record.question, 500),
    title: text(record.title, 300),
    topic: text(script.topic, 60) || 'untitled',
    answer: record.kind === 'picture' ? '' : (script.beats ?? []).map((b) => text(b.say, 400)).filter(Boolean).join(' '),
    points: points(script),
    pictures,
    sources: (record.sources ?? []).filter((s) => isWebUrl(s?.url)).map((s) => ({ url: String(s.url).slice(0, 2000), title: text(s.title, 300) })),
    model: text(plan?.model, 60),
    totalMs: ms(scriptMs),
    userNote: cleanUserNote(record.userNote),
    script,
    trace: traceRows.map((r) => traceRow(r, createdAt)),
  };
  return { note, files };
}

// One stored pipeline step. `id` (from trace.mjs) lets a step that arrives late be appended exactly once.
export function traceRow(r, fallbackAt = new Date().toISOString()) {
  const id = text(r?.id, 80);
  return {
    ...(id && { id }),
    step: text(r?.step, 60),
    partner: text(r?.partner, 40),
    model: text(r?.model, 60),
    at: Number.isNaN(Date.parse(r?.at)) ? fallbackAt : r.at,
    ms: ms(r?.ms),
    status: text(r?.status, 20),
    detail: text(r?.detail, 300),
  };
}

// The same step saved twice is one row: by id, or (rows saved before ids existed) by what and when.
export const rowKey = (r) => r.id || `${r.step}|${r.at}|${r.ms}|${r.status}`;

// The fields the notebook's list needs.
export const summary = (n) => ({ id: n.id, kind: n.kind ?? 'answer', createdAt: n.createdAt, question: n.question, topic: n.topic, title: n.title, answer: n.answer, userNote: n.userNote ?? '' });

// What the embedding of a note is made from.
export const embeddingText = (n) => [n.question, n.topic, n.userNote, n.answer].filter(Boolean).join('\n');

// Step names carry the asset id ("asset a2"); statistics group them by kind of step.
export const stepName = (step) => String(step).replace(/\s+a\d+$/i, '');

// The one or two sentences of an answer that share the most words with a question, in their original order.
export function bestSentences(answer, question, count = 2) {
  const wanted = new Set(tokens(question, 40));
  const sentences = String(answer ?? '').match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const scored = sentences.map((s, i) => ({ s, i, n: tokens(s, 60).filter((t) => wanted.has(t)).length }));
  const top = scored.filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, count);
  return (top.length ? top.sort((a, b) => a.i - b.i) : scored.slice(0, 1)).map((x) => x.s).join(' ');
}

// "today", "yesterday", "3 days ago (25 Nov)", "on 2 Oct": how the planner can refer to an earlier note.
export function whenText(iso, now = new Date()) {
  const date = new Date(iso);
  const days = Math.round((new Date(now.toDateString()) - new Date(date.toDateString())) / 86_400_000);
  const label = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return days < 14 ? `${days} days ago (${label})` : `on ${label}`;
}

const STOP = new Set(('a an the and or but of to in on at for from by with about into over under is are was were be been being do does did ' +
  'how what why when where which who whom whose this that these those it its i me my you your we our they them their he she his her ' +
  'can could would should will shall may might must there here than then so as if not no yes up down out just very much many more most ' +
  'tell explain show please mean means work works happen happens thing things actually really').split(' '));

// Lowercase content words, the same rule the text index uses (split on anything not a letter or digit).
export function tokens(s, max = 12) {
  const seen = new Set();
  for (const t of String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (t.length > 1 && !STOP.has(t)) seen.add(t);
    if (seen.size >= max) break;
  }
  return [...seen];
}
