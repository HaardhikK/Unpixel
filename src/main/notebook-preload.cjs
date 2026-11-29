// The notebook's bridge to main.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (name) => (arg) => ipcRenderer.invoke(`notebook:${name}`, arg);
const send = (name) => (arg) => ipcRenderer.send(`notebook:${name}`, arg);

contextBridge.exposeInMainWorld('notebook', Object.freeze({
  list: invoke('list'),
  get: invoke('get'),
  search: invoke('search'),
  related: invoke('related'),
  meta: invoke('meta'),
  setNote: (id, text) => ipcRenderer.invoke('notebook:set-note', { id, text }),
  partInfo: ({ subject, part, context }) => ipcRenderer.invoke('notebook:part-info', { subject, part, context }),
  replay: send('replay'),
  open: send('open'),
  // Each time main shows the window, so the page can play its entrance and take the typing focus.
  onShown(fn) {
    if (typeof fn !== 'function') return () => {};
    const listener = () => fn();
    ipcRenderer.on('notebook:shown', listener);
    return () => ipcRenderer.removeListener('notebook:shown', listener);
  },
  onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    const listener = () => fn();
    ipcRenderer.on('notebook:changed', listener);
    return () => ipcRenderer.removeListener('notebook:changed', listener);
  },
}));
