// Console log lines with seconds since start.
const start = Date.now();

export function log(...parts) {
  const t = ((Date.now() - start) / 1000).toFixed(2).padStart(7);
  console.log(`[${t}]`, ...parts);
}
