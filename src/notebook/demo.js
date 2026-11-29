// A stand-in for the preload bridge (`?demo=1`), so the notebook can be looked at in a plain browser.
import { berlinTimeline, rocketFlow, turbofanFlow } from './fixtures/charts.js';
import { falcon9, turbofan } from './fixtures/drawings.js';

const ASSETS = '../overlay/fixtures/assets/';

const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
// A drawing's part names, as main saves them in `parts` (F13 names each component in a comment).
const partsOf = (svg) => [...new Set([...String(svg ?? '').matchAll(/<!--([^>]*?)-->/g)].map((m) => m[1].trim().toLowerCase()).filter(Boolean))];
const ready = (asset, request, more) => {
  const p = { asset, request, kind: 'drawing', status: 'ready', photo: false, ...more };
  if (p.kind === 'drawing' && !p.photo && p.svg) p.parts = partsOf(p.svg);
  return p;
};

// Beats as a live answer saves them: each card opens with a title, `[head, line]` starts a point,
// `{ say, show }` brings in a picture, and every beat carries `at`, its start on the audio clock.
function spoken(...cards) {
  let at = 0.4;
  const beats = cards.flatMap(([title, ...lines]) => lines.map((line, i) => {
    const [head, text] = Array.isArray(line) ? line : [null, line.say ?? line];
    const show = i === 0 ? { type: 'title', card: title, text: title } : head ? { type: 'point', card: title, head } : line.show ?? null;
    const beat = { say: text, show, at: Math.round(at * 1000) / 1000 };
    at += text.length / 15 + 0.3;
    return beat;
  }));
  return { script: { beats }, answer: beats.map((b) => b.say).join(' ') };
}

// The jet's real X-ray and take-apart views, saved with its note the way a live answer saves them.
const layer = async (name) => ({
  svg: await fetch(`${ASSETS}turbofan_${name}.svg`).then((r) => r.text()),
  png: `${ASSETS}turbofan_${name}.webp`,
  pngViewBox: '0 0 1024 688',
});
const jetLayers = { interior: await layer('interior'), exploded: await layer('exploded') };

