// Offline check of open-PDF detection: a PDF is attached only when the viewer's window title is a .pdf file name
// that matches a file in Downloads, Desktop or Documents (in a temporary folder). Run: node scripts/shown-pdf-smoke.mjs
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { shownDocument, findShownPdf, shownPdfSource } from '../src/main/source.mjs';

assert.deepEqual(shownDocument('attention is all u need.pdf - Google Chrome'), ['attention is all u need.pdf']);
assert.ok(shownDocument('Paper.pdf and 2 more pages - Personal - Microsoft​ Edge').includes('Paper.pdf'));
assert.deepEqual(shownDocument('notes.txt - Notepad'), []);
assert.deepEqual(shownDocument(''), []);
// Only a viewer showing a file name ending in .pdf counts: a web page's own title never makes a local file go out.
assert.deepEqual(shownDocument('Deep Residual Learning - Google Chrome'), []);
assert.deepEqual(shownDocument('Tax return 2025 - Personal - Microsoft Edge'), []);

const root = await mkdtemp(path.join(os.tmpdir(), 'unpixel-pdf-'));
const pdf = (title) => Buffer.from(`%PDF-1.4\n1 0 obj << /Title (${title}) >> endobj\ntrailer << /Info 1 0 R >>\n%%EOF\n`, 'latin1');
try {
  const downloads = path.join(root, 'Downloads'), docs = path.join(root, 'Documents');
  await mkdir(path.join(docs, 'a', 'b'), { recursive: true });
  await mkdir(path.join(docs, 'a', 'b', 'c', 'd'), { recursive: true });
  await mkdir(downloads, { recursive: true });
  const older = path.join(docs, 'a', 'Attention Is All U Need.pdf'), newer = path.join(downloads, 'attention is all u need.pdf');
  await writeFile(older, pdf('x'));
  await writeFile(newer, pdf('x'));
  await utimes(older, new Date(2020, 0, 1), new Date(2020, 0, 1));
  await writeFile(path.join(docs, 'a', 'b', 'titled.pdf'), pdf('Deep Residual Learning'));
  await writeFile(path.join(docs, 'a', 'b', 'c', 'd', 'deep.pdf'), pdf('x'));
  await writeFile(path.join(downloads, 'huge.pdf'), Buffer.alloc(13 * 1024 * 1024));
  await symlink(docs, path.join(downloads, 'loop'), 'junction').catch(() => {});
  const roots = [downloads, docs], opts = { roots };

  assert.equal((await findShownPdf('attention is all u need.pdf - Google Chrome', opts))?.file, newer);
  assert.equal(await findShownPdf('Deep Residual Learning - Google Chrome', opts), null, 'no match by the title inside a file');
  assert.equal(await findShownPdf('deep.pdf - Google Chrome', opts), null, 'deeper than three levels');
  assert.equal(await findShownPdf('huge.pdf - Google Chrome', opts), null, 'over 12 MiB');
  assert.equal(await findShownPdf('missing.pdf - Google Chrome', opts), null);
  assert.equal(await findShownPdf('attention is all u need.pdf - Notepad', opts), null);
  const source = await shownPdfSource('attention is all u need.pdf - Personal - Microsoft Edge', opts);
  assert.equal(source.part.inlineData.mimeType, 'application/pdf');
  assert.equal(source.file, newer);
  console.log('PASS: open PDF found by window title (.pdf file name only, newest wins, depth, size, viewer only)');
} finally {
  await rm(root, { recursive: true, force: true });
}
