import { getBridge } from './bridge.js';
import { createPen } from './pen.js';
import { createStage } from './stage.js';
import { createPlayer } from './player.js';
import { createAudio } from './audio.js';
import { createStatus } from './elements/status.js';
import { createPills } from './elements/pills.js';
import { createTyping } from './elements/typing.js';
import { forgetLayers, offerLayer, watchLayers } from './elements/layers.js';
import { watchNames } from './elements/names.js';
import { watchPartCards } from './elements/part-card.js';
import { createCaptions } from './elements/captions.js';
import { createLinks } from './elements/links.js';
import { watchHits } from './elements/hits.js';
import { sound } from './sound.js';

const AUDIO_WAIT_MS = 1500;

const { bridge, demo } = await getBridge();
document.documentElement.classList.toggle('demo', demo);

const pen = createPen(document.getElementById('pen'), { onOpen: () => bridge.send('open-notebook', {}) });
const stage = createStage(document.getElementById('stage'), { pen, onMoved: () => pills.reflow() });
const audio = createAudio();
// Spoken progress lines while thinking play on their own queue, so the answer's clock never counts them.
const voiceOver = createAudio();
const status = createStatus(document.getElementById('status'));
const captions = createCaptions(document.body);
const links = createLinks(document.getElementById('arrows'));
pen.setHome(() => stage.homePoint());
// Everything on screen the pills must keep clear of.
const box = (n) => {
  const r = n && n.getBoundingClientRect();
  return r && r.width && parseFloat(getComputedStyle(n).opacity) > 0.05 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
};
// (The face is kept clear of at its resting spot by the pills themselves: here it may still be gliding home.)
const taken = () => [...stage.rects, box(document.querySelector('#status .status')), box(document.querySelector('.captions.on'))].filter(Boolean);

let state = 'idle';
let micSession;
let player = null;
let assets = new Map();
let audioWait = 0;
let pillsLater = 0;
// Beat times and the end of the speech stream can arrive just before the script that they belong to.
let early = { beats: new Map(), audioEnded: false };

const pills = createPills(document.getElementById('pills'), {
  taken,
  onAsk: (text) => ask(text),
  onClear: () => {
    bridge.send('clear', {});
    setState('idle');
    clearAll(true);
  },
});

const typing = createTyping(document.getElementById('typing'), {
  onSubmit: (text) => ask(text),
  onToggle: (open) => setInteractive(open || hovering),
  // Closed without asking: main must hear it, or the window stays in front of the desktop.
  onDismiss: () => bridge.send('interrupt', {}),
});

let interactive = false;
let hovering = false;
watchNames();
watchLayers();
watchHits(bridge);
// The current answer's subject and spoken lines, for notes on a clicked part.
let lesson = { subject: '', says: [] };
const partCards = watchPartCards({ bridge, lesson: () => lesson, onAsk: (text) => ask(text), onChange: () => recheckHover() });

// While a card is held the window keeps the pointer, wherever it goes.
const held = () => ['dragging', 'holding'].some((c) => document.documentElement.classList.contains(c));
function setInteractive(on) {
  on = on || held();
  if (on === interactive) return;
  interactive = on;
  bridge.send('interactive', { on });
}

