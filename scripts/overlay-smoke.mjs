// Loads the real overlay in a hidden Electron window and plays a bundled sample answer through it (no keys, no network).
// Run with: npx --no-install electron scripts/overlay-smoke.mjs
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { ROOT } from '../src/main/config.mjs';
import { wireBridge } from '../src/main/bridge.mjs';
import { emitter } from '../src/main/overlay.mjs';
import { ask } from '../src/main/pipeline/fixture.mjs';
import { ORIGIN, harden, registerScheme } from '../src/main/security.mjs';

registerScheme();
app.whenReady().then(run);

async function run() {
  let win;
  const ctrl = new AbortController();
  try {
    harden(wc => wc === win?.webContents ? 'overlay' : null);
    win = new BrowserWindow({ width: 1250, height: 665, useContentSize: true, show: false,
      webPreferences: { preload: path.join(ROOT, 'src/main/preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    const send = emitter(win);
    const js = code => win.webContents.executeJavaScript(code);
    async function until(check, description, timeout = 65000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await js(check)) return;
        await delay(80);
      }
      throw new Error(description);
    }
    let requested, failure;
    const events = [];
    wireBridge(e => e.sender === win.webContents, {
      'ask-text': ({ text }) => {
        requested = text;
        ask({ text, signal: ctrl.signal }, (name, payload) => {
          events.push(name);
          send(name, payload);
        }).catch(err => { if (!ctrl.signal.aborted) failure = err; });
      },
      interactive() {}, clear() {}, interrupt() {}, 'speech-done'() {},
    });
    await win.loadURL(ORIGIN + '/src/overlay/index.html');
    send('open-typing', {});
    await until("!!document.querySelector('.typing-input')", 'Typing box never opened', 5000);
    await js("document.querySelector('.typing-input').value = 'How does a rocket actually reach orbit?'; document.querySelector('.typing').requestSubmit()");
    await until("!!document.querySelector('#stage .card')", 'No answer card');
    assert.match(requested, /rocket/);
    assert.equal(await js("!!document.querySelector('.pic-box')"), false, 'Picture appeared during the opening title');
    await until("!!document.querySelector('.pic-svg image')", 'Shaded drawing never arrived');
    await until("document.querySelectorAll('#pills .ask').length === 3", 'Playback did not finish with three follow-ups');
    await js("document.querySelector('#pills .clear').click()");
    await until("!document.querySelector('#stage .card')", 'Clear left an answer on screen');
    assert.ok(events.includes('script-end'));
    if (failure) throw failure;
    console.log('PASS: typed question, IPC, timed picture, shaded SVG, follow-ups and clear');
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  } finally {
    ctrl.abort();
  }
}