const ALL = [
  {
    id: 'jet-layers-mi7', createdAt: ago(0.2), topic: 'how a jet engine works',
    question: 'How does a jet engine work?',
    ...spoken(
      ['Air in, fire, air out',
        'A jet engine pulls air in, squeezes it, burns fuel in it and throws it out of the back.',
        { say: 'The big fan at the front moves most of the air; the core behind it does the burning.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
        ['Inside', 'Compressor blades squeeze the air, the combustor burns it, and the turbine takes a little of that energy back to spin the fan.']]),
    pictures: [ready('a1', 'a turbofan jet engine, side view', { svg: turbofan, png: `${ASSETS}turbofan_exterior.webp`, pngViewBox: '0 0 1024 688', layers: jetLayers })],
    sources: [{ url: 'https://en.wikipedia.org/wiki/Turbofan', title: 'Turbofan' }],
  },
  {
    id: 'turbofan-mi1', createdAt: ago(0.6), topic: 'how a jet engine works',
    question: 'How does a jet engine actually push the plane forward?',
    ...spoken(
      ['Suck, squeeze, bang, blow',
        'A jet engine pushes the plane by throwing a huge mass of air backwards, very fast.',
        { say: 'At the front, a wide fan pulls the air in, and most of it flows around the core.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
        ['Squeeze', 'The rest is squeezed by rows of compressor blades to around forty times the pressure outside.'],
        { say: 'Fuel burns in that dense air, and the hot gas spins a turbine on its way out.', show: { type: 'picture', card: 'c1', asset: 'a2' } }],
      ['The engine feeds itself',
        'That turbine drives the fan, so the exhaust powers the intake.',
        { say: 'Push air back, and the plane goes forward.', show: { type: 'photo', asset: 'p3', caption: 'cut open' } }]),
    pictures: [
      ready('a1', 'a turbofan jet engine, side view', { svg: turbofan, png: `${ASSETS}turbofan_exterior.webp`, pngViewBox: '0 0 1024 688' }),
      ready('a2', 'flowchart of a turbofan: fan draws air in; compressor squeezes it; fuel burns; turbine spins; nozzle exhaust', { kind: 'chart', svg: turbofanFlow }),
      ready('p3', 'a turbofan engine cut open on a stand', { photo: true, png: `${ASSETS}turbofan.webp` }),
    ],
    sources: [
      { url: 'https://en.wikipedia.org/wiki/Turbofan', title: 'Turbofan' },
      { url: 'https://www.grc.nasa.gov/www/k-12/airplane/aturbf.html', title: 'Turbofan engine, NASA Glenn Research Center' },
      { url: 'https://www.britannica.com/technology/jet-engine' },
    ],
  },
  {
    id: 'jet-inside-mi8', createdAt: ago(1.5), topic: 'how a jet engine works',
    question: 'What is inside a jet engine?',
    ...spoken(
      ['Under the cowling',
        'Behind the big fan sits a narrow core where the real work happens.',
        { say: 'Cut open, you can follow the air from the fan blades through the compressor into the combustor, and out past the turbine.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
        ['One shaft', 'A main shaft joins the turbine at the back to the fan at the front, so the hot gas keeps the fan turning.']]),
    pictures: [ready('a1', 'a turbofan jet engine cut away to show its inside', { svg: jetLayers.interior.svg, png: jetLayers.interior.png, pngViewBox: jetLayers.interior.pngViewBox })],
    sources: [{ url: 'https://en.wikipedia.org/wiki/Turbofan', title: 'Turbofan' }],
  },
  {
    id: 'bees-honey-mi2', createdAt: ago(3), topic: 'how bees make honey',
    question: 'How do bees turn nectar into honey?',
    ...spoken(
      ['Nectar to honey',
        'Bees turn nectar into honey by adding enzymes and then drying it out.',
        ['Enzymes', 'A forager sips nectar and carries it home in her honey stomach, where enzymes begin splitting the sugars.'],
        ['Fanning', 'In the hive the nectar is passed from bee to bee, and workers fan their wings until most of the water has gone.'],
        'Then each cell is sealed with a cap of wax.']),
    pictures: [],
    sources: [{ url: 'https://en.wikipedia.org/wiki/Honey', title: 'Honey' }],
  },
  {
    id: 'falcon-draw-mi6', createdAt: ago(5), topic: 'falcon 9', kind: 'picture',
    question: 'Draw me a Falcon 9',
    answer: '',
    script: { beats: [{ say: 'Here is a Falcon 9, from the engines up to the fairing.', show: { type: 'picture', card: 'c1', asset: 'a1' }, at: 0.4 }] },
    pictures: [ready('a1', 'a Falcon 9 rocket, full side view', { svg: falcon9, png: `${ASSETS}falcon9.png`, pngViewBox: '211.67 -16.61 603.66 1148.73' })],
    sources: [],
  },
  {
    id: 'rocket-staging-mi3', createdAt: ago(27), topic: 'rocket staging',
    question: 'Why do rockets drop their stages on the way up?',
    ...spoken(
      ['Shedding weight',
        'Rockets drop stages so they stop carrying empty tanks.',
        ['Empty tanks', 'The first stage lifts everything off the pad, but once its fuel is gone it is dead weight.'],
        { say: 'Dropping it lets the smaller second stage reach a much higher speed with the fuel it has left.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
        'Less mass to push means more speed for the same fuel.']),
    pictures: [
      ready('a1', 'flowchart of a launch: liftoff; max-q; stage separation; second stage burn; payload deploy', { kind: 'chart', svg: rocketFlow }),
    ],
    sources: [{ url: 'https://en.wikipedia.org/wiki/Multistage_rocket', title: 'Multistage rocket' }],
  },
  {
    id: 'berlin-wall-mi4', createdAt: ago(76), topic: 'berlin wall',
    question: 'When was the Berlin Wall built, and when did it fall?',
    ...spoken(
      ['A divided city',
        'The Berlin Wall went up overnight on 13 August 1961 and opened on 9 November 1989.',
        { say: 'It was built to stop people leaving East Berlin for the West.', show: { type: 'picture', card: 'c1', asset: 'a1' } },
        ['Twenty-eight years', 'For twenty-eight years it split the city, until mass protests and a confused announcement opened the border crossings.'],
        { say: 'Germany was reunified less than a year later, in October 1990.', show: { type: 'photo', asset: 'p2', caption: 'the Wall' } }]),
    pictures: [
      ready('a1', 'timeline of Berlin: 1791 Brandenburg Gate completed; 1961 Berlin Wall built; 1989 Wall opens; 1990 Germany reunites', { kind: 'chart', svg: berlinTimeline }),
      ready('p2', 'a stretch of the Berlin Wall', { photo: true, png: `${ASSETS}berlin_wall.webp` }),
    ],
    sources: [{ url: 'https://en.wikipedia.org/wiki/Berlin_Wall', title: 'Berlin Wall' }],
  },
  {
    id: 'blue-sky-mi5', createdAt: ago(24 * 9), topic: 'why the sky is blue',
    question: 'Why is the sky blue during the day?',
    ...spoken(
      ['Short waves scatter',
        'The sky is blue because air scatters blue sunlight far more strongly than red.',
        'Sunlight holds every colour mixed together.',
        ['Blue scatters most', 'Tiny air molecules scatter the short blue waves in all directions, so blue reaches your eyes from every part of the sky.'],
        'At sunset the light crosses much more air, the blue is scattered away, and the reds remain.']),
    pictures: [],
    sources: [{ url: 'https://en.wikipedia.org/wiki/Rayleigh_scattering', title: 'Rayleigh scattering' }],
  },
];
// `?demo=empty` shows an empty notebook, `?demo=few` one with too few drawings for a quiz.
const MODE = new URLSearchParams(location.search).get('demo');
const NOTES = MODE === 'empty' ? [] : MODE === 'few' ? ALL.filter((n) => !n.id.startsWith('jet-') && n.id !== 'falcon-draw-mi6') : ALL;

const byId = (id) => NOTES.find((n) => n.id === id);
const summary = ({ id, createdAt, question, topic }) => ({ id, createdAt, question, topic });
const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 40));
const RELATED = { 'turbofan-mi1': ['rocket-staging-mi3'], 'falcon-draw-mi6': ['rocket-staging-mi3'], 'rocket-staging-mi3': ['falcon-draw-mi6', 'turbofan-mi1'] };

window.notebook = Object.freeze({
  list: () => later(NOTES.map(summary)),
  get: (id) => later(structuredClone(byId(id) ?? null)),
  search: (text) => {
    const q = words(text);
    return later(NOTES.filter((n) => q.some((w) => words(`${n.question} ${n.topic} ${n.answer}`).includes(w))).map(summary));
  },
  related: (id) => later((RELATED[id] ?? []).map((r) => summary(byId(r)))),
  meta: () => later(NOTES.map((n) => {
    const ready = n.pictures.filter((p) => p.status === 'ready');
    return { id: n.id, pictures: ready.length, drawings: ready.filter((p) => p.parts?.length).map((p) => ({ asset: p.asset, parts: p.parts.filter((x) => !(p.dropLabels ?? []).includes(x)) })) };
  })),
  weekly: () => later(!NOTES.length ? [] : [
    { day: NOTES[0].createdAt.slice(0, 10), topics: [{ topic: 'how a jet engine works' }, { topic: 'how bees make honey' }, { topic: 'falcon 9' }] },
    { day: NOTES[3].createdAt.slice(0, 10), topics: [{ topic: 'rocket staging' }] },
    { day: NOTES[4].createdAt.slice(0, 10), topics: [{ topic: 'berlin wall' }] },
  ]),
  stats: () => later({
    notes: NOTES.length, pictures: 7,
    steps: [
      { step: 'asset', partner: 'espresso', model: 'espresso', avgMs: 5180, runs: 6 },
      { step: 'plan', partner: 'gemini', model: 'gemini-3.8-flash', avgMs: 4210, runs: 5 },
      { step: 'research', partner: 'tavily', model: 'basic', avgMs: 1380, runs: 5 },
      { step: 'speak', partner: 'gradium', model: 'default', avgMs: 610, runs: 5 },
      { step: 'route', partner: 'gemini', model: 'gemini-decision-1', avgMs: 452, runs: 5 },
    ],
  }),
  setNote: (id, text) => {
    const note = byId(id);
    if (note) note.userNote = text;
    return later(Boolean(note));
  },
  partInfo: ({ part }) => new Promise((resolve) => setTimeout(() => resolve(`The ${part.toLowerCase()} is one stage of the engine's path for air: it hands the flow on to the next part.`), 500)),
  replay: (id) => console.log('replay', id),
  open: (url) => console.log('open', url),
  onChange: () => () => {},
});
