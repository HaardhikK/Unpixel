import { createPicture } from './elements/picture.js';
import { edgeOf, matchFor } from './elements/links.js';

// An arrow to a picture beside the cards waits until that picture has settled in its place.
const LINK_AFTER_MS = 900;

const SELF_CPS = 17;
const SELF_PAUSE = 0.35;
const SELF_START = 0.4;
// A visual leads its sentence by a frame or two, so it never trails the voice.
const LEAD_S = 0.06;
const NUDGE_MS = 250;

// Seconds a beat lasts when there is no audio clock.
const beatLength = (beat) => Math.max(1.8, (beat.say || '').length / SELF_CPS) + SELF_PAUSE;

// Plays an answer script: each beat's visual starts when its sentence starts, timed either by `beat`
// events on the audio clock or by its own clock (about 14 characters a second of `say`). A partial
// script grows through addBeats() and is closed by scriptEnded(); nothing ends before that.
export function createPlayer({ script, stage, pen, assets, onEnd, onSpeechDone, captions = null, links = null }) {
  const beats = [];
  // Start times on the speech clock (from `beat` events) and on the player's own clock.
  const spoken = new Map();
  const selfStarts = new Map();
  const played = new Set();
  const pictures = new Map();
  const photos = new Map();
  const lastMention = new Map();
  let complete = !script.partial;
  let scriptClosed = false;
  let followups = script.followups || [];

  let clock = null;
  let selfAt = SELF_START;
  let audio = null;
  let audioDone = false;
  let raf = 0;
  let stopped = false;
  let ended = false;
  let silent = false;
  let activeCard = null;

  const assetInfo = (id) => (script.assets || []).find((a) => a.id === id) || {};
  const assetKind = (id) => assetInfo(id).kind || 'drawing';
  const firstCardId = () => ((script.cards || [])[0] || {}).id || 'c1';

  // Beats may come out of order or with gaps; one already here is never replaced. On the player's own
  // clock, the beats still to play are kept in order of their place in the script.
  function addBeats(from, list) {
    if (!Number.isInteger(from) || from < 0 || !Array.isArray(list)) return;
    let late = false;
    list.forEach((b, k) => {
      const i = from + k;
      if (!b || typeof b !== 'object' || beats[i]) return;
      beats[i] = b;
      if (b.show?.asset) lastMention.set(b.show.asset, Math.max(i, lastMention.get(b.show.asset) ?? -1));
      if (clock && !audio) {
        late ||= [...selfStarts.keys()].some((j) => j > i && !played.has(j));
        selfAt = Math.max(selfAt, clock() + 0.1);
        selfStarts.set(i, selfAt);
        selfAt += beatLength(b);
      }
    });
    if (late) {
      const waiting = beats.map((_, i) => i).filter((i) => !played.has(i)).sort((a, b) => a - b);
      const starts = waiting.map((i) => selfStarts.get(i)).filter(Number.isFinite);
      let at = Math.max(clock() + 0.1, starts.length ? Math.min(...starts) : 0);
      for (const i of waiting) { selfStarts.set(i, at); at += beatLength(beats[i]); }
      selfAt = at;
    }
  }
  addBeats(0, script.beats || []);
  stage.plan({
    cards: (script.cards || []).length,
    photos: Math.max(
      (script.assets || []).filter((a) => a.photo).length,
      new Set(beats.filter((b) => b.show && b.show.type === 'photo').map((b) => b.show.asset)).size,
    ),
  });

  // A draw-only answer: marked as one, or one card that only ever holds one picture (and its parts).
  function drawOnly() {
    if (script.kind === 'picture') return true;
    const shows = beats.filter(Boolean).map((b) => b.show).filter((s) => s && typeof s === 'object');
    return (script.cards || []).length <= 1 && !shows.some((s) => ['title', 'point', 'tag', 'photo'].includes(s.type))
      && new Set(shows.filter((s) => s.type === 'picture').map((s) => s.asset)).size === 1;
  }

  function cardFor(id) {
    const existing = stage.card(id);
    if (existing) return existing;
    const list = script.cards || [];
    const index = list.findIndex((c) => c.id === id);
    return stage.addCard({ id, label: index >= 0 ? list[index].label : script.topic || '', bare: drawOnly() }) || stage.card(firstCardId());
  }

  function placePicture(assetId, cardId) {
    const card = cardFor(cardId || firstCardId());
    const own = cardId || firstCardId();
    const lines = beats.filter((b) => b.show && (b.show.card || firstCardId()) === own && ['point', 'tag'].includes(b.show.type)).length;
    const picture = createPicture({
      id: assetId,
      beside: lines >= 2,
      kind: assetKind(assetId),
      diagramFigure: !!assetInfo(assetId).figure,
      expect: beats.filter((b) => b.show && b.show.type === 'reveal' && b.show.asset === assetId).map((b) => b.show.match || ''),
      pen,
      ...stage.pictureRoom(card),
    });
    card.addPicture(picture);
    const entry = { picture, card, due: [null], final: false, ready: false, failed: false };
    pictures.set(assetId, entry);
    const asset = assets.get(assetId);
    // Still on its way: it takes no room and shows nothing until it arrives.
    if (asset) settleAsset(assetId, asset);
    else picture.root.classList.add('pending');
    return entry;
  }

  // A card whose only content would be a picture still on its way opens when that picture arrives;
  // until then its picture beats wait here (and are dropped if it fails).
  const waitingFor = new Map();
  const cardOfAsset = (id) => beats.find((b) => b?.show?.type === 'picture' && b.show.asset === id)?.show.card || firstCardId();
  const hasText = (cardId) => beats.some((b) => b?.show && (b.show.card || firstCardId()) === cardId && ['title', 'point', 'tag'].includes(b.show.type));
  function holdBack(s) {
    if (pictures.has(s.asset) || assets.get(s.asset)) return false;
    const own = s.card || cardOfAsset(s.asset);
    if (stage.card(own) || hasText(own)) return false;
    if (!waitingFor.has(s.asset)) waitingFor.set(s.asset, []);
    waitingFor.get(s.asset).push(s);
    return true;
  }
  function release(id, asset) {
    const list = waitingFor.get(id);
    if (!list) return;
    waitingFor.delete(id);
    if (asset.status === 'ready' && asset.svg) list.forEach(show);
  }

  // A card never stands with only its title while the voice goes on: after about 4 s the sentence
  // being spoken gives it a short point.
  const BARE_S = 4;
  const titled = new Map();
  function keyPhrase(say) {
    const w = String(say || '').replace(/[.!?;:,]+$/, '').split(/\s+/).filter(Boolean).slice(0, 7);
    if (w.length < 2) return '';
    const text = w.join(' ').replace(/[,;:]$/, '');
    return text[0].toUpperCase() + text.slice(1);
  }
  function checkBare(now, due) {
    for (const [id, { at, index }] of titled) {
      const card = stage.card(id);
      if (!card || card.hasContent()) { titled.delete(id); continue; }
      if (now - at < BARE_S || due <= index) continue;
      titled.delete(id);
      const phrase = keyPhrase(beats[due]?.say);
      if (phrase) card.addPoint(phrase);
    }
  }

  // A picture that never comes still leaves its named parts on the card, as plain lines.
  const sayInstead = (entry, match) => { if (match) entry.card.addPoint(match[0].toUpperCase() + match.slice(1)); };

  async function settleAsset(id, asset) {
    release(id, asset);
    const entry = pictures.get(id);
    if (entry && entry.ready && asset.labelsReady && asset.svg) entry.picture.addLabels(asset.svg, asset.dropLabels || []);
    if (entry && !entry.ready) {
      entry.ready = true;
      // A failed picture that never showed just goes; it never opens as an empty area first.
      if (asset.status === 'ready' && asset.svg) entry.picture.root.classList.remove('pending');
      const reveal = asset.status === 'ready' && asset.svg
        ? await entry.picture.setSvg(asset.svg, asset.dropLabels || [], asset.png || null, asset.pngViewBox || '')
        : entry.picture.fail();
      if (reveal && !stopped) {
        entry.due.splice(0).forEach((match) => { if (!match || typeof match === 'string' || reveal.motion) reveal.reveal(match); });
        if (entry.final) reveal.revealAll();
        tryLinks();
      } else if (!reveal && !stopped) {
        entry.failed = true;
        entry.due.splice(0).forEach((match) => { if (typeof match === 'string') sayInstead(entry, match); });
      }
    }
    // A picture beside the cards joins the stage only once its image has arrived and decoded: never an
    // empty tile or a caption without its picture. One that fails or never comes never appears.
    const photo = photos.get(id);
    if (photo && !photo.ready && asset.status) {
      photo.ready = true;
      const src = asset.status === 'ready' && (asset.png || (asset.svg && 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(asset.svg)));
      if (!src) return;
      const probe = new Image();
      probe.src = src;
      try { await probe.decode(); } catch { return; }
      if (stopped) return;
      const view = stage.addPhoto({ caption: photo.caption });
      if (!view) return;
      photo.view = view;
      view.appear();
      const shown = await view.setImage(src);
      if (!shown && !stopped) stage.dropPhoto(view);
      else if (shown) setTimeout(() => { photo.shown = true; tryLinks(); autoLink(id); }, LINK_AFTER_MS);
    }
  }

  function finishAsset(id) {
    const entry = pictures.get(id);
    if (!entry || entry.final) return;
    entry.final = true;
    const reveal = entry.picture.reveal;
    if (reveal && !entry.due.length) reveal.revealAll();
  }

  function show(s) {
    const card = () => cardFor(s.card || firstCardId());
    switch (s.type) {
      case 'title': return card().addTitle(s.text || '');
      case 'point': return card().addPoint(s.head || s.text || '');
      case 'tag': return card().addTag(s.text || '');
      case 'picture': {
        if (holdBack(s)) return;
        const held = pictures.get(s.asset);
        if (!held) placePicture(s.asset, s.card);
        else if (held.picture.reveal && !held.due.length) held.picture.reveal.reveal(null);
        else held.due.unshift(null);
        return;
      }
      case 'flow':
      case 'focus':
      case 'reveal': {
        if (holdBack(s)) return;
        const entry = pictures.get(s.asset) || placePicture(s.asset, s.card);
        const reveal = entry.picture.reveal;
        if (s.type !== 'reveal') {
          if (reveal?.motion) reveal.reveal(s);
          else if (!entry.ready || !reveal) entry.due.push(s);
          return;
        }
        if (entry.failed) sayInstead(entry, s.match);
        else if (reveal && !entry.due.length) reveal.reveal(s.match);
        else entry.due.push(s.match);
        return;
      }
      case 'photo': {
        if (photos.has(s.asset)) return;
        photos.set(s.asset, { view: null, ready: false, caption: s.caption || '' });
        const asset = assets.get(s.asset);
        if (asset) settleAsset(s.asset, asset);
        return;
      }
      case 'link':
        pendingLinks.push({ s, seed: currentBeat });
        tryLinks();
        return;
      default:
    }
  }

  // Arrows between what is on the stage: `link` beats ({ from: { card?, asset?, match? }, to: { asset } }),
  // drawn once both ends are there; and a picture beside the cards whose caption names an item on a
  // card, once that picture has arrived. Ends that never come are ignored.
  const pendingLinks = [];
  let currentBeat = 0;
  function partOf(assetId, match) {
    const svg = pictures.get(assetId)?.picture.root.querySelector('.pic-svg');
    if (!svg || !match) return null;
    const want = String(match).toLowerCase();
    const parts = [...svg.querySelectorAll('[data-name]')];
    return parts.find((n) => n.dataset.name.toLowerCase() === want) || parts.find((n) => n.dataset.name.toLowerCase().includes(want) || want.includes(n.dataset.name.toLowerCase())) || null;
  }
  const targetOf = (assetId) => {
    const photo = photos.get(assetId);
    if (photo) return photo.shown ? photo.view.root : null;
    return pictures.get(assetId)?.card.root || null;
  };
  function fromOf(from, toEl) {
    if (!from || typeof from !== 'object') return null;
    const entry = from.asset && pictures.get(from.asset);
    const part = entry && from.match ? partOf(from.asset, from.match) : null;
    if (part) return edgeOf(entry.card.root, part, toEl);
    // A part of a drawing still on its way: wait for it.
    if (entry && from.match && !entry.picture.root.querySelector('.pic-svg')) return null;
    if (from.asset) return targetOf(from.asset);
    return from.card ? stage.card(from.card)?.root || null : null;
  }
  function tryLinks() {
    if (!links || stopped) return;
    for (const item of [...pendingLinks]) {
      const toEl = targetOf(item.s.to?.asset);
      const fromEl = toEl && fromOf(item.s.from, toEl);
      if (!fromEl) continue;
      pendingLinks.splice(pendingLinks.indexOf(item), 1);
      links.link(fromEl, toEl, `beat-${item.seed}`);
    }
  }
  function autoLink(assetId) {
    const photo = photos.get(assetId);
    if (!links || stopped || !photo?.view || links.has(photo.view.root)) return;
    if (pendingLinks.some((l) => l.s.to?.asset === assetId)) return;
    const card = stage.card(firstCardId());
    const item = card && matchFor(photo.caption, [card.root]);
    if (item) links.link(edgeOf(card.root, item, photo.view.root), photo.view.root, `auto-${assetId}`);
  }

  // A beat not here yet (beats can arrive out of order) is played when it comes.
  function play(i) {
    const beat = beats[i];
    if (!beat) return;
    played.add(i);
    currentBeat = i;
    const s = beat.show && typeof beat.show === 'object' ? beat.show : null;
    if (s?.card) activeCard = s.card;
    if (s?.type === 'title') titled.set(s.card || firstCardId(), { at: clock(), index: i });
    if (complete) for (const [id, last] of lastMention) if (last < i) finishAsset(id);
    if (s) {
      try { show(s); } catch (err) { console.warn('overlay: a beat could not be shown:', err); }
    }
  }

  function end() {
    if (ended) return;
    ended = true;
    for (const id of lastMention.keys()) finishAsset(id);
    captions?.done();
    if (audio) onSpeechDone();
    onEnd(followups);
  }

  // The sentence being spoken, for the captions: it ends where the next one starts, else about when
  // its length says.
  function caption(i, times, now) {
    const b = beats[i];
    const start = times.get(i);
    const guess = audio ? Math.max(1.2, (b.say || '').length / SELF_CPS) : beatLength(b) - SELF_PAUSE;
    const card = stage.card(activeCard || firstCardId());
    captions.update(now, { index: i, say: b.say, start, end: times.get(i + 1) ?? start + guess, card: card && card.root });
  }

  // Leaves the speech clock for the player's own, from `now` on; beats not yet played follow one another.
  function selfFrom(now) {
    const t0 = performance.now();
    audio = null;
    silent = true;
    clock = () => now + (performance.now() - t0) / 1000;
    selfAt = now + 0.1;
    beats.forEach((b, i) => {
      if (played.has(i)) return;
      selfStarts.set(i, selfAt);
      selfAt += beatLength(b);
    });
  }

  // Whatever goes wrong inside one frame, the next frame still comes. Beats follow the clock, not the
  // frame count; when frames stop coming (a hidden or throttled window) a slow timer keeps the answer
  // going, in order, to its end.
  let lastFrame = 0, watchdog = 0;
  function tick() {
    if (stopped) return;
    lastFrame = performance.now();
    try { step(); } catch (err) { console.warn('overlay: player frame failed:', err); }
    if (!ended && !stopped) raf = requestAnimationFrame(tick);
  }
  function begin() {
    raf = requestAnimationFrame(tick);
    if (!watchdog) watchdog = setInterval(nudge, NUDGE_MS);
  }
  function nudge() {
    if (stopped || ended) { clearInterval(watchdog); return; }
    if (performance.now() - lastFrame < NUDGE_MS) return;
    try { step(); } catch (err) { console.warn('overlay: player frame failed:', err); }
  }

  function step() {
    const now = clock();
    // Everything up to the latest sentence that has started, in order; a missing beat time never stalls.
    // A sentence is due only once its audio is queued: after a pause in the speech its start time is
    // known before its sound arrives, and the clock stands at that very time.
    const times = audio ? spoken : selfStarts;
    let due = -1;
    const ahead = now + (audio ? LEAD_S : 0);
    const heardBy = audio ? audio.queued : Infinity;
    for (const [i, at] of times) if (ahead >= at && at < heardBy && i < beats.length && i > due) due = i;
    for (let i = 0; i <= due; i++) if (!played.has(i)) play(i);
    checkBare(now, due);
    if (captions && due >= 0 && beats[due]) {
      try { caption(due, times, now); } catch (err) { console.warn('overlay: caption failed:', err); }
    }
    const allIn = complete && played.size === beats.filter(Boolean).length;
    if (audio && audioDone && now >= audio.queued - 0.05) {
      const left = beats.map((_, i) => i).filter((i) => !played.has(i));
      // The speech stopped short (it failed, or never came): the rest plays silently on the
      // player's own clock, captions and all. One sentence whose start time got lost is just shown.
      if (left.length >= 2 || (left.length && audio.queued < 0.5) || (!complete && !left.length)) selfFrom(now);
      else if (complete) {
        left.forEach(play);
        end();
      }
    } else if (!audio && allIn && now >= selfAt) {
      end();
    }
  }

  return {
    // Run on the player's own clock.
    startSelf() {
      if (clock) return;
      const t0 = performance.now();
      clock = () => (performance.now() - t0) / 1000;
      beats.forEach((b, i) => { selfStarts.set(i, selfAt); selfAt += beatLength(b); });
      begin();
    },
    // Run on the speech clock; beat times arrive as `beat` events. Speech that arrives after the
    // player fell back to its own clock takes over from there.
    useAudio(source) {
      if (audio || stopped || silent) return;
      const running = !!clock;
      audio = source;
      clock = () => audio.now();
      if (!running) begin();
    },
    get usingAudio() { return !!audio; },
    // More beats mean the script was still being written: it is complete only at scriptEnded().
    addBeats(from, list) {
      if (!scriptClosed) complete = false;
      addBeats(from, list);
    },
    scriptEnded(list) {
      scriptClosed = true;
      complete = true;
      if (list) followups = list;
    },
    beat(index, at) { if (index >= 0) spoken.set(index, at); },
    // The speech stream is complete; playback still runs to the end of what is queued.
    audioEnded() { audioDone = true; },
    assetArrived(asset) { settleAsset(asset.id, asset); },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      clearInterval(watchdog);
      stage.finishTyping();
      // Pictures that never arrived fold away instead of shimmering on after the answer stopped.
      for (const entry of pictures.values()) {
        if (entry.picture.reveal) entry.picture.reveal.stop();
        else entry.picture.fail();
      }
      for (const photo of photos.values()) if (photo.view && !photo.shown) stage.dropPhoto(photo.view);
    },
  };
}
