# Unpixel

A desktop learning companion for Windows that explains what is on your screen, aloud, with pictures you can look inside and take apart.

Press a hotkey over anything you are reading or watching: a web page, a PDF of a paper, a YouTube video. Ask by voice or by typing. Unpixel looks at your screen, researches, and explains aloud while paper cards build the explanation beside it: a title, a few short points, and pictures that draw themselves in step with the voice. Hover a picture to name its parts, look inside it through a glass lens, pull it apart, and click a part for a short note. Every answer is saved in a paper-and-pencil notebook, which can quiz you on your own pictures.

Every picture Unpixel shows is drawn by F13 Espresso. The rest of the app exists to give F13 a good request quickly and to use the named parts it returns.

## Why vector pictures matter here

Espresso returns SVG in which each part of the object is a separate, named shape (for a turbofan: fan, compressor, combustion chamber, turbine, nozzle). A flat image is one block of pixels; this is a picture whose parts the app can address one by one. That is what makes the following possible:

- **Part-by-part inking, on the spoken word.** A shaded drawing with four or more named parts first stands as a faint ghost. When the voice says a part's name, that part inks in through a soft mask of its own shape, the companion moves there and the label writes itself. The rest inks in when the explanation is done.
- **Hover names any part.** The part under the pointer glows and a small handwritten tag shows its name.
- **Glass X-ray lens.** For objects with insides, F13 draws a second picture: the same object, same view, cut away. A round glass lens follows the pointer and shows that interior lined up under the exterior, with the inner parts named. Hold Shift to widen it.
- **Take apart.** For machines, F13 draws a third picture: an exploded view along the object's axis. Spread two fingers on the touchpad, or drag the tick slider under the picture, and the object comes apart as far as you pull. Double-click the slider to put it back. A small pill ("hover to look inside · spread to take apart") shows until first use.
- **Click a part for a note.** A short note on what the part does, with "Ask more". The narration keeps playing.
- **A paper's own figure, redrawn and moving.** When you ask about a figure on screen (for example the architecture diagram in a research paper), Unpixel cuts that figure out of the screenshot and sends it to F13. The labelled redraw plays as a moving diagram: blocks build one by one, arrows draw, and a signal travels along them while the voice walks through it. After the answer, a small step button takes the build, then a tour of its blocks, one step at a time (pull it back and let go to skip several); a second button plays the signal again.
- **A quiz from your own pictures.** In the notebook, "quiz" asks questions on your saved drawings that have four or more named parts (six across two or more drawings, a shorter round from one), taking turns between naming a highlighted part and finding a named one.

