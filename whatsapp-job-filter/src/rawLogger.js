// This module records every text message that arrives from the monitored groups and channels "raw" in the SQLite database (database.db)
// with no filtering - the goal is to make sure the system really receives every message that is posted
// and to be able to review them later if the system is in doubt, or analyze them with tools such as Power BI
//
// Columns: raw_text, source (group name at message time), jid (stable group/channel identifier), msg_id, sender,
// msg_type, msg_time (original message time, UTC), upsert_type (notify/append), and timestamp (logging time, UTC).

const db = require('./db');

const insertRawStmt = db.prepare(
  'INSERT INTO raw_messages (raw_text, source, jid, msg_id, sender, msg_type, msg_time, upsert_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
);

// Original message time in SQLite UTC format (YYYY-MM-DD HH:MM:SS). Accepts seconds or milliseconds, and returns null if it is not a number.
function toSqlUtc(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n > 1e11 ? n : n * 1000;
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

// returns the message row id in raw_messages (or null if logging failed) so the decision is recorded on the same row (decisionLog.js).
function logRawMessage({ groupName, jid, msgId, senderId, msgType, timestamp, upsertType, text }) {
  try {
    const info = insertRawStmt.run(
      text || '',
      groupName,
      jid || null,
      msgId || null,
      senderId || null,
      msgType || null,
      toSqlUtc(timestamp),
      upsertType || null
    );
    return Number(info.lastInsertRowid);
  } catch (err) {
    console.error('⚠️  Error recording the raw log:', err.message);
    return null;
  }
}

module.exports = { logRawMessage, toSqlUtc };