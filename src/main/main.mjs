// The app: hotkeys, tray, overlay and notebook windows, and one question at a time from key press to idle.
import { app, dialog, globalShortcut } from 'electron';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import path from 'node:path';
import { wireBridge } from './bridge.mjs';
import { createBackdrop } from './backdrop.mjs';
import { createCapture } from './capture.mjs';
import { clickhouse, DEV, HOTKEYS, keys, MISSING, OFFLINE, OPTIONAL_MISSING, ROOT } from './config.mjs';
import { createFocusKeeper } from './focus.mjs';
import { log } from './log.mjs';
import { createOverlay, cursorFeed, emitter, hoverNudge, setInteractive, setTyping } from './overlay.mjs';
import { createHitTest } from './hit.mjs';
import { listen } from './partners/gradium.mjs';
import { createNotebook } from './notebook.mjs';
import { partInfo } from './part-info.mjs';
import { ask as askLive, replay as replayNote } from './pipeline/ask.mjs';
import { pruneCache, removeStaleTmp } from './pipeline/cache.mjs';
import { ask as askFixture } from './pipeline/fixture.mjs';
import { findVideo } from './pipeline/youtube.mjs';
import { ORIGIN, harden, registerScheme } from './security.mjs';
import { paperFrame, selectedSource, shownPdfSource, videoSource, youtubeSource } from './source.mjs';
import { createStore } from './store/index.mjs';
import { DETECT_MS, FRAME_MS, INTERACTIVE_OFF_MS, LISTEN_MAX_MS, MIC_DRAIN_MS, PAGE_MS, QUIT_FLUSH_MS, TITLE_MS, within } from './timing.mjs';
import { createTrace } from './trace.mjs';
import { createTray } from './tray.mjs';

registerScheme();

const ask = OFFLINE ? askFixture : askLive;

let overlay = null;
let capture = null;
let keeper = null;
// Held for the life of the app so the tray icon is never garbage-collected.
let tray = null;
let store = null;
let notebook = null;
let cursor = null;
let backdrop = null;
let emit = () => {};
let state = 'idle';
let current = null;
// The last answer, which may still be making its picture's layers after it has ended.
let lastRun = null;
let hearing = null;
let heard = null;
let pendingFrame = null;
let attachment = null;
let typing = false;
let wantInteractive = false;
// The last answer's subject and main picture, so a follow-up can say "it".
let previous = null;
// An answer's cards are still on the overlay (until Clear or the next reset).
let answerShown = false;
let interactiveOff = null;
// Clickable while the polled cursor is over a reported rectangle, or while the page itself asks for it.
let hit = null;
let pageWants = false;
let partCardOpen = false;

function applyInteractive(on) {
  if (on === wantInteractive) return;
  if (DEV) log('interactive', on);
  wantInteractive = on;
  if (!typing) setInteractive(overlay, on);
  holdEscape();
}

// Esc is taken from other apps only while it has a job here: ending a recording, or while the pointer is on
// the overlay (a picture open large, a card). The overlay never has keyboard focus, so it would not see the
// key; it gets it as a key event instead. The typing box has focus and sees Esc itself.
// A note open on a picture part takes Esc first, so closing it never stops the answer.
// While an answer runs, Esc stops it and leaves its cards (the overlay's own interrupt then offers Clear).
function onEscape() {
  if (state !== 'idle' && !partCardOpen) stop('idle', { keepLate: true });
  if (overlay.isDestroyed()) return;
  overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  overlay.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
}

function holdEscape() {
  const on = !typing && (state !== 'idle' || wantInteractive);
  if (!on) return globalShortcut.unregister('Escape');
  if (!globalShortcut.isRegistered('Escape') && !globalShortcut.register('Escape', onEscape)) log('Escape unavailable');
}

// A state is sent once: main and the answer may both announce "thinking".
function setState(next) {
  if (next === state && next !== 'listening') return holdEscape();
  log('state', state, '->', next);
  state = next;
  emit('state', { state, recording: hearing?.id });
  if (state === 'idle' || state === 'listening') cursor.start();
  else cursor.stop();
  holdEscape();
}

// Every wait before a question is asked is capped (timing.mjs), so nothing on the way to the first sound can hang.
function grab() {
  return within(capture.grabFrame({ withOverlay: answerShown }).catch((err) => {
    log('capture failed:', err.message);
    return null;
  }), FRAME_MS, null);
}

