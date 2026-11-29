// The tray icon and its menu.
import { Menu, Tray, nativeImage } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOTKEYS } from './config.mjs';

const icons = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'icons');

// The Unpixel mark at 16, 24 and 32 px, so Windows picks the sharp one for its display scale.
function trayIcon() {
  const image = nativeImage.createEmpty();
  for (const [size, scaleFactor] of [[16, 1], [24, 1.5], [32, 2]]) {
    image.addRepresentation({ scaleFactor, buffer: readFileSync(path.join(icons, `unpixel-${size}.png`)) });
  }
  return image;
}

export function createTray({ registered, onVoice, onType, onClear, onHardReset, onNotebook, onSource, onQuit }) {
  const tray = new Tray(trayIcon());
  const action = (name, key, click) => {
    const keys = key.replace('Control', 'Ctrl');
    return { label: name + ' (' + keys + (registered.has(key) ? ')' : ' unavailable)'), click };
  };
  tray.setToolTip('Unpixel');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Start / stop voice (' + [HOTKEYS.voice, HOTKEYS.voiceAlt].filter(k => registered.has(k)).map(k => k.replace('Control', 'Ctrl')).join(' or ').replace(/^$/, 'shortcuts unavailable') + ')', click: onVoice },
    action('Type a question', HOTKEYS.typing, () => onType()),
    { label: 'Ask Gemini about a PDF or video…', click: onSource },
    action('Clear session', HOTKEYS.reset, onClear),
    action('Force reset (if stuck)', HOTKEYS.hardReset, onHardReset),
    action('Open notebook', HOTKEYS.notebook, onNotebook),
    { type: 'separator' },
    { label: 'Quit Unpixel', click: onQuit },
  ]));
  return tray;
}
