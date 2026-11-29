// Writes assets/icons/unpixel-<size>.png and unpixel.ico from PNGs a browser rendered from unpixel.svg.
// Render step (in a page served from assets/icons/), saved as JSON {size: base64 PNG}:
//   const img = new Image(); img.src = 'unpixel.svg'; await img.decode(); const out = {};
//   for (const s of [16, 24, 32, 48, 64, 128, 256]) { const c = document.createElement('canvas');
//     c.width = c.height = s; c.getContext('2d').drawImage(img, 0, 0, s, s); out[s] = c.toDataURL().split(',')[1]; }
// Then: node scripts/make-icons.mjs <that.json>
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icons');
const ICO_SIZES = [16, 24, 32, 48, 64, 256];

const rendered = JSON.parse(await readFile(process.argv[2], 'utf8'));
const pngs = new Map(Object.entries(rendered).map(([size, b64]) => [Number(size), Buffer.from(b64, 'base64')]));
for (const [size, png] of pngs) await writeFile(path.join(dir, `unpixel-${size}.png`), png);

// ICO with PNG entries: a 6-byte header, a 16-byte entry per image, then the PNGs themselves.
const images = ICO_SIZES.map((size) => [size, pngs.get(size)]);
const header = Buffer.alloc(6 + 16 * images.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach(([size, png], i) => {
  const at = 6 + 16 * i;
  header.writeUInt8(size % 256, at);
  header.writeUInt8(size % 256, at + 1);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(png.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += png.length;
});
await writeFile(path.join(dir, 'unpixel.ico'), Buffer.concat([header, ...images.map(([, png]) => png)]));
console.log('wrote', [...pngs.keys()].join(', '), 'px and unpixel.ico');