// Making the overlay unfocusable activates some other window, so focus is handed back afterwards. The overlay
// goes back to click-through: the box is gone, and a pointer over a card turns it on again. Never rejects.
async function closeTyping() {
  if (!typing) return;
  typing = false;
  try {
    setTyping(overlay, false);
    wantInteractive = false;
    setInteractive(overlay, false);
    if (!(await keeper.restore())) log('could not return focus to the previous app');
  } catch (err) {
    log('closing the typing box failed:', err.message);
  }
}

// `keepLate`: the last answer's late work (its picture layers) goes on; the next question and Clear stop it.
function cancel({ keepLate = false } = {}) {
  current?.abort();
  current = null;
  if (!keepLate) {
    lastRun?.abort();
    lastRun = null;
  }
  hearing = null;
  heard = null;
}

function stop(next, options) {
  attachment = null;
  cancel(options);
  pendingFrame = null;
  closeTyping();
  setState(next);
}

// A fresh run: anything still going is stopped; `speechDone` resolves on the overlay's `speech-done`.
function begin() {
  cancel();
  const ctrl = new AbortController();
  current = ctrl;
  let done;
  const speechDone = new Promise((resolve) => (done = resolve));
  heard = done;
  return { ctrl, speechDone };
}

async function run(text, trace = createTrace(randomUUID())) {
  let source = attachment || youtubeSource(text);
  attachment = null;
  const { ctrl, speechDone } = begin();
  lastRun = ctrl;
  // The voice service's name is resolved now, so its first connection does not wait on a cold lookup.
  if (!OFFLINE) lookup('api.gradium.ai', () => {});
  // Earlier notes are looked up while the screen is read and the research runs.
  const memory = OFFLINE ? [] : store.recall(text, { trace }).catch((err) => (log('recall failed:', err.message), []));
  const out = (name, payload) => {
    if (ctrl.signal.aborted) return;
    if (name === 'state') setState(payload.state);
    else emit(name, payload);
  };
  const questionFrame = pendingFrame;
  pendingFrame = null;
  // The window in front, asked of the system; the capture list's order is only a guess at it.
  const windowTitle = source ? null : within(keeper.title().then((t) => (t && !/^unpixel$/i.test(t) ? t : capture.foregroundTitle())), TITLE_MS, '');
  const grabbed = source ? null : questionFrame ?? grab();
  fadeOldAnswer(grabbed, ctrl);
  // "Thinking" clears the old answer on the overlay, so it waits for the screenshot that may show that answer.
  Promise.resolve(grabbed).then(() => out('state', { state: 'thinking' }));
  // A local PDF open in a PDF viewer, or the YouTube video in front, goes with the question; looking for them
  // never holds the question up for more than DETECT_MS.
  const detect = (find, what) => within(windowTitle.then(find).catch((err) => (log(`${what} not attached:`, err.message), null)), DETECT_MS, null);
  let [frame, title, shown, found] = source
    // A file chosen from the tray has no screenshot: its relevant page is rendered, if that is quick.
    ? [await within(paperFrame(source, text, ctrl.signal, trace), PAGE_MS, null), source.title]
    : await Promise.all([grabbed, windowTitle, OFFLINE ? null : detect((t) => shownPdfSource(t), 'open PDF'), OFFLINE ? null : detect((t) => findVideo({ windowTitle: t, signal: ctrl.signal, trace }), 'video')]);
  if (shown && !ctrl.signal.aborted) {
    // The screenshot already shows the page the learner is on; the whole file goes to Gemini with it.
    log(`attached open PDF by ${shown.match}: "${shown.file}"`);
    source = shown;
  } else if (found && !ctrl.signal.aborted) {
    // The screenshot stays: it shows where in the video the learner is.
    log(`attached the YouTube video in front: "${found.title}" ${found.url}`);
    source = videoSource(found);
    title = found.title;
  }
  if (ctrl.signal.aborted) return;
  log(`question "${text}";`, frame ? `frame ${frame.width}x${frame.height}, ${Math.round(frame.jpeg.length / 1024)} KB` : 'no frame', `title "${title}"`);
  try {
    const { record, traceRows } = await ask({ text, frame: frame?.jpeg ?? null, title, sourcePart: source?.part, memory, previous, signal: ctrl.signal, trace, speechDone }, out);
    for (const r of traceRows) log('trace', r.step, r.partner, r.model, `${r.ms} ms`, r.status, r.detail);
    if (record) {
      const main = record.script.assets?.find((a) => a.kind === 'drawing' && !a.photo);
      previous = { subject: record.subject || record.script.topic, request: main?.request ?? '', figure: !!main?.figure, at: Date.now() };
      // Saved when the answer ends; saved again when its picture's layers come in (the trace is kept from now).
      // Steps that finished after the first save (layers, the video description, the recall) are appended once
      // the late work is over; rows already saved are never written twice.
      const saved = (what) => () => {
        log(`note ${what}`, record.id);
        notebook.changed();
      };
      const first = store.save(record, traceRows).then(saved('saved'), (err) => log('note not saved:', err.message));
      const layers = Promise.resolve(record.layersDone).then(() => {
        if (record.assets?.some((a) => a.layers)) return store.save(record, []).then(saved('updated with layers'));
      }).catch((err) => log('layers not saved:', err.message));
      Promise.allSettled([first, layers, record.lateDone, memory])
        .then(() => store.appendEvents(record.id, traceRows))
        .then((n) => n && log(`note ${record.id}: ${n} late steps kept`), (err) => log('late steps not kept:', err.message));
    }
  } catch (err) {
    if (!ctrl.signal.aborted) {
      log('ask failed:', err.message);
      out('state', { state: 'idle' });
    }
  } finally {
    if (current === ctrl) {
      current = null;
      heard = null;
    }
  }
}

