// node scripts/layers-smoke.mjs [turbofan] [heart] [mango] [--offline]
// Offline checks of the PNG reader and silhouette comparison, then the live layer pipeline per subject.
// Results and a contact sheet go to test_outputs/layers2/.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const L = await import('../src/main/pipeline/layers.mjs');
const OUT = path.join(ROOT, 'test_outputs', 'layers2');
const RUNS = path.join(ROOT, 'test_outputs', 'layers', 'runs');
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);

// ---- offline ----
const png = (name) => readFileSync(path.join(RUNS, `${name}.png`));
const iou = (a, b, fit) => L.maskIoU(L.maskOf(L.decodePng(png(a))), L.maskOf(L.decodePng(png(b))), fit);
const tiny = L.encodePngRgb({ width: 3, height: 2, data: Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9, 200, 200, 200, 255, 255, 255]) });
const back = L.decodePng(tiny);
assert.deepEqual([back.width, back.height, back.channels], [3, 2, 3]);
assert.deepEqual([...back.data], [255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9, 200, 200, 200, 255, 255, 255]);
assert.throws(() => L.decodePng(Buffer.from('not a png at all, definitely not')), /not a PNG/);
if (existsSync(RUNS)) {
  // Saved runs, when present locally: aligned cutaways line up; a cutaway drawn from words alone and an exploded view do not.
  assert.ok(iou('turbofan_ext', 'tf_int_G') > 0.9);
  assert.ok(iou('carengine_ext', 'car_int_G') > 0.95);
  assert.ok(iou('heart_ext', 'heart_int_G') > 0.88);
  assert.ok(iou('turbofan_ext', 'tf_int_T1') < 0.8);
  assert.ok(iou('turbofan_ext', 'tf_exp_G2') < 0.8);
}
const d = (i, e, axis) => ({ interior: { noul: i }, explode: { noul: e }, axis: { choice: axis } });
assert.deepEqual(L.readDecision(d(0.99, 0.97, 'horizontal')), { interior: true, explode: true, axis: 'horizontal' });
assert.deepEqual(L.readDecision(d(0.99, 0.01, 'vertical')), { interior: true, explode: false, axis: null });
assert.deepEqual(L.readDecision(d(0.57, 0.01, 'vertical')), { interior: false, explode: false, axis: null });
assert.deepEqual(L.readDecision({}), { interior: false, explode: false, axis: null });
assert.match(L.editPrompt('exploded', 'a car engine', 'vertical'), /straight up from the one below/);
assert.equal(L.cacheKey({ subject: 'X', request: 'y', layer: 'interior' }), L.cacheKey({ subject: 'x ', request: 'Y', layer: 'interior' }));
console.log('offline checks pass');
if (args.includes('--offline')) process.exit(0);

