// The overlay's bridge to main: only the events and messages listed here pass.
const { contextBridge, ipcRenderer } = require('electron');

const FROM_MAIN = new Set(['state', 'cursor', 'transcript', 'script', 'beats', 'script-end', 'asset', 'asset-layer', 'audio', 'beat', 'words', 'audio-end', 'progress', 'progress-audio', 'progress-cut', 'open-typing', 'clear', 'part-info', 'backdrop', 'notebook']);
const TO_MAIN = new Set(['ask-text', 'mic-chunk', 'mic-stop', 'mic-error', 'interrupt', 'clear', 'interactive', 'speech-done', 'part-info', 'part-card', 'open-notebook', 'hit-regions', 'interaction-lock']);

contextBridge.exposeInMainWorld('unpixel', Object.freeze({
  on(name, fn) {
    if (!FROM_MAIN.has(name) || typeof fn !== 'function') throw new Error(`unpixel.on: unknown event ${name}`);
    const listener = (_event, payload) => fn(payload);
    ipcRenderer.on(`unpixel:${name}`, listener);
    return () => ipcRenderer.removeListener(`unpixel:${name}`, listener);
  },

  send(name, payload) {
    if (!TO_MAIN.has(name)) throw new Error(`unpixel.send: unknown message ${name}`);
    ipcRenderer.send(`unpixel:${name}`, payload ?? {});
  },
}));