// A saved note is shown and spoken again; no model, search or picture request is made.
async function replay(id) {
  const note = await store.get(id).catch(() => null);
  if (!note?.script?.beats?.length) return log('replay: note not found', id);
  stop('idle');
  emit('clear', {});
  const { ctrl, speechDone } = begin();
  const out = (name, payload) => {
    if (ctrl.signal.aborted) return;
    if (name === 'state') setState(payload.state);
    else emit(name, payload);
  };
  try {
    await replayNote({ script: note.script, pictures: note.pictures, signal: ctrl.signal, speechDone }, out);
  } catch (err) {
    if (!ctrl.signal.aborted) {
      log('replay failed:', err.message);
      out('state', { state: 'idle' });
    }
  } finally {
    if (current === ctrl) {
      current = null;
      heard = null;
    }
  }
}

// A new question replaces the answer on screen, once the screenshot (which may show that answer) is taken.
function fadeOldAnswer(frame, ctrl) {
  if (!answerShown) return;
  Promise.resolve(frame).finally(() => {
    if (ctrl.signal.aborted || !answerShown) return;
    emit('clear', { soft: true });
  });
}

// The frame is grabbed now: what the learner was looking at when they pressed the key.
function startListening() {
  cancel();
  const ctrl = new AbortController();
  current = ctrl;
  pendingFrame = grab();
  fadeOldAnswer(pendingFrame, ctrl);
  if (OFFLINE) { setState('listening'); return; }
  try {
    const session = listen({
      signal: ctrl.signal,
      onWord: () => emit('transcript', { text: session.text, final: false }),
      onPause: () => finishListening(),
    });
    const timer = setTimeout(finishListening, LISTEN_MAX_MS);
    ctrl.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    hearing = { id: randomUUID(), ctrl, session, timer, trace: createTrace(randomUUID()), chunks: 0 };
    setState('listening');
  } catch (err) {
    log('listening unavailable:', err.message);
    stop('idle');
  }
}

async function finishListening() {
  if (state !== 'listening') return;
  const h = hearing;
  if (!h) return run('');
  clearTimeout(h.timer);
  const drained = new Promise(resolve => { h.drained = resolve; });
  setState('thinking');
  const t = Date.now();
  let text = '';
  try {
    await within(drained, MIC_DRAIN_MS);
    if (h.ctrl.signal.aborted) return;
    hearing = null;
    text = await h.session.flush();
    h.trace('listen', 'gradium', 'default', Date.now() - t, 'ok', `${h.session.seconds.toFixed(1)} s audio, ${text ? text.split(' ').length : 0} words`);
  } catch (err) {
    if (h.ctrl.signal.aborted) return;
    log('listening failed:', err.message);
    h.trace('listen', 'gradium', 'default', Date.now() - t, 'error', err.message);
  }
  if (h.ctrl.signal.aborted) return;
  log(`transcript in ${Date.now() - t} ms: "${text}"`);
  emit('transcript', { text, final: true });
  if (text) run(text, h.trace);
  else stop('idle');
}

function onVoiceKey() {
  attachment = null;
  log('hotkey: voice in state', state);
  closeTyping();
  if (state === 'listening') return finishListening();
  startListening();
}