**Reference images.** F13 draws faster and more faithfully from a reference picture than from words alone. Unpixel finds one (a web photo that passes a check, or a picture from Gemini's image model) and passes it to F13 with the request. For the X-ray and take-apart views, Gemini edits the exterior into a cutaway or exploded reference first. References are never shown; only F13's drawing is.

## How it uses each partner

Most of the work went into speed and accuracy: every model was chosen by measurement, a small decision model makes every yes/no judgement, independent steps run in parallel, and every step before the first sound has a time limit.

| Partner | What it does in Unpixel |
|---|---|
| **F13 Espresso** | Draws every picture shown: an SVG with named parts plus an aligned shaded PNG. Three routes: from words (charts in about 2 s); from a reference image (a Wikipedia or Wikimedia photo found by Tavily, or a generated reference); from the screen (a figure cropped out of a local PDF and redrawn with every block named). Also draws the X-ray and exploded layers. |
| **Gemini** | `gemini-decision-1` makes every judgement: explanation or picture only; whether the question points at the screen; realistic or diagram for each picture; whether a picture really shows the requested thing; whether each label is a real part (wrong labels are dropped); whether an object has an inside worth an X-ray, whether it comes apart and along which axis, and whether the picture is already a cutaway; whether a reference photo is usable. `gemini-3.8-flash` writes every answer, streamed. `gemini-4-hydrogen` reads the screen to find what "this" is. `gemini-3.1-flash-lite-image` makes reference pictures and the cutaway and exploded edits, which are never shown: F13 redraws them. Gemini also watches a YouTube video found by its title, and `gemini-embedding-2` embeds notes for recall. All model ids are in `src/main/models.mjs`. |
| **Tavily** | Three or four searches in parallel (overview, how it works, one limited to reference sites); image search limited to reference sites for F13 references; the YouTube video in front, by window title; a paper's abstract, by its title. |
| **Gradium** | Speech to text for the question. Text to speech with a timestamp for every word, used to show each picture part on the word that names it and to drive the captions. Spoken progress lines while thinking. |
| **ClickHouse** | Four tables: `sessions`, `events` (one row per pipeline step with partner, model and time), `pictures`, `user_notes`. Recall of related earlier notes by embedding similarity; the notebook's search and related notes. |
| **Aikido** | Scans the public repository. One high-severity finding (a file path in the note store) was fixed with a path guard and tests; the scan is now clean. |

### Speed and accuracy, measured

- **Models compared before choosing.** Gemini 4 Neon took 84 to 90 s to plan an answer in test runs, so it was removed from the answer path. `gemini-3.8-flash` produced its first two sentences in about 4.3 to 4.6 s against 7.7 to 9.3 s for `gemini-4-hydrogen` at similar quality, so flash writes the answer and hydrogen reads the screen.
- **A decision model for every judgement.** `gemini-decision-1` answers in about 0.2 to 0.8 s; a general model took about 2.3 s for the same routing. The picture check moved from a general model (3.6 to 17.5 s) to the decision model (about 0.5 to 1.7 s).
- **References make F13 faster and truer.** A picture from a reference image took 9 to 15 s against 17 to 24 s from words, and is far more faithful.
- **F13 in parallel.** Up to three requests at once, 0.6 s apart: three pictures in 19.9 s instead of 36.6 s one after another. The main picture is requested first, and a draft of it starts from the question alone, before the plan exists. The labelled copy is fetched separately (about 3 s) after the first PNG, so the picture appears sooner. Identical requests are shared, and everything F13 draws is cached on disk by request.
- **Layers that line up.** For the X-ray and exploded views, Gemini edits the exterior, F13 redraws it, and the interior is checked against the exterior by silhouette overlap (turbofan 0.96, heart 0.93). An interior that overlaps less than 0.8 is dropped.
- **Speech starts early.** The plan is streamed, so speech needs only the first two checked sentences (and the main picture), not the whole answer; Gradium takes about 0.1 s from text to first audio. Every step on the way to the first sound has a time limit (`src/main/timing.mjs`).
- **Research in parallel.** Tavily's three or four searches take about 1.7 s in total.
- **A smooth overlay.** The diagram engine's start-up went from about 1.16 s blocking to under 10 ms; picture arrival stalls from 220 to 270 ms to under 35 ms; the X-ray layer arrival stall from 412 ms to under 60 ms.

## On screen

- **The companion.** A small dark face with two cream eyes. Idle, it rests at the top centre and its eyes follow the pointer; a click on it opens the notebook. While listening and thinking it joins the left end of the status pill. While speaking it is the pen: it glides to whatever is being written or drawn. It turns light over a dark desktop and dark over a light one (main samples a thin strip behind it about once a second, never while an answer is spoken; the pixels never leave the app).
- **Spoken progress.** While an answer is being made, short spoken lines say what is really happening ("Searching the web from three angles.", "Drawing the turbofan jet engine with F13."). None is spoken in the first 2.5 s; they never overlap, and the last one fades out before the answer starts.
- **Cards and pictures.** Up to three cards; photo cards sit beside them. Two or more photos stand as one fanned stack: click the front one to send it to the back. Cards, photos, the stack and models can be dragged anywhere; double-click a card's title strip to put it back.
- **Connector arrows.** Hand-drawn arrows (artwork made by the picture model, in `assets/arrows/`) join a part or point to the later picture that shows it close up, and a card item to a photo whose caption names it.
- **Captions.** The sentence being spoken appears word by word under its card.
- **"Draw me…" requests.** "Draw me a…", "make me a 3D model of it" and "show me what this looks like" give one picture and one sentence. The picture stands frameless on the screen, larger than a card, with a thin white edge, and keeps hover, lens and take-apart. "It" is resolved from the attached PDF or video, then the screen, then the previous answer, then a search for the window title.

## How an answer is made

All time limits are in `src/main/timing.mjs`. A limit that runs out never fails the answer: the step is skipped or its default is used.

1. **Hotkey** (`src/main/main.mjs`). The screen is captured (`capture.mjs`, 3 s) and the foreground window's title is read (`focus.mjs`, 1 s). An open local PDF (`source.mjs`) or the YouTube video in front (`pipeline/youtube.mjs`) is attached if found within 1.5 s.
2. **Route** (`pipeline/route.mjs`). One Gemini decision call answers several questions at once: explanation or picture only, answer form, difficulty, whether the question means the screen, whether the subject is a physical thing. Capped at 3 s, then defaults.
3. **Look, research, recall, in parallel.** Gemini names what the question points at and finds a figure on screen (3.5 s); on a clear yes, `crop.mjs` cuts the figure out and F13 starts redrawing it. Tavily runs three or four searches (3 s). Earlier notes are recalled (0.7 s). A draft of the main drawing is made from the question alone, a reference is found (4 s), and F13 starts drawing before the plan exists.
4. **Plan** (`pipeline/answer.mjs`, `pipeline/script.mjs`). The fast Gemini model streams a JSON script of beats: one spoken sentence and at most one visual each (title, point, tag, picture, reveal, photo, focus, flow, link). Each beat is checked as it arrives. One stream may take 30 s; a broken or rejected script gets one retry.
5. **Pictures** (`partners/espresso.mjs`, `pipeline/check.mjs`). F13 returns a shaded PNG with its SVG first, then the labelled SVG of the same drawing. Gemini checks that the picture shows the right thing and drops part names that do not belong (2.5 s per check). Identical requests are shared and cached; at most three run at once, 0.6 s apart. One picture may take 75 s, a photo card 80 s.
6. **Speak** (`pipeline/ask.mjs`, `pipeline/speak.mjs`). Speech starts once two beats have passed their checks and the main picture is on screen (and its part names are in, up to 3.5 s more). The wait is capped at 20 s for a drawing (6 s for a chart) after the first beats, and at 14 s after the question. Gradium speaks the beats and returns word timings.
7. **Play** (`src/overlay/player.js`). Each visual starts with its sentence, on the audio clock.
8. **Layers** (`pipeline/layers.mjs`). After the answer's pictures are done, Gemini decides whether the main drawing gets an interior and an exploded view. For each yes, Gemini edits the reference, F13 redraws it with part names, and the result is checked for subject, view and alignment.
9. **Save** (`store/index.mjs`). The note is written to disk, then to ClickHouse in the background, and saved again when its layers arrive.

**What is attached.** A pasted YouTube link, or the YouTube video in the foreground browser: a window title ending in " - YouTube" is searched with Tavily (2.5 s) and a result whose title closely matches is sent to Gemini by its link; the screenshot is kept. An open PDF only when the viewer's window title is a real file name ending in `.pdf` that exactly matches a file in Downloads, Desktop or Documents (up to 12 MiB); no file is opened to read its title, and nothing is sent when unsure. The tray can also attach a chosen PDF, MP4 or WebM file.

**The trace.** Each step writes one row (step, partner, model, milliseconds, status, detail), kept with the note and in ClickHouse. Step names: `listen`, `route`, `identify`, `screen figure`, `draft`, `draw plan`, `refers to`, `video search`, `video`, `paper page`, `paper render`, `research`, `recall`, `embed query`, `recall used`, `reference`, `vet`, `asset <id>`, `check <id>`, `labelled <id>`, `label check <id>`, `plan`, `first beats`, `speech start`, `validate`, `script`, `progress`, `progress lines`, `speak`, `speech`, `answer`, `layers`, `layer <interior|exploded>`, `layer edit|draw|align|verify <layer>`, `embed note`.

## Partner code

| Partner | Where in the code |
|---|---|
| F13 Espresso | `src/main/partners/espresso.mjs`, `src/main/pipeline/answer.mjs`, `src/main/pipeline/layers.mjs` |
| Gemini | `src/main/models.mjs` (which model does which job), `src/main/partners/gemini.mjs`, `src/main/pipeline/route.mjs`, `src/main/pipeline/check.mjs`, `src/main/store/embed.mjs` |
| Tavily | `src/main/partners/tavily.mjs`, `src/main/pipeline/reference.mjs`, `src/main/pipeline/youtube.mjs` |
| Gradium | `src/main/partners/gradium.mjs`, `src/main/pipeline/speak.mjs`, `src/main/pipeline/progress.mjs` |
| ClickHouse | `src/main/partners/clickhouse.mjs`, `src/main/store/schema.mjs`, `src/main/store/index.mjs` (database `unpixel`) |
| Aikido | Scans the public repository (see Security). |

Other parts: Electron 45, `ws` for the speech sockets, DOMPurify (vendored), the Kalam font. No bundler, no framework: ES modules and plain CSS.

## The notebook

`Ctrl+Shift+N`, the tray, or a click on the resting face opens it. It looks like a paper notebook drawn in pencil and pen. Notes are listed by date (newest first) or by topic, with one toggle; by topic, past topics sit as a small cluster of chips that filter the list. Search finds notes by words. A note shows the question, the narration as text, its pictures (with hover, part notes, the X-ray lens and take-apart), its sources, related notes and a space for your own words. "replay" plays the note again over the screen, with no new model calls. "quiz" asks questions on your own labelled drawings (see above).

## Run it

**Prerequisites**

- Windows 10 or 11, Node.js with npm.
- Keys for F13 Espresso (key and base URL), Google AI Studio (Gemini) and Gradium. Tavily and ClickHouse are optional.
- A microphone for spoken questions. Typed questions work without one.

**Install and configure**

```
npm install
copy .env.example .env
```

Fill in `.env`. Environment variables of the same name take precedence.

| Variable | Needed | What it is |
|---|---|---|
| `ESPRESSO_API_KEY` | yes | F13 Espresso API key. |
| `ESPRESSO_BASE_URL` | yes | Espresso API base URL. |
| `ESPRESSO_MODEL` | no | Model name, default `espresso`. |
| `GEMINI_API_KEY` | yes | Google AI Studio key for all Gemini models. |
| `GRADIUM_API_KEY` | yes | Gradium key for speech in and out. |
| `GRADIUM_VOICE_ID` | no | A voice from the Gradium catalogue; a default voice otherwise. |
| `TAVILY_API_KEY` | no | Research, reference photos, YouTube by title. Without it answers use no web research. |
| `CLICKHOUSE_URL` | no | HTTPS endpoint of a ClickHouse service. |
| `CLICKHOUSE_USER` | no | Default `default`. |
| `CLICKHOUSE_PASSWORD` | no | ClickHouse is used only when URL and password are both set. |

Without the four required values, Unpixel starts in sample mode: typed questions are answered from bundled sample answers, with no network calls. `npm start -- --fixture` forces this mode.

**Start**

```
npm start
```

or double-click `Start-Unpixel.cmd`, which opens straight into the typing box. `npm run dev` also opens developer tools and keeps web search results on disk, so repeated test questions cost no search credit. Unpixel has no main window: it is a transparent overlay over your primary display and an icon in the system tray.

| Hotkey | Action |
|---|---|
| `Ctrl+Shift+Enter` | Type a question. |
| `Ctrl+Shift+F8` or `Ctrl+Alt+U` | Start speaking; press again to send, or just pause. Wait for "Speak now". |
| `Ctrl+Shift+Backspace` | Clear the screen and stop everything. |
| `Ctrl+Alt+Backspace` | Force reset: stop everything and reload the overlay. |
| `Ctrl+Shift+N` | Open the notebook. |

`Esc` stops the answer that is playing and keeps its cards, or closes a part note. The tray menu has the same actions, plus "Ask Gemini about a PDF or video…" and "Quit Unpixel"; a hotkey taken by another app is marked unavailable there.

Notes are stored in `%APPDATA%\unpixel\notes`. Model results are cached in `cache\` in the project folder and pruned to 400 MB at start. To reset, quit from the tray and delete either folder.

## Try these

1. **A real object.** Press `Ctrl+Shift+Enter` and type "How does a jet engine work?". Watch the parts ink in as they are named, then the photo cards.
2. **A paper.** Open a research paper PDF from your Downloads, Desktop or Documents folder in your browser, scroll to its main figure and ask "explain this to me in simple terms". The figure is redrawn and moves; the whole PDF goes to Gemini with the question.
3. **A video.** Play a YouTube video about a machine and ask "make me a 3D model of it" (needs the Tavily key).
4. **Look inside.** When a drawing is complete and the hint pill appears, hover to look through the lens, spread two fingers or drag the slider to take it apart, and click a part.
5. **Come back later.** Open the notebook, find the note by day or topic, add your own words, try the quiz, or replay it.

Without keys, the interface can be seen in a browser: serve the project folder with any static file server and open `src/overlay/index.html?demo=jet` (also `rocket`, `berlin`, `compare`, `germany`, `paper`, `full`, `thinking`, `model`), `src/overlay/flow/demo.html?f=transformer`, or `src/notebook/index.html?demo=1`.

## Project layout

```
src/
  main/              Electron main process
    main.mjs         hotkeys, tray, one question at a time from key press to idle
    overlay.mjs      transparent click-through overlay window; notebook.mjs: notebook window and its IPC
    capture.mjs      screen capture and the backdrop sample; crop.mjs cuts figures out
    source.mjs       attached files, open-PDF detection, PDF page rendering
    security.mjs     app:// protocol, CSP, permissions, blocked requests
    bridge.mjs       validated IPC from the overlay; *.cjs are preloads
    config.mjs       settings and hotkeys; models.mjs, timing.mjs: model ids and time limits
    partners/        one client per service
    pipeline/        routing, research, planning, pictures, layers, speech, progress lines
    store/           notes on disk, ClickHouse schema, embeddings, recall
  overlay/           what you see over the screen: player, stage, companion, cards, pictures,
                     lens and take-apart, arrows, captions; flow/ is the moving-diagram engine
  notebook/          the notes window and the quiz
scripts/             tests and smoke checks; make-arrows/clean-arrows and make-icons rebuild assets
assets/              icons, fonts, arrow artwork
```

## Tests

```
npm test
```

runs, in order, with no network and no keys: `main-test` (main process with Electron replaced by stand-ins), `fixes-test` (shared F13 requests, cache writes, safe downloads, socket timeouts, cache pruning), `pipeline-test` (the answer pipeline on recorded replies, including link beats), `trace-test` (the trace rows), `timing-test` (each visual starts with its sentence), `progress-test` (spoken progress lines), `shown-pdf-smoke` (open-PDF detection), `source-motion-smoke` (moving-diagram cues, YouTube links), `layers-smoke --offline` (PNG reading, layer decisions), `youtube-smoke --offline` (title reading and matching) and `store-test` (hostile ids and paths never leave the note store).

`npx --no-install electron scripts/overlay-smoke.mjs` loads the real overlay and plays a sample answer. `node scripts/layers-smoke.mjs` without `--offline` runs the X-ray and exploded layer pipeline against F13 and Gemini (it needs keys and saved exterior drawings in `test_outputs/layers/runs/`). `npm run smoke` is the full end-to-end check: one typed question through the real pipeline, every overlay event recorded and checked; it needs the keys and makes real calls (`npm run smoke -- "How does a heart pump blood?"`).

## Security

- Every window is sandboxed, with context isolation and no Node access; preloads expose a small frozen API.
- Pages load only from a custom `app://unpixel` protocol that serves the app's own folders, with a strict Content Security Policy. Renderer web, socket and file requests, navigation, new windows and webviews are blocked. Only the overlay may use the microphone and only the capture window the screen.
- IPC channels are allow-listed; the sender is checked and each payload is rebuilt from validated fields.
- Every model-made SVG passes through DOMPurify before it reaches the page.
- Web pictures are downloaded only from public HTTPS addresses (also after redirects), image types only, capped in size and time.
- The note store builds every file name from a checked id and resolves it with `resolveInside`, which refuses any path outside the notes folder.
- API keys stay in the main process.
- The repository is scanned by Aikido; it reported one finding, a file read path in the note store, which has been fixed.

## Privacy

Nothing is sent while Unpixel is idle. When you ask a question:

| Service | What is sent | When |
|---|---|---|
| Gemini | The screenshot (JPEG, up to 1600 px wide), your question and the window title; research passages and recalled notes; an attached or open PDF, video file or YouTube link; F13's pictures for checking; note text for embeddings (only with ClickHouse). | Every question. |
| Tavily | Your question, the subject on screen, the window or video title; the subject's name for reference photos. | When a key is set. |
| Reference sites | A download request for a reference photo (public HTTPS only). | When a drawing needs a reference. |
| F13 Espresso | The picture request in words, plus a reference picture or the figure cropped from your screen. Never the whole screenshot. | For each picture. |
| Gradium | The text to be spoken; microphone audio while you speak. | Every answer; spoken questions only. |
| ClickHouse | Saved notes, picture SVGs, the trace, your own notes. | After each answer, when configured. |

The overlay is hidden from the screenshot unless an answer is still on screen. Notes and caches stay on your machine.

## Limits

- Windows only, primary display only.
- Answers beyond the bundled samples need F13 Espresso, Gemini and Gradium keys.
- First sound usually takes about 9 to 14 seconds, longer when the picture service is slow.
- Pictures are generated and can be wrong, including their part names. Checks catch some errors, not all.
- The X-ray and take-apart views appear only for subjects judged to have insides or separable parts, and arrive a little after the answer.
- The typed path is tested more than the microphone path.

## Licence

MIT, see `LICENSE`. DOMPurify is under Apache 2.0 or MPL 2.0; the Kalam font is under the SIL Open Font License 1.1 (`assets/fonts/LICENSE.Kalam.txt`).
