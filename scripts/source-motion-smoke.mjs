// Offline checks of the moving-diagram cues (build, focus, signal, teardown), the alternate voice hotkey and explicit
// YouTube links. Given a PDF path, also checks a tray-chosen PDF's bytes and its page render (page choice simulated).
// Run: node scripts/source-motion-smoke.mjs [file.pdf]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { narratedFlow } from '../src/overlay/flow/playback.js';
import { selectedSource, paperFrame, youtubeSource } from '../src/main/source.mjs';
import { HOTKEYS } from '../src/main/config.mjs';

const calls = [];
const flow = {
  steps: ['encoder', 'decoder', 'output'].map(name => ({ id: name, name })), built: 0,
  ghost() { calls.push('ghost'); }, build(i) { this.built = i + 1; calls.push('build ' + i); },
  focus(id) { calls.push('focus ' + id); }, run() { calls.push('run'); }, unfocus() {},
  destroy() { calls.push('destroy'); },
};
const playback = narratedFlow(flow);
playback.reveal(null);
playback.reveal('decoder');
playback.reveal({ type: 'focus', match: 'encoder' });
playback.reveal({ type: 'flow' });
playback.stop();
playback.reveal('output');
assert.deepEqual(calls, ['ghost', 'build 1', 'focus encoder', 'build 2', 'run', 'destroy']);
assert.notEqual(HOTKEYS.voice, HOTKEYS.voiceAlt);
assert.ok(youtubeSource('Explain https://youtu.be/dQw4w9WgXcQ'));
assert.equal(youtubeSource('https://youtube.com.example/watch?v=dQw4w9WgXcQ'), null);
console.log('PASS: narrated cues and teardown, alternate shortcut, explicit YouTube URLs');

if (process.argv[2]) {
  const file = process.argv[2], source = await selectedSource(file);
  assert.deepEqual(Buffer.from(source.part.inlineData.data, 'base64'), await readFile(file));
  globalThis.fetch = async () => new Response('data: ' + JSON.stringify({
    candidates: [{ content: { parts: [{ text: '{"page":3}' }] }, finishReason: 'STOP' }],
  }) + '\n\n');
  const frame = await paperFrame(source, 'Explain the architecture', new AbortController().signal);
  assert.equal(frame?.page, '3');
  assert.ok(frame.jpeg.length > 10000);
  console.log('PASS: selected PDF bytes and page 3 JPEG (' + frame.jpeg.length + ' bytes); page choice simulated');
}