document.addEventListener('pointerover', (e) => {
  hovering = !!e.target.closest('.hit');
  setInteractive(hovering || typing.isOpen || partCards.isOpen);
});
document.addEventListener('pointerout', (e) => {
  hovering = !!(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.hit'));
  setInteractive(hovering || typing.isOpen || partCards.isOpen);
});

function ask(text) {
  pills.hide();
  setTimeout(recheckHover, 300);
  bridge.send('ask-text', { text });
}

function stopPlayback() {
  clearTimeout(audioWait);
  if (player) player.stop();
  player = null;
  audio.stop();
  voiceOver.stop();
  captions.reset();
}

// Removed elements send no pointerout, so look again at what is under the pointer.
function recheckHover() {
  hovering = !!document.querySelector('.hit:hover');
  setInteractive(hovering || typing.isOpen || partCards.isOpen);
}

function clearAll(immediate = false) {
  clearTimeout(pillsLater);
  if (immediate) forgetLayers();
  partCards.close();
  stopPlayback();
  links.clear();
  pills.hide();
  stage.clear(immediate).then(recheckHover);
}

function setState(next, recording) {
  if (next === state) return;
  const was = state;
  state = next;
  status.set(next);
  pen.setMode(next);
  sound.speaking = next === 'speaking';
  // Progress lines belong to thinking only.
  if (next !== 'thinking' && voiceOver.playing) voiceOver.fade(60);
  if (was === 'listening' && !demo) {
    audio.stopMic();
    bridge.send('mic-stop', { recording: micSession });
    micSession = undefined;
  }
  if (next === 'listening' || next === 'thinking') retire();
  if (next === 'listening') {
    typing.close();
    stopPlayback();
    if (!demo) {
      micSession = recording;
      status.transcript('Opening microphone…');
      audio.startMic({
        onChunk: (pcm) => bridge.send('mic-chunk', { pcm, recording }),
        onReady: () => { if (state === 'listening' && micSession === recording) status.transcript('Speak now'); },
        onLevel: (v) => { status.level(v); pen.setLevel(v); },
      }).catch(() => {
        if (state !== 'listening' || micSession !== recording) return;
        bridge.send('mic-error', { recording });
        setState('idle');
      });
    }
  }
  if (next === 'thinking') {
    // The new answer starts empty before the old one is sent away, so nothing of it is ever reused.
    assets = new Map();
    forgetLayers();
    early = { beats: new Map(), audioEnded: false };
    clearAll();
  }
  if (next === 'listening' || next === 'thinking' || next === 'speaking') pills.show([]);
}

function interrupt() {
  // Nothing is under way: Esc leaves the answer, its Clear and follow-ups as they are.
  if (state === 'idle') return;
  stopPlayback();
  bridge.send('interrupt', {});
  setState('idle');
  if (!stage.empty) pills.show([]);
}

// Speech that started before the script arrived keeps playing; only the previous answer is stopped.
function startScript(script) {
  clearTimeout(audioWait);
  if (player) player.stop();
  lesson = { subject: script.topic || '', says: (script.beats || []).map((b) => b.say) };
  player = createPlayer({
    script,
    stage,
    pen,
    assets,
    // The status pill fades out first; then Clear and the follow-ups come in.
    onEnd: (followups) => {
      if (!player || !player.usingAudio) setState('idle');
      // After the captions have faded (they linger 0.7 s), so the two never overlap.
      pillsLater = setTimeout(() => { captions.reset(); pills.show(followups); }, 1000);
    },
    onSpeechDone: () => bridge.send('speech-done', {}),
    captions,
    links,
  });
  for (const [index, at] of early.beats) player.beat(index, at);
  if (early.audioEnded) player.audioEnded();
  early = { beats: new Map(), audioEnded: false };
  if (audio.queued > 0 && audio.running) player.useAudio(audio);
  else audioWait = setTimeout(() => player && player.startSelf(), demo ? 0 : AUDIO_WAIT_MS);
}

// Answer-scoped events may name their answer (the script's id): anything from an answer that is not
// the current one is dropped, so a late layer from the last answer never lands on this one's `a1`.
// Every handler is guarded: a malformed event is logged and dropped, never allowed to stop an answer.
let answerId = null;
const retired = new Set();
const SCOPED = new Set(['beats', 'script-end', 'asset', 'asset-layer', 'audio', 'beat', 'words', 'audio-end']);
const on = (name, fn) => bridge.on(name, (raw) => {
  const payload = raw && typeof raw === 'object' ? raw : {};
  const id = payload.answer;
  if (SCOPED.has(name) && id != null && (retired.has(id) || (answerId != null && id !== answerId))) return;
  try { fn(payload); } catch (err) { console.warn(`overlay: dropped a bad '${name}' event:`, err); }
});
function retire() {
  if (answerId != null) retired.add(answerId);
  answerId = null;
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

on('state', ({ state: next, recording }) => { if (typeof next === 'string') setState(next, recording); });
on('cursor', ({ x, y }) => { if (isNum(x) && isNum(y)) pen.setCursor(x, y); });
on('backdrop', ({ dark }) => {
  pen.setBackdrop(!!dark);
  if (demo) document.documentElement.classList.toggle('backdrop-dark', !!dark);
});
on('notebook', () => pen.press());
on('transcript', ({ text }) => status.transcript(typeof text === 'string' ? text : ''));
on('progress', ({ text }) => status.progress(typeof text === 'string' ? text : ''));
on('progress-audio', ({ pcm, sampleRate }) => { if (state === 'thinking' && !player && pcm && isNum(sampleRate)) voiceOver.enqueue(pcm, sampleRate); });
on('progress-cut', ({ fadeMs }) => voiceOver.fade(isNum(fadeMs) ? fadeMs : 150));
// `partial` may come beside the script or inside it. The same script twice is played once.
on('script', ({ script, partial, answer }) => {
  if (!script || typeof script !== 'object') return;
  const id = answer ?? script.id ?? null;
  if (player && id != null && id === answerId) return;
  answerId = id;
  retired.delete(id);
  // Pictures that came before their script are kept only if they belong to this one.
  let stale = false;
  for (const [key, a] of assets) if (a.answer != null && a.answer !== id) { assets.delete(key); stale = true; }
  if (stale) forgetLayers();
  startScript({ ...script, beats: Array.isArray(script.beats) ? script.beats : [], partial: partial ?? script.partial ?? false });
});
on('beats', ({ from, beats }) => {
  if (!Array.isArray(beats) || !isNum(from)) return;
  lesson.says.push(...beats.map((b) => b?.say || ''));
  if (player) player.addBeats(from, beats);
});
on('script-end', ({ followups }) => { if (player) player.scriptEnded(Array.isArray(followups) ? followups.filter((f) => typeof f === 'string') : undefined); });
// A drawing arrives twice under one id: first the shaded picture, then its labels. Keep both halves.
on('asset', (asset) => {
  if (!asset.id) return;
  const before = assets.get(asset.id);
  const merged = before && before.status === 'ready' ? { ...before, ...asset, png: before.png || asset.png } : asset;
  assets.set(asset.id, merged);
  if (player) player.assetArrived(asset);
  for (const [layer, data] of Object.entries(asset.layers || {})) offerLayer(asset.id, layer, data);
});
// Extra views of a drawing (interior, exploded) come after it; they wait for its picture.
on('asset-layer', ({ id, layer, status: done, answer, ...data }) => {
  if (!id || !layer || done === 'failed') return;
  const entry = assets.get(id);
  if (entry) entry.layers = { ...entry.layers, [layer]: data };
  offerLayer(id, layer, data);
});
on('audio', ({ pcm, sampleRate }) => {
  if (!pcm || !isNum(sampleRate)) return;
  // The answer's voice never plays over a progress line.
  if (voiceOver.playing) voiceOver.fade(40);
  audio.enqueue(pcm, sampleRate);
  if (player && !player.usingAudio && audio.running) {
    clearTimeout(audioWait);
    player.useAudio(audio);
  }
});
on('beat', ({ index, at }) => {
  if (!isNum(index) || !isNum(at)) return;
  if (player) player.beat(index, at);
  else early.beats.set(index, at);
});
on('words', ({ index, words }) => { if (isNum(index) && Array.isArray(words)) captions.words(index, words.filter((w) => w && isNum(w.k) && isNum(w.at))); });
on('audio-end', () => {
  if (player) player.audioEnded();
  else early.audioEnded = true;
});
on('open-typing', ({ sourceName }) => typing.open(sourceName));
// `soft`: a new question has started; the old answer fades out and the typing box stays.
on('clear', ({ soft }) => {
  if (!soft) typing.close();
  retire();
  clearAll(!soft);
});

// Without a microphone in demo mode, a soft synthetic voice level keeps the status bars alive.
if (demo) {
  const breathe = (now) => {
    if (state === 'listening') pen.setLevel(0.35 + 0.25 * Math.sin(now / 180) * Math.sin(now / 470));
    if (state === 'listening') status.level(0.35 + 0.25 * Math.sin(now / 180) * Math.sin(now / 470) + 0.15 * Math.sin(now / 90));
    requestAnimationFrame(breathe);
  };
  requestAnimationFrame(breathe);
}

addEventListener('pointermove', (e) => pen.setCursor(e.clientX, e.clientY));
addEventListener('pointerup', () => setTimeout(recheckHover, 0));
addEventListener('blur', () => setTimeout(recheckHover, 0));
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !typing.isOpen) interrupt();
  else if (demo && e.key === '/' && !typing.isOpen) { e.preventDefault(); typing.open(); }
});
