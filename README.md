# Unpixel

A desktop learning companion for Windows that explains what is on your screen, aloud, with pictures you can look inside and take apart.

Press a hotkey over anything you are reading or watching: a web page, a PDF of a paper, a YouTube video. Ask by voice or by typing. Unpixel looks at your screen, researches, and explains aloud while floating cards build the explanation: a title, a few short points, and pictures that draw themselves in step with the voice. You can hover a picture to name its parts, look inside it with an X-ray lens, and pull it apart. Every answer is saved as a note in a small notebook.

## Why vector pictures matter here

Every picture Unpixel shows is drawn by F13 Espresso. Espresso returns SVG in which each part of the object is a separate, named shape (for a turbofan: fan, compressor, combustion chamber, turbine, nozzle). A flat image is one block of pixels; this is a picture whose parts the app can address one by one. That is what makes the following possible:

- **Parts ink in as the voice names them.** A drawing of a real object first appears as a faint ghost. As each sentence names a part, that part fills in. The rest completes at the end.
- **Hover names any part.** The part under the pointer glows and a small handwritten tag shows its name.
- **X-ray lens.** For objects with insides (engines, organs, devices), F13 draws a second picture: the same object, same view, cut away. A round glass lens follows the pointer and shows that interior lined up under the exterior, with the inner parts named.
- **Take apart.** For machines, F13 draws a third picture: an exploded view along the object's axis. Spread two fingers on the touchpad, or drag the tick slider under the picture, and the object comes apart. Pinch or double-click to put it back.
- **A paper's own figure, redrawn and animated.** When you ask about a figure on screen (for example the architecture diagram in a research paper), Unpixel cuts that figure out of the screenshot and sends it to F13. The labelled vector redraw then plays as a moving diagram: blocks build one by one, arrows draw, and dots of signal travel along the arrows while the voice walks through it.
- **Click a part for a note.** Clicking a named part opens a short note on what it does, with an "Ask more" button. The narration keeps playing.

