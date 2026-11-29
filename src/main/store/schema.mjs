// The ClickHouse tables: sessions (one per answer), events (one per pipeline step), pictures, user_notes.
export const DB = 'unpixel';

// Text indexes need ClickHouse 26.2 or later; on older servers the tables are made without them
// and search falls back to plain token matching, which gives the same results more slowly.
const TEXT_INDEX_SINCE = [26, 2];

const tables = (text) => [
  `CREATE TABLE IF NOT EXISTS ${DB}.sessions (
    id           String,
    ts           DateTime64(3, 'UTC'),
    question     String,
    screen_title String,
    answer_text  String,
    topic        LowCardinality(String),
    script_json  String CODEC(ZSTD(3)),
    sources      Array(Tuple(url String, title String)),
    model        LowCardinality(String),
    total_ms     UInt32,
    embedding    Array(Float32)${text ? `,
    INDEX idx_question lower(question) TYPE text(tokenizer = splitByNonAlpha),
    INDEX idx_answer lower(answer_text) TYPE text(tokenizer = splitByNonAlpha)` : ''}
  ) ENGINE = ReplacingMergeTree(ts) ORDER BY id`,
  `CREATE TABLE IF NOT EXISTS ${DB}.events (
    session_id String,
    step       LowCardinality(String),
    partner    LowCardinality(String),
    model      LowCardinality(String),
    started_at DateTime64(3, 'UTC'),
    ms         UInt32,
    status     LowCardinality(String),
    detail     String
  ) ENGINE = MergeTree ORDER BY (session_id, started_at)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.pictures (
    session_id String,
    asset_id   String,
    ts         DateTime64(3, 'UTC'),
    request    String,
    kind       LowCardinality(String),
    svg        String CODEC(ZSTD(3)),
    has_photo  Bool,
    ms         UInt32,
    cached     Bool,
    status     LowCardinality(String)
  ) ENGINE = ReplacingMergeTree(ts) ORDER BY (session_id, asset_id)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.user_notes (
    session_id String,
    ts         DateTime64(3, 'UTC'),
    text       String
  ) ENGINE = ReplacingMergeTree(ts) ORDER BY session_id`,
];

function supportsTextIndex(version) {
  const [major, minor] = String(version).split('.').map(Number);
  return major > TEXT_INDEX_SINCE[0] || (major === TEXT_INDEX_SINCE[0] && minor >= TEXT_INDEX_SINCE[1]);
}

// Idempotent; returns whether the text indexes are in use.
export async function ensureSchema(ch) {
  const [{ v }] = await ch.query('SELECT version() AS v');
  const text = supportsTextIndex(v);
  await ch.query(`CREATE DATABASE IF NOT EXISTS ${DB}`);
  for (const sql of tables(text)) await ch.query(sql);
  return { version: v, textIndex: text };
}
