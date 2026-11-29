// Placeholder settings so the offline tests run on a fresh clone without a .env; no request ever uses them.
for (const [k, v] of Object.entries({
  ESPRESSO_API_KEY: 'test', ESPRESSO_BASE_URL: 'https://picture.test/v1', ESPRESSO_MODEL: 'test',
  GEMINI_API_KEY: 'test', GRADIUM_API_KEY: 'test', TAVILY_API_KEY: 'test',
})) process.env[k] ||= v;