async function onTypingKey(fileSource = null) {
  log('hotkey: typing in state', state);
  if (typing) return;
  if (state !== 'idle') stop('idle');
  typing = true;
  attachment = fileSource;
  pendingFrame = fileSource ? null : grab();
  await keeper.save();
  if (!typing) return;
  setTyping(overlay, true);
  emit('open-typing', { sourceName: fileSource?.title });
}

async function chooseSource() {
  if (OFFLINE) return dialog.showMessageBox({ message: 'File questions need live model access. Check the app settings and restart.' });
  const result = await dialog.showOpenDialog({ title: 'Choose a PDF or video to send to Gemini with your next question', properties: ['openFile'],
    filters: [{ name: 'PDF or video (up to 12 MiB)', extensions: ['pdf','mp4','webm'] }] });
  if (result.canceled) return;
  try {
    const source = await selectedSource(result.filePaths[0]);
    stop('idle');
    await onTypingKey(source);
  } catch (err) { dialog.showErrorBox('Could not open source', err.message); }
}

function onResetKey() {
  log('hotkey: reset in state', state);
  stop('idle');
  emit('clear', {});
}

// For when the overlay is stuck: everything stops and the overlay page is loaded again from scratch.
function onHardResetKey() {
  log('hotkey: hard reset in state', state);
  stop('idle');
  answerShown = false;
  typing = false;
  setTyping(overlay, false);
  wantInteractive = false;
  setInteractive(overlay, false);
  holdEscape();
  if (!overlay.isDestroyed()) overlay.webContents.reloadIgnoringCache();
}

// Hotkey and tray handlers: a failure is logged, never left as an uncaught error or rejection.
const guarded = (name, fn) => (...args) => {
  try {
    const result = fn(...args);
    result?.catch?.((err) => log(`${name} failed:`, err.message));
    return result;
  } catch (err) {
    log(`${name} failed:`, err.message);
  }
};

function registerHotkeys() {
  const keymap = [[HOTKEYS.voice, onVoiceKey], [HOTKEYS.voiceAlt, onVoiceKey], [HOTKEYS.typing, onTypingKey], [HOTKEYS.reset, onResetKey], [HOTKEYS.hardReset, onHardResetKey], [HOTKEYS.notebook, () => notebook.open()]];
  const registered = new Set();
  for (const [accelerator, fn] of keymap) {
    if (globalShortcut.register(accelerator, guarded(`hotkey ${accelerator}`, fn))) registered.add(accelerator);
    else log('hotkey unavailable:', accelerator);
  }
  return registered;
}

