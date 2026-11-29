// The app:// scheme that serves the renderer pages, their CSP, and what the renderers may open or request.
import { app, protocol, session } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './config.mjs';

const SCHEME = 'app';
export const ORIGIN = `${SCHEME}://unpixel`;
export const BLANK = `${ORIGIN}/blank`;

// Folders the renderer may load from; add a folder here when a new window needs one.
const SERVED = ['src/overlay', 'src/notebook', 'assets'].map((dir) => path.join(ROOT, dir) + path.sep);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob: data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

// Must run before the app is ready.
export function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function resolveServed(url) {
  const { host, pathname } = new URL(url);
  if (host !== 'unpixel') return null;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = path.normalize(path.join(ROOT, decoded));
  return SERVED.some((dir) => file.startsWith(dir)) ? file : null;
}

// roleOf(webContents) returns 'overlay', 'capture', 'notebook' or null; it decides which media each may open.
export function harden(roleOf) {
  const ses = session.defaultSession;

  protocol.handle(SCHEME, async (request) => {
    if (request.url === BLANK) {
      return new Response('<!doctype html><title>capture</title>', {
        headers: { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': "default-src 'none'" },
      });
    }
    const file = resolveServed(request.url);
    const body = file && (await readFile(file).catch(() => null));
    if (!body) return new Response('Not found', { status: 404 });
    return new Response(body, {
      headers: {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*'] }, (_details, cb) => cb({ cancel: true }));

  const GRANTS = {
    overlay: { permission: 'media', type: 'audio' },
    capture: { permission: 'display-capture', type: 'video' },
  };
  const grantFor = (wc) => (wc ? GRANTS[roleOf(wc)] : undefined);

  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const grant = grantFor(wc);
    const types = details.mediaTypes ?? [];
    cb(Boolean(grant) && permission === grant.permission && types.length > 0 && types.every((t) => t === grant.type));
  });
  ses.setPermissionCheckHandler((wc, permission, _origin, details) => {
    const grant = grantFor(wc);
    return Boolean(grant) && permission === grant.permission && [grant.type, 'unknown'].includes(details.mediaType ?? 'unknown');
  });
  ses.setDevicePermissionHandler(() => false);

  app.on('web-contents-created', (_event, wc) => {
    wc.on('will-navigate', (event) => event.preventDefault());
    wc.on('will-redirect', (event) => event.preventDefault());
    wc.on('will-attach-webview', (event) => event.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}
