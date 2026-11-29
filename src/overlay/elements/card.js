import { el, rem, settle } from '../motion.js';
import { bullet, edge, pill } from './edge.js';
import { typeText } from './text.js';

// A new line starts writing once the card has grown to hold it (the card eases its height).
const WRITE_AFTER_MS = 320;

// A paper card with one pencil edge: a slim title strip with a small lowercase label (also where it is picked up),
// then the lines and pictures an answer adds one by one. The empty frame comes first; everything else
// is written in. `bare`: a draw-only answer, the picture floating on the desktop with no card round it.
export function createCard({ label, pen, bare = false }) {
  const root = el('article', bare ? 'card bare hit' : 'card hit');
  const paper = el('div', 'sheet');
  const inner = el('div', 'sheet-inner');
  const bar = el('header', 'titlebar', (label || '').toLowerCase());
  const body = el('div', 'sheet-body');
  inner.append(bar, body);
  paper.append(inner);
  root.append(paper);
  const key = (label || 'card').toLowerCase();
  if (!bare) edge(root, { r: 12, key });
  let marks = 0;

  const typing = new Set();
  const type = (target, text, opts) => {
    const job = typeText(target, text, { pen, ...opts });
    typing.add(job);
    job.done.then(() => typing.delete(job));
    return job.done;
  };

  let tagRow = null;
  const pictures = [];

  return {
    root,
    inner,
    appear() { settle(paper, { duration: 260, dy: 8 }); },
    async addTitle(text) {
      tagRow = null;
      const h = el('h2', 'item t-head');
      // Above a picture that was placed before any words.
      const first = body.querySelector(':scope > .item:not(.picture)') ? null : body.querySelector(':scope > .picture');
      body.insertBefore(h, first);
      await type(h, text, { cps: 28, delay: WRITE_AFTER_MS });
    },
    async addPoint(text) {
      if (!text.trim()) return;
      tagRow = null;
      const item = el('div', 'item point');
      const mark = bullet(Math.round(rem() * 0.55), key, marks++);
      const words = el('span', 'p-text');
      item.append(mark, words);
      body.append(item);
      // The mark comes with the first letter, never on its own.
      settle(mark, { delay: WRITE_AFTER_MS, dy: 0, duration: 200 });
      await type(words, text, { cps: 30, delay: WRITE_AFTER_MS });
    },
    async addTag(text) {
      if (!tagRow) {
        tagRow = el('div', 'item tags');
        body.append(tagRow);
      }
      const tag = el('span', 'tag');
      const words = el('span', 'tag-text');
      tag.append(words);
      tagRow.append(tag);
      pill(tag, `${key}:tag:${text}`);
      settle(tag, { delay: 100, dy: 0 });
      await type(words, text, { cps: 30, delay: 260 });
    },
    addPicture(picture) {
      tagRow = null;
      pictures.push(picture);
      body.append(picture.root);
    },
    // Shrink pictures, newest first, until `px` of height is freed or they are as small as allowed.
    tighten(px) {
      for (const p of [...pictures].reverse()) {
        if (px <= 0) break;
        px -= p.shrink(px);
      }
    },
    // Anything on it besides its title (a picture still on its way does not count).
    hasContent() { return !!body.querySelector(':scope > .item:not(.t-head):not(.pending)'); },
    finishTyping() { for (const job of [...typing]) job.finish(); },
    stop() { pictures.forEach((p) => p.stop()); },
  };
}
