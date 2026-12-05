// System performance measurement module - records every important event (final decision, intervention of any layer) in a separate file
// Goal: to be able to measure each layer's performance with numbers after a while, instead of judging by feel

const fs = require('fs');
const path = require('path');

const STATS_PATH = path.join(__dirname, '..', 'stats_log.jsonl');

// bucket: the event name (such as "structural_exclusion", "gender_sanity_override", "final_decision"...)
// details: any extra data we want to record (no maximum, but keep it brief)
function logStatEvent(bucket, details = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    bucket,
    ...details,
  };
  try {
    fs.appendFileSync(STATS_PATH, JSON.stringify(entry) + '\n', 'utf-8');
  } catch (err) {
    console.error('⚠️  Error recording the stats event:', err.message);
  }
}

module.exports = { logStatEvent };
