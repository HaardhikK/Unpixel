// The overlay's messages to main: each one validated and rebuilt before its handler sees it.
import { ipcMain } from 'electron';
import { log } from './log.mjs';
import { validRects } from './hit.mjs';

const MAX_TEXT = 500;
const MAX_PCM = 256 * 1024;
const MAX_NAME = 80;
const MAX_SUBJECT = 120;
const MAX_CONTEXT = 600;

const line = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

const toBuffer = (v) => {
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  return null;
};

// The renderer is untrusted: every payload is rebuilt from checked fields only.
const VALIDATE = {
  'ask-text': (p) => {
    const text = typeof p?.text === 'string' ? p.text.trim() : '';
    return text && text.length <= MAX_TEXT ? { text } : null;
  },
  'mic-chunk': (p) => {
    const pcm = toBuffer(p?.pcm);
    return pcm && pcm.length > 0 && pcm.length <= MAX_PCM && pcm.length % 2 === 0 ? { pcm, recording: p.recording } : null;
  },
  'mic-stop': (p) => ({ recording: p?.recording }),
  'mic-error': (p) => ({ recording: p?.recording }),
  interrupt: () => ({}),
  clear: () => ({}),
  interactive: (p) => (typeof p?.on === 'boolean' ? { on: p.on } : null),
  'hit-regions': (p) => { const rects = validRects(p?.rects); return rects ? { rects } : null; },
  'interaction-lock': (p) => (typeof p?.on === 'boolean' ? { on: p.on } : null),
  'speech-done': () => ({}),
  'open-notebook': () => ({}),
  'part-card': (p) => (typeof p?.open === 'boolean' ? { open: p.open } : null),
  'part-info': (p) => {
    const part = line(p?.part, MAX_NAME);
    const id = Number.isSafeInteger(p?.id) && p.id > 0 ? p.id : 0;
    return part && id ? { id, part, subject: line(p.subject, MAX_SUBJECT), context: line(p.context, MAX_CONTEXT) } : null;
  },
};

export function wireBridge(isTrusted, handlers) {
  for (const [name, validate] of Object.entries(VALIDATE)) {
    ipcMain.on(`unpixel:${name}`, (event, payload) => {
      if (!isTrusted(event)) return log('bridge: untrusted sender for', name);
      const clean = validate(payload);
      if (!clean) return log('bridge: rejected', name);
      handlers[name](clean);
    });
  }
}
