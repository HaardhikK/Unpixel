// Every time limit in the app, in milliseconds. A limit that runs out never fails an answer: the step is
// skipped, its default is used, or the answer goes on without it.

// Before the question is asked (main.mjs).
export const FRAME_MS = 3000; // the screenshot; without it the question goes alone
export const TITLE_MS = 1000; // the foreground window's title
export const DETECT_MS = 1500; // looking for an open PDF or the YouTube video in front
export const PAGE_MS = 3000; // rendering the relevant page of a PDF chosen from the tray
export const LISTEN_MAX_MS = 60_000; // one spoken question at most
export const MIC_DRAIN_MS = 400; // the overlay's last microphone chunk after the key is pressed again
export const INTERACTIVE_OFF_MS = 150; // click-through comes back only after this, so hover never flickers
export const QUIT_FLUSH_MS = 3000; // note writes still running when the app quits

// Steps before the planner (answer.mjs, route.mjs): none may hold it up longer than this.
export const ROUTE_MS = 3000; // the router answers in 0.2 to 0.8 s; then the default route is used
export const IDENTIFY_MS = 3500; // naming what the question points at on screen
export const SUBJECT_WAIT_MS = 1000; // research waits this long for identify's subject, then searches without it
export const RESEARCH_MS = 3000; // the web searches
export const MEMORY_WAIT_MS = 700; // earlier notes
export const DRAFT_WAIT_MS = 1000; // the drawing drafted from the question alone
export const DRAFT_MS = 8000; // the draft call itself (it also feeds the picture, which may start later)
export const DRAW_PLAN_MS = 14_000; // planning a picture-only answer
export const VIDEO_WAIT_MS = 12_000; // a picture of "it" in a video waits this long (from the question) for what the video shows
export const REFERENCE_MS = 4000; // a reference picture for F13; without one F13 draws from the words
export const VET_MS = 1500; // "realistic picture or chart?" for an answer's pictures; past this all are kept
export const CHECK_MS = 2500; // any picture or label check; past this the picture is shown as it is

// The planner and when speech starts (answer.mjs). Speech starts once the first beats have passed their checks
// and the main picture is on screen or has failed, at most HOLD_MS after the first beats and never later than
// SPEECH_BY_MS after the question; a picture still missing then has its beats moved back until it lands.
export const PLAN_MS = 30_000; // one planner stream; a stall falls to the second try
export const HOLD_MS = Object.freeze({ chart: 6000, drawing: 20_000 });
export const SPEECH_BY_MS = 14_000;
export const PARTS_WAIT_MS = 3500; // speech also waits this long for the main drawing's part names

// Pictures.
export const PICTURE_MS = 75_000; // one answer picture; the picture service can take a minute under load
export const PHOTO_MS = 80_000; // a photo card (shown later in the answer)
export const LABELS_MS = 80_000; // the labelled copy of a drawing, after its PNG
export const PREFER_SEARCH_MS = 3500; // a real web picture is preferred over a generated one if it passes by then
export const IMAGE_SEARCH_MS = 5000; // the image search for a reference
export const DOWNLOAD_MS = 5000; // one web picture
export const IMAGE_MODEL_MS = 20_000; // a generated reference picture
export const F13_MS = 300_000; // backstop for one F13 request; each caller has its own deadline above
export const F13_GAP_MS = 600; // F13 allows two requests a second per account
export const F13_RETRY_MS = 1200; // wait before the one retry after a 429

// Speech (Gradium).
export const SPEECH_CONNECT_MS = 12_000; // a socket that has not opened by then fails (a cold name lookup can take seconds)
export const SPEECH_STALL_MS = 8000; // a session that goes quiet this long after its text fails, so speech always ends
export const STT_FLUSH_MS = 2000; // the final transcript after the last audio
export const SPEECH_DONE_MS = 2000; // idle follows the overlay's speech-done, or this long after playback should end
export const PROGRESS_QUIET_MS = 2500; // no progress line is spoken in the first moments after the question
export const PROGRESS_BREATH_MS = 250; // a progress line that has started is heard to its end; the answer starts this long after
export const PROGRESS_FADE_MS = 150; // fade of a progress line cut by an interrupt, a new question or Clear (or a stalled line)
export const PROGRESS_GAP_MS = 250; // pause between two progress lines

// Work beside or after the answer.
export const VIDEO_FIND_MS = 2500; // the YouTube title search
export const VIDEO_DESCRIBE_MS = 20_000; // Gemini watching a YouTube video
export const PAPER_PAGE_MS = 25_000; // Gemini choosing a PDF's relevant page
export const PAPER_RENDER_MS = 15_000; // rendering that page
export const LAYERS_DECIDE_MS = 1500; // whether a drawing gets X-ray / take-apart views
export const LAYERS_EDIT_MS = 20_000; // the image edit that is F13's reference for a layer
export const LAYERS_DRAW_MS = 60_000; // F13 drawing a layer
export const LAYERS_VERIFY_MS = 2500; // the check of a layer
export const PART_INFO_MS = 7000; // the note on a clicked part
export const BACKDROP_MS = 1000; // how often the screen behind the companion's face is sampled (light or dark)
export const BACKDROP_SAMPLE_MS = 1000; // one sample; a slower one is skipped

// Resolves with `promise`'s value, or with `fallback` if it fails or takes longer than `ms`.
export const within = (promise, ms, fallback) =>
  Promise.race([Promise.resolve(promise).catch(() => fallback), new Promise((resolve) => setTimeout(resolve, ms, fallback))]);
