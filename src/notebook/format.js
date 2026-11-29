// Dates, durations and names as they are printed in the notebook.

const DAY_MS = 86_400_000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export function dayKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// "Today", "Yesterday", "Thursday", "12 November", "12 November 2025".
export function dayName(iso, now = new Date()) {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY_MS);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return d.toLocaleDateString('en-GB', { weekday: 'long' });
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}


export function duration(ms) {
  if (!Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const count = (n, one, many = `${one}s`) => `${n <= 12 ? WORDS[n] : n} ${n === 1 ? one : many}`;

const STEPS = {
  listen: 'Transcription', route: 'Routing', identify: 'Reading the screen', research: 'Research', plan: 'Planning',
  script: 'Script ready', asset: 'Picture', check: 'Picture check', speak: 'First audio', answer: 'Answer',
};
const PARTNERS = { gemini: 'Gemini', tavily: 'Tavily', espresso: 'F13 Espresso', gradium: 'Gradium', local: '' };

export const stepLabel = (s) => STEPS[s] ?? s;
export const partnerLabel = (p) => PARTNERS[p] ?? p;

export function host(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}
