// node scripts/youtube-smoke.mjs [--offline] ["<video title> - YouTube - <browser>"]
// Offline checks of window-title reading and title matching (recorded results in fixtures/), then, given a
// window title, one live run: find that video by its title and read it with Gemini.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const Y = await import('../src/main/pipeline/youtube.mjs');

const titles = [
  ['How a Car Engine Works - YouTube - Google Chrome', 'How a Car Engine Works'],
  ['(123) How a Car Engine Works - YouTube - Google Chrome', 'How a Car Engine Works'],
  ['(9+) Jet engine explained | Animation - YouTube — Mozilla Firefox', 'Jet engine explained | Animation'],
  ['How a Car Engine Works - YouTube - Personal - Microsoft​ Edge', 'How a Car Engine Works'],
  ['How a Car Engine Works - YouTube and 3 more pages - Personal - Microsoft​ Edge', 'How a Car Engine Works'],
  ['How a Car Engine Works - YouTube and 1 more page - Work - Microsoft Edge', 'How a Car Engine Works'],
  ['Andrea Bocelli - Opera Arias - YouTube - Google Chrome', 'Andrea Bocelli - Opera Arias'],
  ['How the heart pumps blood – YouTube - Brave', 'How the heart pumps blood'],
  ['YouTube - Google Chrome', null],
  ['Subscriptions - YouTube - Google Chrome', null],
  ['(4) YouTube - Google Chrome', null],
  ['Turbofan - Wikipedia - Google Chrome', null],
  ['attention is all u need.pdf - Google Chrome', null],
  ['Visual Studio Code', null],
  ['', null],
];
for (const [win, want] of titles) assert.equal(Y.youtubeTitle(win), want, win);

const fixture = JSON.parse(readFileSync(new URL('./fixtures/youtube-results.json', import.meta.url), 'utf8'));
const ID = fixture.id;
const WATCH = `https://www.youtube.com/watch?v=${ID}`;
assert.equal(Y.watchUrl(`https://www.youtube.com/watch?v=${ID}&t=30s`), WATCH);
assert.equal(Y.watchUrl(`https://youtu.be/${ID}`), WATCH);
assert.equal(Y.watchUrl(`https://m.youtube.com/shorts/${ID}`), WATCH);
assert.equal(Y.watchUrl('https://www.youtube.com/@channel/videos'), null);
assert.equal(Y.watchUrl('https://www.youtube.com/playlist?list=PL123'), null);
assert.equal(Y.watchUrl(`https://evil.example/watch?v=${ID}`), null);
assert.equal(Y.watchUrl('javascript:alert(1)'), null);

const results = fixture.results;
assert.deepEqual(Y.pickVideo('How a Car Engine Works', results), { url: WATCH, title: 'How a Car Engine Works', score: 1 });
assert.equal(Y.pickVideo('How a Jet Engine Works', results), null);
assert.equal(Y.pickVideo('How a Car Engine Works', [results[0]]), null);
assert.ok(Y.titleMatch('Comment fonctionne un réacteur ?', 'Comment fonctionne un reacteur') === 1);
assert.equal(Y.cleanDescription({ topic: 'x', mainObject: 'null', summary: 'y', keyPoints: ['a', '', 'b'], visibleAtTimes: [{ at: '1:05', what: 'z' }, { at: 'soon', what: 'w' }] }).mainObject, null);
console.log(`offline checks pass (${titles.length} window titles)`);
if (process.argv.includes('--offline')) process.exit(0);

// Live: the browser window title of a public explainer, given as an argument or UNPIXEL_YOUTUBE_TITLE.
const windowTitle = process.argv.slice(2).find((a) => !a.startsWith('--')) || process.env.UNPIXEL_YOUTUBE_TITLE;
if (!windowTitle) {
  console.log('live run skipped: pass a "<video title> - YouTube - <browser>" window title or set UNPIXEL_YOUTUBE_TITLE');
  process.exit(0);
}
let t = Date.now();
const found = await Y.findVideo({ windowTitle });
console.log(`findVideo ${Date.now() - t} ms`, found);
if (!found) process.exit(1);
t = Date.now();
const described = await Y.describeVideo({ url: found.url, question: 'explain this to me' });
console.log(`describeVideo ${Date.now() - t} ms (${described.model}${described.cached ? ', cached' : ''})`);
console.log(JSON.stringify(described, null, 2));
