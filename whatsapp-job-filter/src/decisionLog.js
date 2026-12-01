// Records the system's decision on the message's own row in raw_messages at the moment the decision is made (by a filter or by the AI).
// Main values for outcome: short | link | prefilter | duplicate | ai_not_job | Accepted | Unclear | Rejected | technical_failure | error
// A row whose outcome is still NULL after a few minutes means the message was never decided on (lost in a restart or crash); it shows up in the export as NO_DECISION.
const db = require('./db');

const stmt = db.prepare(
  'UPDATE raw_messages SET outcome = ?, decided_by = ?, reason = ?, alerted = ?, detail = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ?'
);

function setOutcome(rawId, { outcome, by, reason, alerted, detail } = {}) {
  if (!rawId) return;
  try {
    stmt.run(
      outcome || null,
      by || null,
      reason ? String(reason).slice(0, 500) : null,
      alerted ? 1 : 0,
      detail ? JSON.stringify(detail).slice(0, 8000) : null,
      rawId
    );
  } catch (err) {
    console.error('⚠️  Error recording the message decision:', err.message);
  }
}

// If an error occurs before any decision is recorded for the message, we mark it error (without overwriting a decision that was actually recorded).
function markErrorIfUndecided(rawId, message) {
  if (!rawId) return;
  try {
    db.prepare("UPDATE raw_messages SET outcome = 'error', decided_by = 'system', reason = ?, alerted = 0, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND outcome IS NULL")
      .run(String(message || '').slice(0, 500), rawId);
  } catch (err) {
    console.error('⚠️  Error recording the message decision:', err.message);
  }
}

module.exports = { setOutcome, markErrorIfUndecided };