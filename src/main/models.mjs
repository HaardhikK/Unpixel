// The Gemini models, by job. F13's model name comes from the settings (ESPRESSO_MODEL).
export const MODELS = Object.freeze({
  // Plans every answer (streamed), drafts the main drawing, plans picture-only answers, watches videos,
  // writes part notes: its first beats arrive in about 4.5 s.
  flash: 'gemini-3.8-flash',
  // Names what is on screen and finds the figure there; picks a PDF's relevant page.
  vision: 'gemini-4-hydrogen',
  // Yes/no and choice questions: routing, picture and label checks, reference checks, layer decisions.
  decision: 'gemini-decision-1',
  // Reference pictures for F13 and the edits that become its X-ray / take-apart references; never shown.
  image: 'gemini-3.1-flash-lite-image',
  // Note embeddings for recall.
  embedding: 'gemini-embedding-2',
});
