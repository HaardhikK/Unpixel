// A stand-in for the preload bridge: plays a fixture with the same events the main process sends.
// `&late=a1,a2` holds those assets back until 20 s; `&fail=a1` makes them come back failed;
// `&slowpics` delays every picture by 25 s; `&nopics` fails every picture at 35 s.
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
  handle: 'A grip on the casing, so the crew can lift a panel away when they service the engine.',
  'hatch latch': 'It locks an access panel shut, so the fast air outside cannot pry it open in flight.',
  'access panel handle': 'The grip used to swing an access panel open on the ground.',
  'accessory gear box': 'A box of gears driven by the shaft. It runs the fuel pump, the oil pump and the generator.',
  'air intake': 'The open front where the air enters, slowed and smoothed before it reaches the fan.',
  'casing cutaway edge': 'Where the drawing cuts the casing open, so you can see inside.',
  'combustor dome': 'The front of the burner. It swirls fuel into the squeezed air so it burns evenly.',
  'combustor liner': 'The hot wall of the burner. Small holes let cooler air in to keep the flame in the middle.',
  'combustor support bracket': 'It holds the burner in place inside the casing while it heats and grows.',
  'cowling interior': 'The inside face of the outer cover, smooth so the bypass air flows cleanly.',
  'engine cowling': 'The outer cover of the engine; it opens like a clamshell for maintenance.',
  'exhaust cone tip': 'The very end of the exhaust cone, where the gas streams finally meet.',
  'fan casing': 'The strong ring round the fan. It holds the blades in if one ever breaks off.',
  'fan hub': 'The centre the fan blades are fixed to; the shaft turns it.',
  'interstage ring': 'A ring between two rows of blades that guides the air from one row to the next.',
  'shaft collar': 'A ring that holds the shaft in place in its bearings.',
  spinner: 'The pointed cap on the fan hub. It splits the incoming air smoothly round the centre.',
  'turbine casing': 'The case round the turbine that keeps the hot gas on the blades.',
  'turbine shroud': 'A tight ring at the turbine blade tips, so little gas leaks past them.',
  'turbine wheel': 'The disc that carries the turbine blades; the hot gas spins it.',
  compressor: 'The rows of blades that squeeze the air many times before the fuel burns in it.',
  'engine casing': 'The core’s outer shell, holding the compressor, burner and turbine in a line.',
  'fan duct': 'The ring-shaped channel the bypass air flows through around the core.',
  'fuel line': 'The pipe that brings fuel from the wing tanks to the burner.',
  'inlet lip': 'The smooth front rim of the engine. It guides air into the fan without letting it tumble.',
  'inlet ring': 'The front ring of the casing that the inlet lip is fixed to.',
  'nozzle interior': 'The inside of the exhaust nozzle, shaped to speed the hot gas up.',
  'rotor shaft': 'The long spindle that links the turbine at the back to the fan and compressor at the front.',
  'stage divider': 'A thin ring that separates one row of blades from the next.',
  'turbine rotor': 'The spinning part of the turbine; it takes power from the hot gas.',
  'engine mount': 'The frame that fixes the nine engines to the bottom of the first stage.',
  'first stage': 'The tall lower booster. It burns for under three minutes, then flies back to land.',
  'second stage': 'The short upper rocket that carries the payload the rest of the way to orbit.',
  'grid flap': 'One panel of a grid fin; together they bite the air to steer the falling booster.',
  'stage separation skirt': 'The band where the two stages let go of each other high above the ground.',
  interstage: 'The black section between the stages; it covers the second stage engine.',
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
// `&slowpics`: every picture arrives 25 s later than usual (F13 busy); `&nopics`: every picture fails at 35 s.
const SLOW_PICS = new URLSearchParams(location.search).has('slowpics');
const SLOW_PICS_S = 25;
const NO_PICS = new URLSearchParams(location.search).has('nopics');
const NO_PICS_S = 35;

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
      const at = NO_PICS ? NO_PICS_S : SLOW_PICS ? a.at + SLOW_PICS_S : LATE.has(id) ? LATE_S : a.at;
      later(t + at, async () => {
        const [svg, png] = await loading;
        if (mine !== turn) return;
        const ms = LATE.has(id) ? at * 1000 : a.ms;
        if (FAIL.has(id) || NO_PICS) return emit('asset', { id, status: 'failed', ms: at * 1000 });
        if (!(svg && png)) return emit('asset', { id, status: 'ready', ms, ...(svg && { svg }), ...(png && { png }) });
        const area = a.pngViewBox ? { pngViewBox: a.pngViewBox } : {};
        emit('asset', { id, status: 'ready', ms, svg: plain(svg), png, ...area });
        later(LABELS_AFTER_S, () => { if (mine === turn) emit('asset', { id, status: 'ready', ms, svg, labelsReady: true, ...area }); });
      });
      // Extra views of the same drawing (interior, exploded) come `at` seconds after it, one by one.
      for (const [layer, l] of Object.entries(NO_PICS ? {} : a.layers || {})) {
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
        const text = NOTES[part] || '';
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
