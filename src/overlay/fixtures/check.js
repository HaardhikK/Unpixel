// Browser-run robustness check for the overlay (open index.html?demo=rocket&check): asks six
// questions in a row, reuses an asset id across answers, plays a script with holes, nulls and a blank
// sentence, sends a duplicate script, then throws malformed and stale events at it. It waits for what
// it expects to see (never for fixed times), so it gives the same verdict in a hidden, throttled tab.
// Reports to the console and to `window.overlayCheck` ({ ok, results }).
const results = [];
const expect = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const tick = () => new Promise((r) => setTimeout(r, 50));

async function until(test, ms = 60000) {
  const end = performance.now() + ms;
  while (performance.now() < end) { if (test()) return true; await tick(); }
  return !!test();
}

const texts = () => [...document.querySelectorAll('#stage .p-text, #stage .t-head')].map((n) => n.getAttribute('aria-label'));
const cards = () => document.querySelectorAll('#stage .card').length;

export async function runCheck() {
  const { emit } = window.unpixelDemo;
  const errors = [];
  addEventListener('error', (e) => errors.push(e.message));
  addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  const script = (id, beats, extra = {}) => ({ script: { id, topic: id, cards: [{ id: 'c1', label: id }], assets: [], beats, ...extra } });
  const say = (text) => ({ say: text, show: { type: 'point', card: 'c1', head: text } });
  // Main samples the desktop's brightness in the top 9 px of the centre 80 px: nothing of ours may be
  // drawn there, in any state. Watched the whole run.
  const strip = [];
  const watch = setInterval(() => {
    const x0 = innerWidth / 2 - 40, x1 = innerWidth / 2 + 40;
    for (const n of document.querySelectorAll('.status, .pills .pill, #pen, .captions, #stage > *, .typing, .transcript')) {
      const r = n.getBoundingClientRect();
      if (!r.width || r.top >= 9 || r.bottom <= 0 || r.right <= x0 || r.left >= x1) continue;
      if (parseFloat(getComputedStyle(n).opacity) > 0.01) strip.push(`${n.className} at ${Math.round(r.top)}`);
    }
  }, 100);
  const ask = (id, payload) => {
    emit('state', { state: 'thinking' });
    emit('script', payload);
    emit('state', { state: 'speaking' });
  };

  // Six questions in a row: each answer replaces the last; one card stays.
  let six = true;
  for (let q = 1; q <= 6; q++) {
    ask(`q${q}`, script(`q${q}`, [{ say: `Answer ${q}.`, show: { type: 'title', card: 'c1', text: `Answer ${q}` } }, say('one')]));
    six &&= await until(() => texts().includes(`Answer ${q}`) && texts().includes('one'));
  }
  six &&= await until(() => cards() === 1, 10000);
  expect('six questions leave one card', six, `${cards()} cards`);

  // A card the user moved keeps its place when the next card arrives.
  emit('state', { state: 'thinking' });
  emit('script', { script: { id: 'drag', cards: [{ id: 'c1', label: 'one' }, { id: 'c2', label: 'two' }], assets: [], beats: [{ say: 'First card.', show: { type: 'title', card: 'c1', text: 'First' } }, { say: 'And a second card arrives a little later on.', show: { type: 'title', card: 'c2', text: 'Second' } }] } });
  emit('state', { state: 'speaking' });
  await until(() => cards() === 1 && texts().includes('First'));
  const first = document.querySelector('#stage .card');
  const bar = first.querySelector('.titlebar').getBoundingClientRect();
  const fire = (type, x, y) => first.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 7, button: 0, isPrimary: true }));
  const sx = bar.left + 40, sy = bar.top + 8;
  fire('pointerdown', sx, sy);
  fire('pointermove', sx + 30, sy + 20);
  fire('pointermove', sx + 120, sy + 160);
  fire('pointerup', sx + 120, sy + 160);
  const moved = first.getBoundingClientRect();
  await until(() => texts().includes('Second'));
  await tick();
  const after = first.getBoundingClientRect();
  const draggedBy = moved.left - (bar.left - 1);
  expect('a moved card keeps its place when the next card comes', Math.abs(draggedBy - 120) < 4 && Math.abs(after.left - moved.left) < 1 && Math.abs(after.top - moved.top) < 1, `moved ${Math.round(draggedBy)} px; ${Math.round(moved.left)},${Math.round(moved.top)} → ${Math.round(after.left)},${Math.round(after.top)}`);

  // A picture from the last answer is never reused by the next one under the same asset id.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><g data-component-id="1"><!--old--><rect x="5" y="5" width="90" height="50" fill="#c33"/></g></svg>';
  const withPicture = (id) => script(id, [{ say: 'Look at this.', show: { type: 'picture', card: 'c1', asset: 'a1' } }], { assets: [{ id: 'a1', kind: 'drawing' }] });
  emit('state', { state: 'thinking' });
  emit('asset', { id: 'a1', status: 'ready', svg, answer: 'pic1' });
  emit('script', withPicture('pic1'));
  emit('state', { state: 'speaking' });
  const drawn = await until(() => document.querySelector('#stage .pic-svg [data-name="old"]'));
  ask('pic2', withPicture('pic2'));
  emit('asset-layer', { id: 'a1', layer: 'interior', status: 'ready', svg, answer: 'pic1' });
  // (The new answer's picture has not come, so its card waits: nothing of the old one may remain.)
  const placed = await until(() => document.querySelectorAll('#stage .picture').length <= 1 && !document.querySelector('#stage .pic-svg [data-name="old"]'));
  expect('the next answer does not reuse the last picture', drawn && placed, drawn ? '' : 'the first picture never showed');

  // Holes, nulls and empty sentences never stop the player.
  emit('state', { state: 'thinking' });
  emit('script', { ...script('holes', [say('first'), say('   ')]), partial: true });
  emit('state', { state: 'speaking' });
  emit('beats', { from: 4, beats: [say('fifth'), null] });
  emit('beats', { from: 2, beats: [say('third'), say('fourth')] });
  emit('script-end', { followups: ['a?', 'b?', 'c?'] });
  const ended = await until(() => document.querySelectorAll('#pills .ask').length === 3, 90000);
  expect('holes, null and blank beats play to the end', ended);
  const lines = texts().join('|');
  expect('every real beat was shown, in order', lines === 'first|third|fourth|fifth', lines);

  // Esc when nothing is under way leaves the follow-ups where they are.
  dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tick();
  expect('Esc at idle keeps the follow-ups', document.querySelectorAll('#pills .ask').length === 3);

  // The same script again changes nothing.
  emit('script', script('holes', [say('duplicate')]));
  await until(() => texts().includes('duplicate'), 3000);
  expect('a duplicate script is ignored', !texts().includes('duplicate'));

  // Clear in the middle of a drag leaves no grabbing cursor behind.
  const held = document.querySelector('#stage .card');
  if (held) {
    const b = held.getBoundingClientRect();
    const send = (type, dx) => held.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: b.left + 40 + dx, clientY: b.top + 8, pointerId: 9, button: 0 }));
    send('pointerdown', 0);
    send('pointermove', 30);
  }
  const grabbing = document.documentElement.classList.contains('dragging');
  emit('clear', {});
  await tick();
  expect('Clear mid-drag clears the grabbing cursor', grabbing && !document.documentElement.classList.contains('dragging'), grabbing ? '' : 'the drag never started');

  // The glass: on hover the inside shows only in a round lens of a sensible size at the pointer, even
  // when a Shift key-up was lost (as after a Ctrl+Shift hotkey in the click-through window).
  const outside = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240">'
    + ['front', 'middle', 'back'].map((n, i) => `<g data-component-id="${i + 1}"><!--${n}--><rect x="${10 + i * 130}" y="20" width="120" height="200" fill="#888"/></g>`).join('') + '</svg>';
  const inner = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240"><g data-component-id="1"><!--core--><rect x="10" y="20" width="380" height="200" fill="#36c"/></g></svg>';
  emit('state', { state: 'thinking' });
  emit('asset', { id: 'g1', status: 'ready', svg: outside, answer: 'lens' });
  emit('script', script('lens', [{ say: 'Here it is.', show: { type: 'picture', card: 'c1', asset: 'g1' } }], { assets: [{ id: 'g1', kind: 'drawing' }], followups: ['x?'] }));
  emit('state', { state: 'speaking' });
  emit('asset-layer', { id: 'g1', layer: 'interior', status: 'ready', svg: inner, answer: 'lens' });
  const pic = await until(() => document.querySelector('#stage .pic-svg [data-layer="interior"]'), 30000) && document.querySelector('#stage .pic-svg');
  let lensOk = false, lensDetail = 'no interior layer';
  if (pic) {
    await until(() => document.querySelectorAll('#pills .ask').length > 0, 30000);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
    const r = pic.getBoundingClientRect();
    const at = { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
    const target = pic.querySelector('[data-name="middle"]') || pic;
    for (let i = 0; i < 25; i++) {
      target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: at.x, clientY: at.y, shiftKey: false }));
      await tick();
    }
    const circle = pic.querySelector('mask[id^="lens-show"] circle');
    const m = pic.getScreenCTM();
    const radius = circle && m ? +circle.getAttribute('r') * Math.hypot(m.a, m.b) : 0;
    const centre = circle && m ? new DOMPoint(+circle.getAttribute('cx'), +circle.getAttribute('cy')).matrixTransform(m) : { x: -1e4, y: -1e4 };
    const masked = !!pic.querySelector('[data-layer="interior"][mask]');
    const rim = pic.querySelector('.lens-glass');
    const rimOn = rim && rim.getAttribute('display') !== 'none' && +rim.getAttribute('opacity') > 0.5;
    const near = Math.hypot(centre.x - at.x, centre.y - at.y) < radius;
    lensOk = masked && rimOn && near && radius >= 65 && radius <= 130;
    lensDetail = `radius ${Math.round(radius)} px, masked ${masked}, rim ${!!rimOn}, at pointer ${near}`;
    dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  }
  expect('the glass is a round lens at the pointer (65–130 px), the rest stays outside', lensOk, lensDetail);

  // Pictures that never come (F13 busy): no empty tile, no blank picture area, and the card is never a
  // bare title while the voice goes on; when they fail, nothing of them appears.
  emit('state', { state: 'thinking' });
  emit('script', script('slow', [
    { say: 'Here is the engine everyone flies on.', show: { type: 'title', card: 'c1', text: 'The engine' } },
    { say: 'It looks like this from the side.', show: { type: 'picture', card: 'c1', asset: 's1' } },
    { say: 'And this is one hanging under a wing.', show: { type: 'photo', asset: 's2', caption: 'Under the wing' } },
    { say: 'Air comes in at the front and leaves much faster.' },
    { say: 'That difference in speed is the thrust.' },
  ], { assets: [{ id: 's1', kind: 'drawing' }, { id: 's2', kind: 'drawing', photo: true }], followups: ['y?'] }));
  emit('state', { state: 'speaking' });
  let emptyTile = false, blank = false;
  const watchSlow = setInterval(() => {
    emptyTile ||= [...document.querySelectorAll('#stage .photo')].some((n) => !n.querySelector('.ph-img')?.naturalWidth);
    blank ||= [...document.querySelectorAll('#stage .picture:not(.pending)')].some((n) => !n.querySelector('.pic-svg'));
  }, 100);
  const slowEnded = await until(() => [...document.querySelectorAll('#pills .ask')].some((b) => b.textContent.includes('y?')), 30000);
  const point = texts().find((t) => t && t !== 'The engine');
  emit('asset', { id: 's1', status: 'failed', answer: 'slow' });
  emit('asset', { id: 's2', status: 'failed', answer: 'slow' });
  await new Promise((r) => setTimeout(r, 1200));
  clearInterval(watchSlow);
  const photoShown = document.querySelectorAll('#stage .photo').length > 0;
  expect('a picture still on its way shows nothing (no empty tile, no blank area), the card still gets a point', slowEnded && !emptyTile && !blank && !photoShown && !!point,
    `ended ${slowEnded}, empty tile ${emptyTile}, blank area ${blank}, photo after fail ${photoShown}, point "${point || ''}"`);

  // Malformed and stale events are dropped quietly.
  for (const name of ['asset-layer', 'words', 'beats', 'beat', 'script-end', 'asset', 'progress', 'script', 'audio', 'state', 'cursor', 'clear']) {
    emit(name, undefined);
    emit(name, null);
  }
  emit('words', { index: 0, words: [null, { k: 'x' }] });
  emit('script', { script: null });
  emit('beats', { from: 0, beats: [null, 3, 'x'] });
  await tick();
  clearInterval(watch);
  expect('nothing drawn in the sampled strip at the top centre', !strip.length, [...new Set(strip)].slice(0, 4).join(' | '));
  expect('no uncaught errors', !errors.length, errors.join(' | '));

  const ok = results.every((r) => r.ok);
  window.overlayCheck = { ok, results };
  console.log(`overlay check ${ok ? 'PASS' : 'FAIL'}`, results);
  return window.overlayCheck;
}
