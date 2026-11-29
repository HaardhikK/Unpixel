// A stand-in for the preload bridge: plays a fixture with the same events the main process sends.
// `&late=a1,a2` holds those assets back until 20 s; `&fail=a1` makes them come back failed.
// A fixture with "stream": true arrives the way the planner streams it: the first beats, the rest
// shortly after, then the end of the script with its follow-ups (`&slowend`: much later). `&voice` adds streamed speech, so the
// player runs on the speech clock. A drawing with "png" comes the way the pipeline sends it: the
// shaded picture with a plain SVG first, its labelled SVG about 3 s later. Its "layers" come as
// `asset-layer` events afterwards. While thinking it sends `progress` lines (and with `&voice`
// `progress-audio`, cut with `progress-cut` when the answer starts).
import { streamProgress, streamSpeech } from './speech.js';

const FIXTURES = ['rocket', 'compare', 'berlin', 'jet', 'germany', 'full', 'thinking', 'model', 'paper'];
const KEYWORDS = [
  [/rocket|orbit|falcon|space/i, 'rocket'],
  [/jet|engine|turbine|plane|fly/i, 'jet'],
  [/train|rail|map|hamburg|cities/i, 'germany'],
  [/berlin|wall|germany|history/i, 'berlin'],
  [/munich|london|business|trip|compare|versus|vs/i, 'compare'],
];
const THINKING_S = 3;
const PROGRESS = ['Reading what is on your screen.', 'Searching the web from three angles.', 'Drawing it now.'];
const LATE_S = 20;
// What main's fast model says about a clicked part, for the parts the demos name.
const NOTES = {
  'intake lip': 'The smooth front rim of the engine. It guides air into the fan without letting it tumble.',
  'access panel': 'Removable panels in the casing, so mechanics can reach the compressor and pipes inside.',
  nacelle: 'The streamlined outer casing. It holds everything together and guides the bypass air.',
  'exhaust nozzle': 'The ring at the back where the hot gas leaves; its shape speeds the jet up.',
  'exhaust cone': 'The cone in the middle of the exhaust. It smooths the hot gas as it leaves.',
  'fan blade': 'The big front blades. They push most of the air around the core, which makes most of the thrust.',
  'compressor blade': 'Rows of small blades that squeeze the air many times before the fuel burns in it.',
  'turbine blade': 'Blades spun by the hot gas; they drive the fan and compressor through the shaft.',
  'main shaft': 'The long spindle that links the turbine at the back to the fan and compressor at the front.',
  'nose cone': 'The pointed tip of the fairing; it parts the air on the way up.',
  'upper fairing': 'The shell that holds the satellite and splits in two once the air is thin.',
  'interstage skirt': 'The black band between the two stages, where they let go of each other.',
  'grid fin': 'Lattice fins that fold out to steer the booster back to its landing spot.',
  'engine nozzle': 'The bell of an engine. Nine of them push the whole rocket off the pad.',
};
const FIRST_BEATS = 4;
const LABELS_AFTER_S = 3;
const LABEL_LAYER = '<g fill="#ffffff" stroke="#ffffff"';
const plain = (svg) => (svg.includes(LABEL_LAYER) ? svg.slice(0, svg.indexOf(LABEL_LAYER)) + '</svg>' : svg);
const flag = (name) => new Set((new URLSearchParams(location.search).get(name) || '').split(',').filter(Boolean));
const LATE = flag('late');
const FAIL = flag('fail');
const VOICE = new URLSearchParams(location.search).has('voice');
const SLOW_END = new URLSearchParams(location.search).has('slowend');

const url = (path) => new URL(path, import.meta.url);