**Reference images.** F13 draws faster and more faithfully from a reference picture than from words alone. Unpixel finds one (a photo from a reference site, or a picture made by Gemini's image model) and passes it to F13 with the request. For the X-ray and take-apart views, Gemini edits the exterior into a cutaway or exploded reference first. These references are never shown; only F13's drawing is.

## How an answer is made

All time limits live in `src/main/timing.mjs`. A limit that runs out never fails the answer: the step is skipped or its default is used.

1. **Hotkey** (`src/main/main.mjs`). The screen is captured without the overlay (`capture.mjs`, up to 3 s) and the foreground window's title is read (`focus.mjs`, 1 s). An open local PDF (`source.mjs`) or the YouTube video in front (`pipeline/youtube.mjs`) is attached if found within 1.5 s.
2. **Route** (`pipeline/route.mjs`). One Gemini decision call answers several questions at once: explanation or picture only, answer layout, difficulty, whether the question means the screen, whether the subject is a physical thing. Capped at 3 s, then defaults.
3. **Look, research, recall, in parallel.**
   - Gemini vision names what the question points at and finds a figure on screen (3.5 s). On a clear yes, `crop.mjs` cuts the figure out and F13 starts redrawing it at once.
   - Tavily runs 3 or 4 web searches (`partners/tavily.mjs`, 3 s).
   - Earlier notes are recalled (`store/index.mjs`, 0.7 s).
   - A draft of the main drawing is made from the question alone, a reference picture is found (`pipeline/reference.mjs`, 4 s), and F13 starts drawing before the plan exists.
4. **Plan** (`pipeline/answer.mjs`, `pipeline/script.mjs`). The fast Gemini model streams a JSON script of beats: one spoken sentence and at most one visual each. Each beat is validated as it arrives. One stream may take 30 s; a broken or rejected script gets one retry.
5. **Pictures** (`partners/espresso.mjs`, `pipeline/check.mjs`). F13 returns a shaded PNG with its SVG first, then the labelled SVG of the same drawing. Gemini checks that the picture shows the right thing and drops part names that do not belong (2.5 s per check). Identical requests are shared and cached; at most three run at once, 0.6 s apart.
6. **Speak** (`pipeline/ask.mjs`, `pipeline/speak.mjs`). Speech starts once two beats have passed their checks and the main picture is on screen. The wait is capped at 20 s for a drawing (6 s for a chart) after the first beats, and never later than 14 s after the question. Gradium speaks the beats and returns word timings. While you wait, short spoken lines say what is happening ("Searching the web from three angles"; `pipeline/progress.mjs`).
7. **Play** (`src/overlay/player.js`). The overlay shows each visual at the start of its sentence, on the audio clock, with live captions.
8. **Layers** (`pipeline/layers.mjs`). After the answer's pictures are done, Gemini decides whether the main drawing gets an interior and an exploded view. For each yes: Gemini edits the reference, F13 redraws it with part names, and the result is checked for subject, view and alignment with the exterior.
9. **Save** (`store/index.mjs`). The note is written to disk, then to ClickHouse and Qontext in the background. It is saved again when its layers arrive.

"Draw me a…", "make me a 3D model of it" and "show me what this looks like" take a shorter path (`pipeline/draw.mjs`): one picture, one sentence. "It" is resolved from the attached PDF or video, then the screen, then the previous answer, then a search for the window title.

## Partner technologies

| Partner | What it does in Unpixel | Where in the code |
|---|---|---|
| **F13 Espresso** | Draws every picture shown: labelled SVG drawings, shaded PNGs with matching SVG, photo cards, charts and maps, redrawn screen figures, and the interior and exploded layers. | `src/main/partners/espresso.mjs`, `src/main/pipeline/answer.mjs`, `src/main/pipeline/layers.mjs` |
| **Google Gemini** | `gemini-decision-1`: the router (intent, layout, difficulty, screen, physical), picture and label checks, realistic-or-chart checks, reference checks, layer decisions. `gemini-3.8-flash`: plans every answer (streamed), drafts the main drawing, plans picture-only answers, watches YouTube videos, writes part notes. `gemini-4-hydrogen`: reads the screen and finds figures; picks a PDF's relevant page. `gemini-3.1-flash-lite-image`: reference pictures and the cutaway and exploded edits. `gemini-embedding-2`: note embeddings for recall. | `src/main/models.mjs`, `src/main/partners/gemini.mjs`, `src/main/pipeline/route.mjs`, `src/main/pipeline/check.mjs`, `src/main/store/embed.mjs` |
| **Tavily** | Parallel web searches for facts (paper-specific searches for documents); reference photo search on reference sites; finding the YouTube video in front by its window title. | `src/main/partners/tavily.mjs`, `src/main/pipeline/reference.mjs`, `src/main/pipeline/youtube.mjs` |
| **Gradium** | Speech to text for spoken questions, with end-of-turn detection. Text to speech with word timings for answers, captions and the spoken progress lines. | `src/main/partners/gradium.mjs`, `src/main/pipeline/speak.mjs`, `src/main/pipeline/progress.mjs` |
| **ClickHouse** | Memory layer in database `unpixel`. Tables: `sessions` (question, window title, answer, topic, script, sources, embedding), `events` (each step's partner, model, duration and status), `pictures` (each picture's request and SVG), `user_notes` (your own notes). The notebook reads its list, keyword search, last-seven-days view and related notes (cosine distance on embeddings) from `sessions`, average time per step from `events`, and pictures of notes made on another machine from `pictures`. New questions recall earlier notes by meaning. | `src/main/partners/clickhouse.mjs`, `src/main/store/schema.mjs`, `src/main/store/index.mjs` |
| **Aikido Security** | Scans the public repository. The app itself is hardened: sandboxed renderers with context isolation and no Node access; a custom `app://unpixel` protocol that serves only the app's folders with a strict Content Security Policy; all web, socket and file requests from renderers blocked; navigation, new windows and webviews blocked; microphone and screen capture granted only to the window that needs them; allow-listed IPC channels with sender checks and payloads rebuilt from validated fields; every model-made SVG sanitised with DOMPurify; web pictures downloaded only from public HTTPS addresses, image types only, size and time capped; keys only in the main process. | `src/main/security.mjs`, `src/main/bridge.mjs`, `src/main/preload.cjs`, `src/main/notebook.mjs`, `src/overlay/elements/svg-clean.js`, `src/main/pipeline/reference.mjs` |
| **Qontext** (optional) | When a key is set, each note is also written as Markdown to a `/learning` folder, and recall searches those notes first. Off without a key. | `src/main/partners/qontext.mjs`, `src/main/store/index.mjs` |

Other tools: Electron 45, `ws` (Gradium sockets), DOMPurify 3.5 (vendored), the Kalam font (SIL OFL 1.1). No bundler, no framework: ES modules and plain CSS. Optional: Poppler's `pdftoppm` for rendering PDF pages; without it Unpixel uses the Windows PDF renderer.

## Run it

**Prerequisites**

- Windows 10 or 11.
- Node.js 22.12 or newer, with npm.
- Keys for F13 Espresso (key and base URL), Google AI Studio (Gemini) and Gradium. Tavily, ClickHouse and Qontext are optional.
- A microphone for spoken questions. Typed questions work without one.

**Install and configure**

```
npm install
copy .env.example .env
```

Fill in `.env`. Values can also come from environment variables, which take precedence.

| Variable | Needed | What it is |
|---|---|---|
| `ESPRESSO_API_KEY` | yes | F13 Espresso API key. |
| `ESPRESSO_BASE_URL` | yes | Espresso API base URL; the app calls `{base}/chat/completions`. |
| `ESPRESSO_MODEL` | no | Model name, default `espresso`. |
| `GEMINI_API_KEY` | yes | Google AI Studio key for all Gemini models. |
| `GRADIUM_API_KEY` | yes | Gradium key for speech in and out. |
| `GRADIUM_VOICE_ID` | no | A voice from the Gradium catalogue; a default voice is used otherwise. |
| `TAVILY_API_KEY` | no | Web research, reference photo search, YouTube-by-title. Without it answers use no web research. |
| `CLICKHOUSE_URL` | no | HTTPS endpoint of a ClickHouse service. |
| `CLICKHOUSE_USER` | no | Default `default`. |
| `CLICKHOUSE_PASSWORD` | no | ClickHouse is used only when URL and password are both set. Without it notes stay on disk and recall uses keywords. |
| `QONTEXT_API_KEY` | no | Turns on Qontext notes and recall. |

If any of the four required values is missing, Unpixel starts in sample mode: typed questions are answered from a few bundled sample answers, with no network calls. `npm start -- --fixture` forces this mode.

**Start**

```
npm start
```

or double-click `Start-Unpixel.cmd`, which opens straight into the typing box. `npm run dev` also opens DevTools and keeps web search results on disk so repeated test questions cost no search credit. Unpixel has no main window: it runs as a transparent overlay over your primary screen and an icon in the system tray. Hotkeys only work while it runs.

| Hotkey | Action |
|---|---|
| `Ctrl+Shift+Enter` | Type a question. |
| `Ctrl+Shift+F8` or `Ctrl+Alt+U` | Start speaking; press again to send (or just pause). Wait for "Speak now". |
| `Esc` | Stop the answer that is playing and keep its cards; close a part note. |
| `Ctrl+Shift+Backspace` | Clear the screen and stop everything. |
| `Ctrl+Alt+Backspace` | Force reset: stop everything and reload the overlay. |
| `Ctrl+Shift+N` | Open the notebook. |

The tray menu has the same actions, plus "Ask Gemini about a PDF or video…" to attach a PDF, MP4 or WebM file (up to 12 MiB) to your next question, and "Quit Unpixel". If a hotkey is taken by another app, the tray marks it unavailable.

Notes are stored in `%APPDATA%\unpixel\notes`. Model results are cached in `cache\` in the project folder and pruned to 400 MB at start. To reset, quit from the tray and delete either folder.

## Try these

1. **A real object.** Press `Ctrl+Shift+Enter` and type "How does a jet engine work?". Watch the parts ink in as they are named, then the photo cards.
2. **A paper.** Open a research paper PDF from your Downloads, Desktop or Documents folder in Chrome or Edge, scroll to its main figure and ask "explain this to me in simple terms". The figure is redrawn and animated, and the whole PDF goes to Gemini with the question.
3. **A video.** Play a YouTube video about a machine and ask "make me a 3D model of it". Unpixel finds the video by its title (this needs the Tavily key), Gemini watches it, and F13 draws the object.
4. **Look inside.** When an answer's drawing is complete, a hint pill appears if it has extra layers. Hover to look through the lens (the mouse wheel resizes it), spread two fingers or drag the slider to take it apart, and click a part for a note.
5. **Come back later.** Press `Ctrl+Shift+N`. Find the note by day, by topic or by search, add your own words, or press replay to hear it again over your screen without any new model calls.

Without keys, the interface can still be seen in a browser. Serve the project folder with any static server (for example `python -m http.server 8765`) and open `src/overlay/index.html?demo=jet` (also `rocket`, `berlin`, `compare`, `germany`, `full`, `thinking`, `model`), `src/overlay/flow/demo.html?f=transformer`, or `src/notebook/index.html?demo=1`.

## Project layout

```
src/
  main/              Electron main process
    main.mjs         hotkeys, tray, one question at a time from key press to idle
    overlay.mjs      transparent click-through overlay window
    notebook.mjs     notebook window and its IPC
    capture.mjs      screen capture; crop.mjs cuts figures out of it
    source.mjs       attached PDFs and videos, open-PDF detection
    security.mjs     app:// protocol, CSP, permissions, blocked requests
    bridge.mjs       validated IPC from the overlay; *.cjs are preloads
    config.mjs       settings and hotkeys; models.mjs, timing.mjs: model ids and time limits
    partners/        one client per service (espresso, gemini, tavily, gradium, clickhouse, qontext)
    pipeline/        routing, research, planning, pictures, layers, speech, progress lines
    store/           notes on disk, ClickHouse schema, embeddings, recall
  overlay/           what you see over the screen
    app.js, player.js, stage.js   event handling, playback on the audio clock, placement
    drawing.js, steps.js, reveal.js   pictures building part by part
    elements/        cards, pictures, captions, X-ray lens and take-apart, part notes, pills
    flow/            moving-diagram engine: build, arrows, signal flow, camera
    fixtures/        sample answers for sample mode and browser demos
  notebook/          the notes window
scripts/             tests and smoke checks
assets/              icons and fonts
```

## Tests

There is no `npm test`; each check is a plain Node script. The offline ones make no network calls and need no keys:

```
node scripts/main-test.mjs
node scripts/pipeline-test.mjs
node scripts/fixes-test.mjs
node scripts/progress-test.mjs
node scripts/timing-test.mjs
node scripts/shown-pdf-smoke.mjs
node scripts/youtube-smoke.mjs --offline
```

They cover: the main process with Electron replaced by stand-ins (late work stopped, Esc, typing box, note saving), the answer pipeline with recorded partner replies (what "it" refers to, figures never drawn as photos, step-by-step reveals), the spoken progress lines on a virtual clock, voice-and-visual timing (every visual within its sentence), shared F13 requests, cache writes, safe downloads, socket timeouts, open-PDF detection and YouTube title matching.

`npx --no-install electron scripts/overlay-smoke.mjs` loads the real overlay in Electron and plays a sample answer.

`npm run smoke` is the live end-to-end check: one typed question through the real pipeline, with every overlay event recorded and checked. It needs the required keys and uses real API calls. Pass your own question with `npm run smoke -- "How does a heart pump blood?"`.

## Privacy

Nothing is sent while Unpixel is idle. When you ask a question:

| Service | What is sent | When |
|---|---|---|
| Gemini | The screenshot (JPEG, up to 1600 px wide), your question and the window title; research passages and recalled notes for planning; an attached or open PDF, video file or YouTube link; F13's pictures for checking; note text for embeddings (only with ClickHouse). | Every question. |
| Tavily | Your question, the subject on screen, the window title or video title; the subject's name for reference photos. | When a key is set. |
| Reference sites | A download request for a reference photo found by Tavily (public HTTPS only). | When a drawing needs a reference. |
| F13 Espresso | The picture request in words, plus a reference picture or the figure cropped from your screen. Never the whole screenshot. | For each picture. |
| Gradium | The text to be spoken; microphone audio between your two key presses. | Every answer; spoken questions only. |
| ClickHouse | Saved notes: question, window title, answer, script, sources, picture SVGs, step timings, your own notes. | After each answer, when configured. |
| Qontext | The note as Markdown; your question for recall. | When a key is set. |

The overlay is hidden from the screenshot unless an answer is still on screen. An open PDF is attached only when the viewer's title is a file name ending in `.pdf` that exactly matches a file in Downloads, Desktop or Documents, up to 12 MiB. Notes, their photos and the caches stay on your machine. API keys stay in the main process and never reach a window.

## Limits

- Windows only, primary display only.
- A live answer needs F13 Espresso, Gemini and Gradium keys.
- First sound usually takes about 9 to 14 seconds; an answer with a new picture is at the slow end.
- Pictures are generated and can be wrong, including part names. Checks catch some errors, not all.
- The X-ray and take-apart views appear only for subjects judged to have insides or separable parts, and arrive a little after the answer.
- The typed path is tested more than the microphone path, and some interactions (touchpad spread, part notes) more in the browser demos than in the native window.

## Licence

MIT, see `LICENSE`. DOMPurify is under Apache 2.0 or MPL 2.0; the Kalam font is under the SIL Open Font License 1.1 (`assets/fonts/LICENSE.Kalam.txt`).
