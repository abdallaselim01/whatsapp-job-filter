// Exports the decision log (raw_messages) to CSV for review. Read-only. Used by scripts\export-decisions.js (manual) and maintenanceJobs.js (automatic, daily).
const fs = require('fs');
const path = require('path');

const { TIMEZONE } = require('./timezone');

const fmtLocal = (d) => d.toLocaleString('sv-SE', { timeZone: TIMEZONE }).slice(0, 19);
const utcStr = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

// Converts a local time "YYYY-MM-DD HH:MM" (in TIMEZONE) to a Date: tries every UTC offset, nearest to the current one first, and keeps the one that round-trips
function localToUtc(s) {
  const base = s.replace('T', ' ').slice(0, 16);
  const wall = Date.parse(base.replace(' ', 'T') + ':00Z');
  const now = new Date();
  const cur = Math.round((Date.parse(fmtLocal(now).replace(' ', 'T') + 'Z') - now.getTime()) / 1800e3) / 2;
  const offs = [];
  for (let o = -12; o <= 14; o += 0.5) offs.push(o);
  offs.sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
  for (const off of offs) {
    const u = new Date(wall - off * 3600e3);
    if (fmtLocal(u).slice(0, 16) === base) return u;
  }
  return new Date(wall - cur * 3600e3);
}

const esc = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

function loadGroupNames(groupFile) {
  const names = {};
  try {
    if (groupFile && fs.existsSync(groupFile)) {
      const j = JSON.parse(fs.readFileSync(groupFile, 'utf8'));
      for (const [k, v] of Object.entries(j.groups || j)) if (k) names[k] = (v && (v.name || v.subject)) || '';
    }
  } catch (_) { /* group names are optional */ }
  return names;
}

// from/to: Date (to is optional). outFile: CSV path. nowMs: used to determine pending/NO_DECISION.
function exportDecisions({ db, from, to = null, outFile, groupFile, nowMs = Date.now() }) {
  const fromUtc = utcStr(from);
  const toUtc = to ? utcStr(to) : '9999-12-31 00:00:00';
  const journalStart = db.prepare('select min(id) id from raw_messages where outcome is not null').get().id;
  const rows = db.prepare(
    `select id, timestamp, jid, raw_text, outcome, decided_by, reason, alerted, detail
     from raw_messages where timestamp >= ? and timestamp < ? order by id`
  ).all(fromUtc, toUtc);
  const groupNames = loadGroupNames(groupFile);

  const counts = {};
  const out = ['id,time_local,group,jid,text,outcome,decided_by,reason,alerted,detail'];
  for (const r of rows) {
    let outcome = r.outcome;
    if (!outcome) {
      if (journalStart === null || r.id < journalStart) outcome = 'BEFORE_JOURNAL';
      else {
        const ageMin = (nowMs - Date.parse(r.timestamp.replace(' ', 'T') + 'Z')) / 60000;
        outcome = ageMin > 10 ? 'NO_DECISION' : 'pending';
      }
    }
    if (outcome === 'link') continue;
    counts[outcome] = (counts[outcome] || 0) + 1;
    const t = fmtLocal(new Date(Date.parse(r.timestamp.replace(' ', 'T') + 'Z')));
    out.push([r.id, t, groupNames[r.jid] || '', r.jid, r.raw_text, outcome, r.decided_by, r.reason, r.alerted, r.detail].map(esc).join(','));
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, '\ufeff' + out.join('\r\n') + '\r\n', 'utf8');
  return { file: outFile, rows: out.length - 1, counts, fromUtc };
}

module.exports = { exportDecisions, localToUtc, fmtLocal };