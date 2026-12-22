// This module saves a record of every evaluated ad (Accepted/Rejected/Unclear) in a CSV file
// so you have a complete archive you can go back to and review later in Excel/Google Sheets
// (note: the decision value written in the CSV was changed from Arabic to English on 31 Jul 2026 - old rows before that date stay Arabic and new ones are English - this file is not read programmatically, so there is no functional effect)

const fs = require('fs');
const path = require('path');

const LOG_PATH = path.join(__dirname, '..', 'job_log.csv');

function ensureHeader() {
  if (!fs.existsSync(LOG_PATH)) {
    const header = 'Date,Group,Decision,Reason,Job title,Ad text,Evaluating model\n';
    fs.writeFileSync(LOG_PATH, '\uFEFF' + header, 'utf-8'); // BOM so it opens correctly in Excel with Arabic text
  }
}

function escapeCsv(value) {
  if (value == null) return '';
  const str = String(value).replace(/"/g, '""').replace(/\n/g, ' ');
  return `"${str}"`;
}

function logJobPost({ groupName, decision, reason, jobTitle, originalText, answeredBy }) {
  ensureHeader();
  const row = [
    new Date().toLocaleString(require('./timezone').LOG_LOCALE),
    groupName,
    decision,
    reason,
    jobTitle || '',
    originalText,
    answeredBy || 'not recorded',
  ]
    .map(escapeCsv)
    .join(',');
  fs.appendFileSync(LOG_PATH, row + '\n', 'utf-8');
}

module.exports = { logJobPost };
