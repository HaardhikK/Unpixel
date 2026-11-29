// The local note store: valid notes round-trip; hostile ids, asset names and links never reach outside the store.
// Offline, in a temporary folder. Run: node scripts/store-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Count every filesystem call the store makes (its fs/promises bindings follow these patched exports).
const fsp = createRequire(import.meta.url)('node:fs/promises');
const calls = [];
for (const name of ['open', 'readFile', 'readdir', 'realpath', 'mkdir', 'writeFile', 'rename', 'stat', 'lstat', 'unlink', 'rm']) {
  const real = fsp[name];
  fsp[name] = (...args) => (calls.push([name, String(args[0])]), real(...args));
}
syncBuiltinESMExports();
console.log = () => {}; // the store logs each refusal once; keep the output to the checks
const say = (...a) => process.stdout.write(`${a.join(' ')}\n`);

const { createLocal, resolveInside, UnsafePathError } = await import('../src/main/store/local.mjs');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'store-test-'));
const dir = path.join(base, 'store');
const notesDir = path.join(dir, 'notes');
const outside = path.join(base, 'outside');
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(base, 'secret.json'), JSON.stringify({ id: 'secret', createdAt: 'x', pictures: [] }));
fs.writeFileSync(path.join(outside, 'a1.svg'), '<svg>outside</svg>');
const tree = (d) => fs.readdirSync(d, { recursive: true }).map((p) => p.replaceAll('\\', '/')).sort();

