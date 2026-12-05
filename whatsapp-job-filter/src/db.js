// This module handles the connection to the SQLite database (database.db) and creates the tables if they do not exist.
// It replaces the JSON files (seen_messages.json, telegram_sent.json, raw_messages_log_*.jsonl)
// to reduce RAM usage, prevent file corruption, and prepare the data for analysis tools such as Power BI.

const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, '..', 'database.db');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL'); // better performance and higher safety against corruption under frequent writes

db.exec(`
  CREATE TABLE IF NOT EXISTS duplicate_hashes (
    hash TEXT PRIMARY KEY,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS raw_messages (
    id INTEGER PRIMARY KEY,
    raw_text TEXT,
    source TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS telegram_logs (
    id INTEGER PRIMARY KEY,
    decision TEXT,
    excerpt TEXT,
    source TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Performance at scale: create an index on the timestamp column of the two tables that keep growing
  -- and are read frequently (raw_messages, telegram_logs), so that any future query based on
  -- a time range (analysis, reports, Power BI) does not do a full table scan as the tables grow.
  CREATE INDEX IF NOT EXISTS idx_raw_messages_timestamp ON raw_messages (timestamp);
  CREATE INDEX IF NOT EXISTS idx_telegram_logs_timestamp ON telegram_logs (timestamp);
`);

// Migration (25 Oct 2026): message identification columns in raw_messages, now that we rely on the JID instead of the group name.
// Columns are added if missing (ALTER TABLE ADD COLUMN is safe and does not touch old rows, whose values stay NULL).
// The old timestamp is the logging time (UTC); msg_time is the original message time, and upsert_type distinguishes notify (live) from append (catch-up).
const rawCols = new Set(db.prepare('PRAGMA table_info(raw_messages)').all().map((c) => c.name));
for (const [name, type] of [['jid', 'TEXT'], ['msg_id', 'TEXT'], ['sender', 'TEXT'], ['msg_type', 'TEXT'], ['msg_time', 'DATETIME'], ['upsert_type', 'TEXT']]) {
  if (!rawCols.has(name)) db.exec('ALTER TABLE raw_messages ADD COLUMN ' + name + ' ' + type);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_raw_messages_jid ON raw_messages (jid, timestamp)');
db.exec('CREATE INDEX IF NOT EXISTS idx_raw_messages_msg_id ON raw_messages (msg_id)'); // fast lookup by msg_id (undecryptable.js)

// Migration (4 Nov 2026): decision log. The decision is written on the message's own row the moment it is made (see decisionLog.js).
// outcome = the message's result, decided_by = who decided (filter:* or ai:<model>), reason = the reason, alerted = whether a Telegram alert was sent, detail = JSON with per-listing decisions when a message holds more than one listing, decided_at = decision time (UTC).
const rawCols2 = new Set(db.prepare('PRAGMA table_info(raw_messages)').all().map((c) => c.name));
for (const [name, type] of [['outcome', 'TEXT'], ['decided_by', 'TEXT'], ['reason', 'TEXT'], ['alerted', 'INTEGER'], ['detail', 'TEXT'], ['decided_at', 'DATETIME']]) {
  if (!rawCols2.has(name)) db.exec('ALTER TABLE raw_messages ADD COLUMN ' + name + ' ' + type);
}

module.exports = db;