function start() {
  harden((wc) => {
    if (wc === overlay?.webContents) return 'overlay';
    if (wc === capture?.webContents) return 'capture';
    if (wc === notebook?.webContents) return 'notebook';
    return null;
  });
  overlay = createOverlay();
  capture = createCapture(overlay);
  keeper = createFocusKeeper();
  const send = emitter(overlay);
  const nudge = hoverNudge(overlay);
  const APPEARS = new Set(['script', 'beats', 'beat', 'asset', 'script-end', 'audio-end']);
  emit = (name, payload) => {
    if (name === 'script') answerShown = true;
    else if (name === 'clear') answerShown = false;
    send(name, payload);
    if (APPEARS.has(name)) nudge();
  };
  cursor = cursorFeed(overlay, emit);
  hit = createHitTest(overlay, (over) => applyInteractive(over || pageWants));
  hit.start();
  // The face's skin follows the screen behind it; nothing is sampled while an answer is spoken.
  backdrop = createBackdrop({
    sample: () => capture.sampleBackdrop(),
    emit,
    active: () => !overlay.isDestroyed() && overlay.isVisible() && ['idle', 'listening', 'thinking'].includes(state),
  });
  backdrop.start();
  store = createStore({ dir: path.join(app.getPath('userData'), 'notes'), clickhouse, geminiKey: keys.gemini });
  store.warm();
  // Caches are kept to a size, oldest first; half-written files of an interrupted run are removed.
  pruneCache(path.join(ROOT, 'cache')).then((n) => n && log(`cache: ${n} old files removed`), (err) => log('cache pruning failed:', err.message));
  removeStaleTmp(path.join(app.getPath('userData'), 'notes')).catch((err) => log('note temp cleanup failed:', err.message));
  notebook = createNotebook({
    store,
    onReplay: (id) => replay(id),
    onOpen: () => emit('notebook', {}),
  });

  wireBridge(
    (event) => event.sender === overlay.webContents && event.senderFrame?.url.startsWith(`${ORIGIN}/`),
    {
      'ask-text': ({ text }) => {
        closeTyping();
        run(text);
      },
      'mic-chunk': ({ pcm, recording }) => {
        if (!hearing || hearing.id !== recording) return;
        if (DEV && !hearing.chunks++) log('mic: first chunk', pcm.length, 'bytes');
        hearing.session.push(pcm);
      },
      'mic-stop': ({ recording }) => {
        if (hearing && hearing.id === recording) {
          if (hearing.drained) hearing.drained();
          else finishListening();
        }
      },
      'mic-error': ({ recording }) => {
        if (hearing?.id !== recording || state !== 'listening') return;
        stop('idle');
        dialog.showMessageBox({ type: 'warning', message: 'Unpixel could not open the microphone.',
          detail: 'Check Windows Settings → Privacy & security → Microphone and the selected input device. You can also choose Type a question from the Unpixel tray.' }).catch(() => {});
      },
      interrupt: () => stop('idle', { keepLate: true }),
      clear: () => { answerShown = false; stop('idle'); },
      // Switching click-through makes Chromium send the page a pointer-out at once, which the overlay answers with
      // "off", then the next move brings "on" again: a flicker many times a second. Turning off therefore waits a
      // moment and is cancelled by an "on" meanwhile.
      interactive: ({ on }) => {
        clearTimeout(interactiveOff);
        if (on) { pageWants = true; return applyInteractive(true); }
        interactiveOff = setTimeout(() => { pageWants = false; applyInteractive(!!hit?.over); }, INTERACTIVE_OFF_MS);
      },
      'hit-regions': ({ rects }) => hit?.setRects(rects),
      'interaction-lock': ({ on }) => hit?.lock(on),
      'speech-done': () => {
        if (DEV) log('overlay: speech done, in state', state);
        if (state === 'speaking') heard?.();
      },
      'part-card': ({ open }) => { partCardOpen = open; },
      // The notebook button on the overlay: the same as the hotkey and the tray item, only while nothing is running.
      'open-notebook': () => {
        if (state === 'idle') notebook.open();
      },
      // A note on one clicked part; it never touches the answer that is playing.
      'part-info': ({ id, subject, part, context }) => {
        const reply = (text) => emit('part-info', { id, text });
        if (!keys.gemini) return reply('');
        partInfo({ subject, part, context }).then(reply, (err) => {
          log('part info failed:', err.message);
          reply('');
        });
      },
    },
  );

  // Also runs after a crashed renderer is reloaded: nothing from before survives.
  overlay.webContents.on('did-finish-load', () => {
    hit?.reset();
    backdrop.reset();
    wantInteractive = false;
    partCardOpen = false;
    stop('idle');
    setInteractive(overlay, false);
  });
  // `--type` (Start-Unpixel.cmd) opens the typing box as soon as the overlay is up.
  if (process.argv.includes('--type')) overlay.webContents.once('did-finish-load', () => onTypingKey());
  tray = createTray({ registered: registerHotkeys(), onVoice: guarded('tray voice', onVoiceKey), onType: guarded('tray typing', onTypingKey),
    onClear: guarded('tray clear', onResetKey), onHardReset: guarded('tray reset', onHardResetKey), onSource: guarded('tray source', chooseSource),
    onNotebook: guarded('tray notebook', () => notebook.open()), onQuit: () => app.quit() });
  capture.warm().catch((err) => log('capture unavailable:', err.message));
  if (MISSING.length) log(`missing settings in .env: ${MISSING.join(', ')}; answering from bundled fixtures`);
  if (OPTIONAL_MISSING.length) log(`optional settings not set: ${OPTIONAL_MISSING.join(', ')}; answers use no web research`);
  log('ready', OFFLINE ? '(offline: fixtures)' : '');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Gives Windows the app's own taskbar identity and icon.
  app.setAppUserModelId('com.unpixel.app');
  app.on('second-instance', (_event, args) => {
    if (overlay && args.includes('--type')) onTypingKey();
  });
  // Notes still being written to the database get a moment to finish.
  let flushed = false;
  app.on('will-quit', (event) => {
    globalShortcut.unregisterAll();
    keeper?.dispose();
    cursor?.stop();
    backdrop?.stop();
    clearTimeout(interactiveOff);
    cancel();
    if (flushed || !store) return;
    flushed = true;
    event.preventDefault();
    within(store.flush(), QUIT_FLUSH_MS).finally(() => app.quit());
  });
  app.whenReady().then(start).catch((err) => log('start failed:', err.stack ?? err.message));
}
