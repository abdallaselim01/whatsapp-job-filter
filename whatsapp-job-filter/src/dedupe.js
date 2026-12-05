// This module prevents the same ad from being sent more than once **on the same day** (if it was posted in several groups or repeated).
// If the same ad comes back on another day it is treated as a new ad (rule adopted on 19 Oct 2026).
// All the logic is in dedupeCore.js (testable); here we only connect it to the real SQLite database (the duplicate_hashes table).

const db = require('./db');
const { createDedupe } = require('./dedupeCore');

const { isDuplicate, markAsSeen, unmarkAsSeen } = createDedupe(db);

module.exports = { isDuplicate, markAsSeen, unmarkAsSeen };