async function dataUrl(path) {
  const blob = await (await fetch(url(path))).blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

export function createMockBridge(first) {
  const handlers = new Map();
  let timers = [];
  let turn = 0;
  let current = FIXTURES.includes(first) ? first : FIXTURES[0];

  const emit = (name, payload) => (handlers.get(name) || []).forEach((fn) => fn(payload));
  const later = (seconds, fn) => timers.push(setTimeout(fn, seconds * 1000));
  const cancel = () => { timers.forEach(clearTimeout); timers = []; turn++; };

  async function run(name, typed) {
    cancel();
    const mine = turn;
    current = name;
    let fixture = await (await fetch(url(`./${name}.json`))).json();
    // A fixture "like" another plays that one's answer with its own thinking phase.
    if (fixture.like) fixture = { ...(await (await fetch(url(`./${fixture.like}.json`))).json()), ...fixture };
    if (mine !== turn) return;
    const think = fixture.thinking || THINKING_S;
    const voiced = VOICE || !!fixture.voiceProgress;
    let t = 0;
    if (!typed) {
      later(0, () => emit('state', { state: 'listening' }));
      const words = fixture.question.split(' ');
      words.forEach((_, i) => later(0.5 + i * 0.26, () => emit('transcript', { text: words.slice(0, i + 1).join(' '), final: i === words.length - 1 })));
      t = 0.9 + words.length * 0.26;
    }
    later(t, () => emit('state', { state: 'thinking' }));
    // What main says it is doing while thinking: a line in the pill, spoken with `&voice` (or a
    // fixture's "voiceProgress"), cut with a short fade when the answer is ready.
    const lines = fixture.progress || PROGRESS;
    lines.forEach((text, k) => {
      const at = t + 0.4 + (k * think) / lines.length;
      later(at, () => emit('progress', { text, step: `step-${k}` }));
      if (voiced) later(at + 0.3, () => streamProgress(text, { later, emit }));
    });
    if (voiced) later(t + think - 0.16, () => emit('progress-cut', { fadeMs: 150 }));
    for (const [id, a] of Object.entries(fixture.assets || {})) {
      const loading = Promise.all([a.svg && fetch(url(a.svg)).then((r) => r.text()), a.png && dataUrl(a.png)]);
      const at = LATE.has(id) ? LATE_S : a.at;
      later(t + at, async () => {
        const [svg, png] = await loading;
        if (mine !== turn) return;
        const ms = LATE.has(id) ? at * 1000 : a.ms;
        if (FAIL.has(id)) return emit('asset', { id, status: 'failed', ms: at * 1000 });
        if (!(svg && png)) return emit('asset', { id, status: 'ready', ms, ...(svg && { svg }), ...(png && { png }) });
        const area = a.pngViewBox ? { pngViewBox: a.pngViewBox } : {};
        emit('asset', { id, status: 'ready', ms, svg: plain(svg), png, ...area });
        later(LABELS_AFTER_S, () => { if (mine === turn) emit('asset', { id, status: 'ready', ms, svg, labelsReady: true, ...area }); });
      });
      // Extra views of the same drawing (interior, exploded) come `at` seconds after it, one by one.
      for (const [layer, l] of Object.entries(a.layers || {})) {
        const files = Promise.all([l.svg && fetch(url(l.svg)).then((r) => r.text()), l.png && dataUrl(l.png)]);
        later(t + at + l.at, async () => {
          const [svg, png] = await files;
          if (mine === turn) emit('asset-layer', { id, layer, status: 'ready', ...(svg && { svg }), ...(png && { png }), ...(l.pngViewBox && { pngViewBox: l.pngViewBox }) });
        });
      }
    }
    const script = fixture.script;
    if (VOICE) later(t + think, () => streamSpeech(script.beats, { later, emit, start: 0 }));
    if (!fixture.stream) {
      later(t + think, () => {
        emit('script', { script });
        emit('state', { state: 'speaking' });
      });
      return;
    }
    const { followups, beats, ...head } = script;
    later(t + think, () => {
      emit('script', { script: { ...head, beats: beats.slice(0, FIRST_BEATS) }, partial: true });
      emit('state', { state: 'speaking' });
    });
    // `&slowend`: the rest of the script and its end come only after the first beats have played out.
    const tail = SLOW_END ? 30 : 1.2;
    later(t + think + tail, () => emit('beats', { from: FIRST_BEATS, beats: beats.slice(FIRST_BEATS) }));
    later(t + think + tail + 1.2, () => emit('script-end', { followups }));
  }

  function pick(text) {
    const hit = KEYWORDS.find(([re]) => re.test(text));
    if (hit) return hit[1];
    return FIXTURES[(FIXTURES.indexOf(current) + 1) % FIXTURES.length];
  }

  // `&check` runs the robustness check instead of a fixture.
  if (new URLSearchParams(location.search).has('check')) setTimeout(() => import('./check.js').then((m) => m.runCheck()), 600);
  else setTimeout(() => run(current, false), 900);

  // For checks in the browser: send any event, as main would.
  window.unpixelDemo = { emit };

  // `&backdrop=dark|light` sets the desktop behind the demo (main samples it under the face); B flips it.
  let dark = new URLSearchParams(location.search).get('backdrop') === 'dark';
  setTimeout(() => emit('backdrop', { dark }), 0);
  addEventListener('keydown', (e) => {
    if (e.key !== 'b' || e.target.closest?.('input')) return;
    dark = !dark;
    emit('backdrop', { dark });
  });

  return {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    send(name, payload) {
      if (name === 'ask-text') {
        emit('transcript', { text: payload.text, final: true });
        run(pick(payload.text), true);
      } else if (name === 'part-info') {
        const part = String(payload.part || '').toLowerCase();
        const text = NOTES[part] || `The ${part} is one of the parts of ${payload.subject || 'this'}.`;
        setTimeout(() => emit('part-info', { id: payload.id, text }), 400);
      } else if (name === 'open-notebook') {
        console.log('demo: the notebook would open now');
      } else if (name === 'speech-done') {
        // As main does: the answer is over once its speech has played.
        emit('state', { state: 'idle' });
      } else if (name === 'interrupt' || name === 'clear') {
        cancel();
      }
    },
  };
}