try {
  // --- valid notes still work
  const ID = 'attention-is-all-you-need-mx0stin4';
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const row = (id) => ({ id, step: 'plan', partner: 'gemini', model: 'm', at: '2026-11-29T10:00:00.000Z', ms: 5, status: 'ok', detail: '' });
  const note = () => ({
    id: ID, createdAt: '2026-11-29T10:00:00.000Z', kind: 'answer', question: 'q', title: 't', topic: 'attention', answer: 'a', userNote: '',
    pictures: [{ asset: 'a1', hasPng: true, status: 'ready', layers: { interior: { pngViewBox: '0 0 1 1', parts: [] } } }], trace: [row('r1')],
  });
  const store = createLocal(dir);
  const files = { a1: { svg: '<svg>a1</svg>', png: PNG }, 'a1.interior': { svg: '<svg>in</svg>', png: PNG } };
  assert.equal((await store.save(note(), files)).length, 1, 'save adds its trace row');
  const got = await store.get(ID);
  assert.equal(got.pictures[0].svg, '<svg>a1</svg>');
  assert.equal(got.pictures[0].png, `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(got.pictures[0].layers.interior.svg, '<svg>in</svg>', 'layer picture loaded');
  assert.equal((await store.appendEvents(ID, [row('r2')])).length, 1, 'late step appended');
  assert.equal((await store.appendEvents(ID, [row('r2')])).length, 0, 'and only once');
  assert.equal((await store.setUserNote(ID, 'mine')).userNote, 'mine');
  assert.equal((await store.save({ ...note(), trace: [] })).length, 0, 'saved again without a trace');
  assert.equal((await store.get(ID)).userNote, 'mine', 'keeps the learner note');
  assert.deepEqual((await store.list()).map((s) => s.id), [ID]);
  assert.equal((await store.all())[0].trace.length, 2);
  fs.rmSync(path.join(dir, 'index.json'));
  assert.deepEqual((await createLocal(dir).list()).map((s) => s.id), [ID], 'index rebuilt from the note files');
  say('ok   valid note: save, get with pictures and layers, appendEvents once, user note, list, all, index rebuild');

  // --- hostile note ids: refused before any filesystem call
  calls.length = 0;
  await store.get(ID);
  assert.ok(calls.some(([name]) => name === 'open'), 'the call counter sees the store reading');
  const BAD = ['../x', '..\\x', 'a/../../b', '/etc/passwd', path.join(base, 'secret'), 'C:\\Windows\\win.ini', 'con', 'nul', 'a:b', 'x'.repeat(500),
    'ok\u0000id', '%2e%2e%2fsecret', '..', '.', '', 'A-Upper', ' spaced', null, 42, { id: 'x' }];
  for (const bad of BAD) {
    calls.length = 0;
    assert.equal(await store.get(bad), null);
    assert.deepEqual(await store.appendEvents(bad, [row('r9')]), []);
    assert.equal(await store.setUserNote(bad, 'x'), null);
    assert.deepEqual(await store.save({ ...note(), id: bad }, files), []);
    assert.deepEqual(calls, [], `no filesystem call for ${JSON.stringify(bad)}`);
  }
  say(`ok   ${BAD.length} hostile note ids: get, appendEvents, setUserNote, save all refused with zero filesystem calls`);

  // --- the guard itself
  const unsafe = ['..', '../x', '..\\x', 'a/b', 'a\\b', 'a/../../b', '/abs', 'C:\\Windows\\win.ini', 'C:', 'con', 'CON.json', 'lpt1.txt', 'a:b', 'a.json:stream',
    'x\u0000y', '%2e%2e', '.hidden', 'trail.', 'x'.repeat(300), '', 7];
  for (const s of unsafe) assert.throws(() => resolveInside(dir, 'notes', s), UnsafePathError, `refuses ${JSON.stringify(s)}`);
  assert.throws(() => resolveInside(dir), UnsafePathError, 'the base itself is not inside');
  assert.equal(resolveInside(dir, 'notes', `${ID}.json`), path.join(notesDir, `${ID}.json`));
  say(`ok   resolveInside refuses ${unsafe.length + 1} unsafe forms (traversal, absolute, drive, device, stream, NUL, encoded, base)`);

  // --- hostile asset ids and layer names: skipped on save, never written outside
  await store.save({ ...note(), trace: [] });
  const before = tree(base);
  const badFiles = { '../x': { svg: 's' }, 'a1/../../x': { svg: 's' }, 'con': { svg: 's' }, 'a:b': { svg: 's' }, 'a1.interior.extra': { svg: 's' },
    'a1.secret': { svg: 's' }, 'a1..': { svg: 's' }, [`a${'1'.repeat(500)}`]: { svg: 's' }, '1abc': { svg: 's' }, 'a1\u0000': { svg: 's' } };
  await store.save({ ...note(), trace: [] }, badFiles);
  assert.deepEqual(tree(base), before, 'no new file anywhere');
  // A stored note naming hostile assets and layers: those pictures are dropped, nothing outside is opened.
  const stored = JSON.parse(fs.readFileSync(path.join(notesDir, `${ID}.json`), 'utf8'));
  stored.pictures = [{ asset: '../../secret' }, { asset: 'a1', hasPng: true, layers: { '../../x': {}, interior: {} } }, { asset: 'con' }];
  fs.writeFileSync(path.join(notesDir, `${ID}.json`), JSON.stringify(stored));
  calls.length = 0;
  const hostile = await store.get(ID);
  assert.deepEqual(hostile.pictures.map((p) => p.asset), ['a1', 'con'], 'malformed asset id dropped');
  assert.equal(hostile.pictures[1].svg, null, 'a device-name asset is kept as a picture without files');
  assert.deepEqual(Object.keys(hostile.pictures[0].layers), ['interior']);
  assert.ok(calls.every(([, p]) => path.resolve(p).startsWith(dir + path.sep) || path.resolve(p) === dir), 'every path touched is inside the store');
  say('ok   hostile asset ids, layers and extensions: not written on save, dropped on read, nothing outside touched');

  // --- a semi-trusted index naming hostile ids
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify([{ id: '../secret', createdAt: 'z' }, { id: 'C:\\x', createdAt: 'z' }, { id: ID, createdAt: '2026' }]));
  const fresh = createLocal(dir);
  calls.length = 0;
  assert.deepEqual((await fresh.list()).map((s) => s.id), [ID]);
  assert.equal((await fresh.all()).length, 1);
  assert.ok(!calls.some(([, p]) => p.includes('secret')), 'hostile index entries never opened');
  say('ok   index entries with hostile ids are ignored');

  // --- malformed and oversized files
  fs.writeFileSync(path.join(notesDir, 'broken-note-1.json'), '{not json');
  fs.writeFileSync(path.join(notesDir, 'huge-note-1.json'), Buffer.alloc(9 * 1024 * 1024, 0x20));
  fs.writeFileSync(path.join(notesDir, 'other-id-1.json'), JSON.stringify({ ...note(), id: 'someone-else' }));
  assert.equal(await store.get('broken-note-1'), null);
  assert.equal(await store.get('huge-note-1'), null);
  assert.equal(await store.get('other-id-1'), null, 'a file whose id is not its name is not a note');
  say('ok   malformed JSON, files over 8 MiB and mismatched ids read as missing, without throwing');

  // --- links inside the store that point outside
  fs.writeFileSync(path.join(notesDir, 'junction-note-1.json'), JSON.stringify({ ...note(), id: 'junction-note-1', pictures: [{ asset: 'a1', status: 'ready' }] }));
  fs.symlinkSync(outside, path.join(notesDir, 'junction-note-1'), 'junction');
  assert.equal((await store.get('junction-note-1')).pictures[0].svg, null, 'picture behind a junction not read');
  await assert.rejects(store.save({ ...note(), id: 'junction-note-1', trace: [] }, { a2: { svg: '<svg/>' } }), UnsafePathError, 'no write through a junction');
  assert.ok(!fs.existsSync(path.join(outside, 'a2.svg')), 'nothing written outside');
  say('ok   junction to a folder outside: not followed for reads or writes');
  try {
    fs.symlinkSync(path.join(base, 'secret.json'), path.join(notesDir, 'secret.json'), 'file');
    assert.equal(await store.get('secret'), null, 'file symlink to outside not read');
    say('ok   file symlink to outside: not followed');
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
    say('skip file symlink case: creating file symlinks needs Developer Mode or admin here (junction case covers links)');
  }
  // --- removing a note whose picture folder is a junction to outside: the link goes, what it points at stays
  assert.equal(await store.remove('junction-note-1'), true);
  assert.ok(!fs.existsSync(path.join(notesDir, 'junction-note-1')) && !fs.existsSync(path.join(notesDir, 'junction-note-1.json')), 'note file and link removed');
  assert.ok(fs.existsSync(path.join(outside, 'a1.svg')), 'nothing outside the store deleted');
  say('ok   remove through a junction unlinks it and never deletes outside the store');

  // --- the full store over a stubbed ClickHouse: delete, and reads that never wait on a slow network
  const requests = [];
  let delay = 0;
  let failDeletes = false;
  globalThis.fetch = (url, { body, signal } = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    const sql = String(body ?? u.searchParams.get('query') ?? '');
    requests.push({ sql, params: Object.fromEntries([...u.searchParams].filter(([k]) => k.startsWith('param_'))) });
    const reply = () => {
      if (failDeletes && /^DELETE/.test(sql)) return resolve(new Response('Code: 1. DB::Exception: no', { status: 500 }));
      resolve(new Response(/version\(\)/.test(sql) ? '{"v":"25.8.1"}\n' : ''));
    };
    const t = setTimeout(reply, delay);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
  const { createStore } = await import('../src/main/store/index.mjs');
  const dir2 = path.join(base, 'store2');
  const seed = createLocal(dir2);
  const N1 = 'jet-engine-mx0stin4';
  const N2 = 'rocket-stages-mx0stin5';
  for (const nid of [N1, N2]) await seed.save({ ...note(), id: nid, question: `about ${nid}`, topic: nid.split('-')[0] }, files);
  const full = createStore({ dir: dir2, clickhouse: { url: 'http://clickhouse.test:8123', password: 'stub' } });

  // A ClickHouse that takes 5 s per request: the notebook's list, search and a note on disk come at once.
  delay = 5000;
  const timed = async (fn) => { const t = performance.now(); const v = await fn(); return [Math.round(performance.now() - t), v]; };
  const [listMs, listed] = await timed(() => full.list());
  const [searchMs, found] = await timed(() => full.search('rocket'));
  const [getMs, opened] = await timed(() => full.get(N1));
  const [relatedMs] = await timed(() => full.related(N1));
  assert.equal(listed.length, 2);
  assert.deepEqual(found.map((n) => n.id), [N2]);
  assert.equal(opened?.pictures[0].svg, '<svg>a1</svg>', 'the note with its pictures, from disk');
  assert.ok(listMs < 100 && searchMs < 100 && getMs < 100, `list ${listMs} ms, search ${searchMs} ms, get ${getMs} ms with a 5 s ClickHouse`);
  assert.ok(relatedMs < 1700, `related falls back to the disk within the 1.5 s cap (${relatedMs} ms)`);
  const [lightMs, light] = await timed(() => full.get(N1, { light: true }));
  assert.ok(light.pictures[0].svg && !light.pictures[0].png && !light.pictures[0].layers, 'light read: SVG only');
  say(`ok   slow ClickHouse (5 s): list ${listMs} ms, search ${searchMs} ms, get ${getMs} ms (light ${lightMs} ms), related ${relatedMs} ms (capped)`);

  // Delete: file, picture folder and index entry go; four parameterised deletes, the id never in the SQL text.
  delay = 0;
  await full.flush();
  requests.length = 0;
  assert.equal(await full.remove(N1), true);
  await full.flush();
  assert.ok(!fs.existsSync(path.join(dir2, 'notes', `${N1}.json`)) && !fs.existsSync(path.join(dir2, 'notes', N1)), 'note file and picture folder removed');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir2, 'index.json'), 'utf8')).map((s) => s.id), [N2], 'index updated');
  assert.deepEqual((await full.list()).map((s) => s.id), [N2]);
  assert.equal(await full.get(N1), null, 'gone for get too');
  const deletes = requests.filter((r) => /^DELETE/.test(r.sql));
  assert.deepEqual(deletes.map((r) => r.sql), [
    'DELETE FROM unpixel.sessions WHERE id = {id:String}',
    'DELETE FROM unpixel.events WHERE session_id = {id:String}',
    'DELETE FROM unpixel.pictures WHERE session_id = {id:String}',
    'DELETE FROM unpixel.user_notes WHERE session_id = {id:String}',
  ], 'one lightweight delete per table');
  assert.ok(deletes.every((r) => r.params.param_id === N1 && !r.sql.includes(N1)), 'the id travels only as a bound parameter');
  // A late save of the deleted note (its picture layers coming in) does not bring it back.
  await full.save({ id: N1, createdAt: '2026-11-29T10:00:00.000Z', question: 'q', script: { beats: [] } });
  assert.ok(!fs.existsSync(path.join(dir2, 'notes', `${N1}.json`)), 'not re-created by a late save');

  // ClickHouse failing the deletes: logged, the local delete stands.
  failDeletes = true;
  assert.equal(await full.remove(N2), true);
  await full.flush();
  assert.ok(!fs.existsSync(path.join(dir2, 'notes', `${N2}.json`)), 'deleted locally although ClickHouse failed');
  failDeletes = false;

  // Hostile ids: no filesystem call, no request. A missing note: a clean no-op.
  for (const bad of BAD) {
    calls.length = 0;
    requests.length = 0;
    assert.equal(await full.remove(bad), false);
    await full.flush();
    assert.deepEqual(calls, [], `no filesystem call for ${JSON.stringify(bad)}`);
    assert.equal(requests.length, 0, `no request for ${JSON.stringify(bad)}`);
  }
  requests.length = 0;
  const before2 = tree(dir2);
  assert.equal(await full.remove('never-saved-mx0stin6'), false);
  await full.flush();
  assert.deepEqual(tree(dir2), before2, 'nothing changed on disk');
  assert.equal(requests.length, 0, 'no request for a missing note');
  say(`ok   remove: file, pictures, index, 4 parameterised ClickHouse deletes; failures leave the local delete; ${BAD.length} hostile ids touch nothing; missing note is a no-op`);
  say('store ok');
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
