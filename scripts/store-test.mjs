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
  say('store ok');
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
