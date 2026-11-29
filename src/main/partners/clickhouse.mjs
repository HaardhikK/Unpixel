// ClickHouse HTTP client with bound query parameters.
import { readText, withTimeout } from './http.mjs';

const QUERY_MS = 15_000;
const PING_MS = 4_000;
const MAX_BYTES = 32 * 1024 * 1024;

// Scalar parameters are read in the escaped text format, arrays as literals of quoted strings.
const escapeText = (s) => String(s).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const quote = (s) => `'${escapeText(s).replace(/'/g, "\\'")}'`;

function encodeParam(value) {
  if (Array.isArray(value)) return `[${value.map((v) => (typeof v === 'number' ? String(v) : quote(v))).join(',')}]`;
  return escapeText(value);
}

function failure(status, text) {
  const line = String(text).trim().split('\n').find((l) => /DB::Exception|Code: \d+/.test(l)) ?? String(text).trim();
  return new Error(`clickhouse ${status}: ${line.slice(0, 300)}`);
}

// A client for the HTTP interface; every value travels as a `param_*`, never inside the SQL text.
export function createClickHouse({ url, user = 'default', password = '' } = {}) {
  const configured = Boolean(url && password);
  const headers = { 'X-ClickHouse-User': user, 'X-ClickHouse-Key': password };

  async function post(search, body, { signal, timeoutMs = QUERY_MS } = {}) {
    if (!configured) throw new Error('clickhouse not configured');
    const u = new URL(url);
    u.searchParams.set('wait_end_of_query', '1');
    u.searchParams.set('output_format_json_quote_64bit_integers', '0');
    for (const [k, v] of Object.entries(search)) u.searchParams.set(k, v);
    const res = await fetch(u, { method: 'POST', headers, body, signal: withTimeout(signal, timeoutMs) });
    const text = await readText(res, MAX_BYTES);
    if (!res.ok || res.headers.get('x-clickhouse-exception-code')) throw failure(res.status, text);
    return text;
  }

  async function query(sql, { params = {}, format = 'JSONEachRow', signal } = {}) {
    const search = { default_format: format };
    for (const [k, v] of Object.entries(params)) search[`param_${k}`] = encodeParam(v);
    const text = await post(search, sql, { signal });
    if (format !== 'JSONEachRow') return text;
    const rows = text.trim() ? text.trim().split('\n').map((line) => JSON.parse(line)) : [];
    const broken = rows.find((r) => r && typeof r.exception === 'string');
    if (broken) throw failure(200, broken.exception);
    return rows;
  }

  async function insert(table, rows, { signal } = {}) {
    if (!/^[a-z_][a-z0-9_.]*$/i.test(table)) throw new Error(`clickhouse: bad table name ${table}`);
    if (!rows.length) return;
    await post({
      query: `INSERT INTO ${table} FORMAT JSONEachRow`,
      async_insert: '1',
      wait_for_async_insert: '1',
      date_time_input_format: 'best_effort',
    }, rows.map((r) => JSON.stringify(r)).join('\n'), { signal });
  }

  async function ping() {
    if (!configured) return false;
    try {
      const res = await fetch(new URL('/ping', url), { signal: AbortSignal.timeout(PING_MS) });
      return res.ok && (await res.text()).startsWith('Ok');
    } catch {
      return false;
    }
  }

  return { configured, query, insert, ping };
}
