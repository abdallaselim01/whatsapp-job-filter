'use strict';

// Duplicate-prevention logic (separate from the real database so it can be tested on an in-memory database).
//
// Rule (19 Oct 2026): an ad counts as a duplicate if the same fingerprint was recorded **today** (calendar day in the machine's local time).
// If it was last seen on an earlier day, it is treated as a new ad: it is evaluated and a normal alert is sent if accepted.
// (An advertiser may repost the same ad on another day after nobody responded to it.)
//
// Ad fingerprint = the text exactly as is, with no normalization or canonicalization (deliberate design decision).
// Any difference, even a single character (space, punctuation mark, phone number, hamza...), = a different ad.
// Reason: tolerating a duplicate ad is acceptable; missing an ad because it was wrongly counted as a duplicate is not.
const crypto = require('crypto');

function hashText(text) {
  return crypto.createHash('sha256').update(text ? String(text) : '').digest('hex');
}

// Same format as SQLite's CURRENT_TIMESTAMP (UTC): 'YYYY-MM-DD HH:MM:SS', so text comparison stays correct with old fingerprints.
function toSqlUtc(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

// Start of the current day (midnight local time) in UTC format. It depends on the machine clock and timezone, so it handles daylight saving changes correctly.
function localDayStartSql(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return toSqlUtc(d.getTime());
}

function createDedupe(db, nowFn = () => Date.now()) {
  const isDupStmt = db.prepare('SELECT 1 FROM duplicate_hashes WHERE hash = ? AND timestamp >= ?');
  // UPSERT: we must refresh the time of an existing fingerprint (INSERT OR IGNORE kept the old time, so an ad that came back today
  // and was then repeated in another group today would have been delivered twice because its recorded time was still an old day).
  const upsertStmt = db.prepare('INSERT INTO duplicate_hashes (hash, timestamp) VALUES (?, ?) ON CONFLICT(hash) DO UPDATE SET timestamp = excluded.timestamp');
  const deleteStmt = db.prepare('DELETE FROM duplicate_hashes WHERE hash = ?');

  // returns true if this ad was already seen today (so we ignore it)
  function isDuplicate(text) {
    if (!text) return false;
    return !!isDupStmt.get(hashText(text), localDayStartSql(nowFn()));
  }
  // records the ad as "seen today" so it is not repeated today
  function markAsSeen(text) {
    if (!text) return;
    upsertStmt.run(hashText(text), toSqlUtc(nowFn()));
  }
  // un-records the message as "seen" if evaluation failed technically (so it is retried)
  function unmarkAsSeen(text) {
    if (!text) return;
    deleteStmt.run(hashText(text));
  }
  return { isDuplicate, markAsSeen, unmarkAsSeen };
}

module.exports = { createDedupe, toSqlUtc };