// ---- live ----
const CASES = {
  turbofan: { subject: 'turbofan jet engine', request: 'a turbofan jet engine, side view', ext: 'turbofan_ext' },
  heart: { subject: 'human heart', request: 'the human heart, front view', ext: 'heart_ext' },
  mango: { subject: 'mango', request: 'a mango, side view', ext: null },
};
const chosen = args.filter((a) => CASES[a]);
const sheet = [];
let f13Calls = 0;
for (const name of chosen.length ? chosen : Object.keys(CASES)) {
  const c = CASES[name];
  const t0 = Date.now();
  const decision = await L.decideLayers({ subject: c.subject, request: c.request });
  const decideMs = Date.now() - t0;
  console.log(`\n${name}: decide ${decideMs} ms`, decision);
  const row = { name, decision, decideMs, layers: [] };
  sheet.push(row);
  if (!decision.interior && !decision.explode) continue;
  const exteriorPng = png(c.ext);
  const exteriorSvg = readFileSync(path.join(RUNS, `${c.ext}.svg`), 'utf8');
  writeFileSync(path.join(OUT, `${name}_exterior.png`), exteriorPng);
  row.exterior = `${name}_exterior.png`;
  const t1 = Date.now();
  const results = await L.makeLayers({
    subject: c.subject, request: c.request, exteriorPng, exteriorSvg, want: decision, axis: decision.axis,
    onLayer: (l) => console.log(`  onLayer ${l.layer} ${l.status} at ${Date.now() - t1} ms${l.parts ? `, ${l.parts.length} parts` : ''}${l.iou != null ? `, IoU ${l.iou.toFixed(3)}` : ''}${l.detail ? `, ${l.detail}` : ''}`),
  });
  for (const r of results) {
    const t = r.trace ?? {};
    if (!r.cached && t.edit) f13Calls++;
    const base = `${name}_${r.layer}`;
    if (t.edit) writeFileSync(path.join(OUT, `${base}_edit.${t.edit[0] === 0xff ? 'jpg' : 'png'}`), t.edit);
    if (r.png) writeFileSync(path.join(OUT, `${base}.png`), r.png);
    if (r.svg) writeFileSync(path.join(OUT, `${base}.svg`), r.svg);
    const info = { layer: r.layer, status: r.status, ms: r.ms, cached: r.cached, editMs: t.editMs, drawMs: t.drawMs, verifyMs: t.verifyMs, verify: t.verify, iou: r.iou, fit: t.fit, pngViewBox: r.pngViewBox, parts: r.parts, reason: r.reason, detail: r.detail };
    writeFileSync(path.join(OUT, `${base}.json`), JSON.stringify(info, null, 2));
    console.log(`  ${r.layer}: ${r.status} total ${r.ms} ms (edit ${t.editMs ?? '-'} / F13 ${t.drawMs ?? '-'} / verify ${t.verifyMs ?? '-'} ms) verify ${JSON.stringify(t.verify ?? null)} parts ${r.parts?.length ?? 0}: ${(r.parts ?? []).join(', ')}`);
    const edit = [`${base}_edit.jpg`, `${base}_edit.png`].find((e) => existsSync(path.join(OUT, e))) ?? null;
    row.layers.push({ ...info, edit, png: r.png ? `${base}.png` : null });
  }
}
console.log(`\nF13 calls this run: ${f13Calls} (mango must add none)`);
for (const r of sheet) writeFileSync(path.join(OUT, `${r.name}.row.json`), JSON.stringify(r));
const rows = Object.keys(CASES).map((n) => path.join(OUT, `${n}.row.json`)).filter(existsSync).map((p) => JSON.parse(readFileSync(p, 'utf8')));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const img = (src, label) => (src ? `<figure><img src="${esc(src)}"><figcaption>${esc(label)}</figcaption></figure>` : '');
const html = `<!doctype html><meta charset="utf-8"><title>Layer smoke</title>
<style>body{font:14px system-ui;margin:24px;background:#f4f4f4}section{background:#fff;border-radius:12px;padding:16px;margin-bottom:20px}
.row{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0;width:300px}img{width:300px;background:#ddd;border-radius:8px}
.stack{position:relative;width:300px}.stack img{position:absolute;left:0;top:0}.stack img+img{opacity:.5;mix-blend-mode:multiply}
figcaption{color:#555;font-size:12px}</style>
${rows.map((r) => `<section><h2>${esc(r.name)}</h2><p>decision ${esc(JSON.stringify(r.decision))} in ${r.decideMs} ms</p><div class="row">
${img(r.exterior, 'F13 exterior')}
${r.layers.map((l) => `${img(l.edit, `${l.layer}: image-model edit (reference only)`)}${img(l.png, `${l.layer}: F13 ${l.status}, ${l.parts?.length ?? 0} parts${l.iou != null ? `, IoU ${l.iou.toFixed(3)}` : ''}`)}${l.layer === 'interior' && l.png ? `<figure><div class="stack"><img src="${esc(r.exterior)}"><img src="${esc(l.png)}"></div><figcaption style="margin-top:210px">exterior × interior (alignment)</figcaption></figure>` : ''}${l.status === 'failed' ? `<p>${esc(l.layer)} failed: ${esc(l.detail)}</p>` : ''}`).join('')}
</div></section>`).join('')}`;
writeFileSync(path.join(OUT, 'sheet.html'), html);
console.log(`contact sheet: ${path.join(OUT, 'sheet.html')}`);
