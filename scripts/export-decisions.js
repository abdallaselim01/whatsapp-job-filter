// export-decisions.js - exports the decision log (raw_messages) to CSV for manual review. Read-only. (The automatic daily export in maintenanceJobs.js uses the same logic from decisionsExport.js)
// Usage: node scripts\export-decisions.js --from "2026-11-05 14:00" [--to "2026-11-06 14:00"]
// The input time is in REPORT_TIMEZONE (default: the machine's time zone). Output: audit\decisions_<from>.csv
const path = require('path');
const root = path.resolve(__dirname, '..');
const Database = require(path.join(root, 'whatsapp-job-filter', 'node_modules', 'better-sqlite3'));
const { exportDecisions, localToUtc } = require(path.join(root, 'whatsapp-job-filter', 'src', 'decisionsExport.js'));

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 ? process.argv[i + 1] : null;
}
const fromArg = arg('from');
if (!fromArg || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(fromArg)) {
  console.error('Usage: node scripts\\export-decisions.js --from "YYYY-MM-DD HH:MM" [--to "YYYY-MM-DD HH:MM"]');
  process.exit(1);
}
const toArg = arg('to');
const name = 'decisions_' + fromArg.replace(/[: ]/g, (c) => (c === ':' ? '' : '_')).replace('T', '_') + '.csv';

const db = new Database(path.join(root, 'whatsapp-job-filter', 'database.db'), { readonly: true });
const res = exportDecisions({
  db,
  from: localToUtc(fromArg),
  to: toArg ? localToUtc(toArg) : null,
  outFile: path.join(root, 'audit', name),
  groupFile: path.join(root, 'whatsapp-job-filter', 'group_registry.json'),
});
console.log('File:', res.file);
console.log('Rows:', res.rows, '(from', res.fromUtc, 'UTC)');
for (const [k, v] of Object.entries(res.counts).sort((a, b) => b[1] - a[1])) console.log(' ', k.padEnd(16), v);