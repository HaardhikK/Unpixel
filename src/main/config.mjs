// Settings: the project root, flags from the command line and keys from the environment or .env.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEV = process.argv.includes('--dev');

function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

function loadEnv() {
  try {
    return parseEnv(readFileSync(path.join(ROOT, '.env'), 'utf8'));
  } catch {
    return {};
  }
}

const file = loadEnv();
const env = (name, fallback = '') => process.env[name] || file[name] || fallback;

export const keys = Object.freeze({
  espresso: env('ESPRESSO_API_KEY'),
  gemini: env('GEMINI_API_KEY'),
  gradium: env('GRADIUM_API_KEY'),
  tavily: env('TAVILY_API_KEY'),
});

export const espresso = Object.freeze({
  baseUrl: env('ESPRESSO_BASE_URL').replace(/\/+$/, ''),
  model: env('ESPRESSO_MODEL', 'espresso'),
});

export const voice = Object.freeze({ id: env('GRADIUM_VOICE_ID', 'PS7enm5lVZiIvEKV') });

// Note and trace storage; each is used only when its settings are present.
export const clickhouse = Object.freeze({ url: env('CLICKHOUSE_URL'), user: env('CLICKHOUSE_USER', 'default'), password: env('CLICKHOUSE_PASSWORD') });
export const qontext = Object.freeze({ key: env('QONTEXT_API_KEY') });

// Settings without which a live answer is impossible; research is optional.
const REQUIRED = { ESPRESSO_API_KEY: keys.espresso, ESPRESSO_BASE_URL: espresso.baseUrl, GEMINI_API_KEY: keys.gemini, GRADIUM_API_KEY: keys.gradium };
export const MISSING = Object.keys(REQUIRED).filter((name) => !REQUIRED[name]);
export const OPTIONAL_MISSING = keys.tavily ? [] : ['TAVILY_API_KEY'];

// Without the required settings (or with --fixture) answers come from the bundled fixtures.
export const OFFLINE = process.argv.includes('--fixture') || MISSING.length > 0;

export const HOTKEYS = Object.freeze({
  voice: 'Control+Shift+F8',
  voiceAlt: 'Control+Alt+U',
  typing: 'Control+Shift+Enter',
  reset: 'Control+Shift+Backspace',
  hardReset: 'Control+Alt+Backspace',
  notebook: 'Control+Shift+N',
});

export const CAPTURE = Object.freeze({ maxWidth: 1600, jpegQuality: 80 });
