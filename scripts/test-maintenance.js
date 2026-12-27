// Test of maintenanceJobs.js (database backup, WhatsApp session zip backup, decisions export, stats log rotation, duplicate-fingerprint cleanup) on a temporary folder inside the project and a fake clock. No real file is touched.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const app = path.join(__dirname, '..', 'whatsapp-job-filter');
const dbModule = path.join(app, 'node_modules', 'better-sqlite3');
const Database = require(fs.existsSync(dbModule) ? dbModule : 'better-sqlite3');
const { createMaintenance } = require(path.join(app, 'src', 'maintenanceJobs.js'));
const { disposeFiles } = require(path.join(app, 'src', 'logRetention.js'));
const settings = require(path.join(app, 'src', 'settings.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const H = 3600e3;

fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true });
const root = fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 't-maint-'));
const sess = path.join(root, 'whatsapp-job-filter', 'session_baileys');
fs.mkdirSync(sess, { recursive: true });
fs.writeFileSync(path.join(sess, 'creds.json'), '{"me":{"id":"x"}}');
fs.writeFileSync(path.join(sess, 'session-1.json'), '{}');
const db = new Database(path.join(root, 't.db'));
db.exec('CREATE TABLE raw_messages (id INTEGER PRIMARY KEY, timestamp TEXT, jid TEXT, raw_text TEXT, outcome TEXT, decided_by TEXT, reason TEXT, alerted INTEGER, detail TEXT)');
db.exec('CREATE TABLE duplicate_hashes (hash TEXT PRIMARY KEY, timestamp DATETIME)');
const iso = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);
let clock = Date.now();
const add = (t, outcome) => db.prepare('INSERT INTO raw_messages (timestamp,jid,raw_text,outcome,alerted) VALUES (?,?,?,?,1)').run(iso(t), 'g@g.us', 'text ' + t, outcome);
add(clock - 3 * H, 'Rejected'); add(clock - 2 * H, 'Accepted');

const trash = path.join(root, '_trash'); fs.mkdirSync(trash);
const disposed = [];
const dispose = async (paths) => { for (const x of paths) { disposed.push(path.basename(x)); fs.renameSync(x, path.join(trash, path.basename(x))); } return { recycled: paths.length, moved: 0 }; };
const sent = [];
const m = createMaintenance({ root, db, send: (x) => sent.push(x), now: () => clock, dispose });
const list = (d, re) => (fs.existsSync(d) ? fs.readdirSync(d).filter((n) => re.test(n)) : []);
const dbs = () => list(path.join(root, 'backups', 'db'), /^database\.db\.bak_/);
const zips = () => list(path.join(root, 'backups', 'session'), /\.zip$/);
const csvs = () => list(path.join(root, 'audit'), /^decisions_auto_/);
const quiet = async (fn) => { const o = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { await fn(); } finally { [console.log, console.error] = o; } };

(async () => {
  await quiet(() => m.tick());
  ok(dbs().length === 1 && zips().length === 1 && csvs().length === 1 && sent.length === 0, '1) first run (no copies at all): the 3 jobs ran and no alert');
  const chk = new Database(path.join(root, 'backups', 'db', dbs()[0]), { readonly: true });
  ok(chk.prepare('select count(*) n from raw_messages').get().n === 2 && chk.pragma('quick_check', { simple: true }) === 'ok', '2) the database copy is healthy (quick_check ok) and has the two rows');
  chk.close();
  const z = execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-tf', path.join(root, 'backups', 'session', zips()[0])]).toString();
  ok(/creds\.json/.test(z) && /session-1\.json/.test(z), '3) the session zip has creds.json and the session files');
  const csv1 = fs.readFileSync(path.join(root, 'audit', csvs()[0]), 'utf8');
  ok(csv1.includes('Rejected') && csv1.includes('Accepted'), '4) the decisions export has the two rows');

  await quiet(() => m.tick());
  ok(dbs().length === 1 && zips().length === 1 && csvs().length === 1, '5) same hour: no new copies');

  clock += 25 * H; add(clock - 20 * 60e3, 'Unclear');
  await quiet(() => m.tick());
  ok(dbs().length === 2 && zips().length === 2 && csvs().length === 2, '6) after 25 hours (a laptop that was off, for example): the 3 were made (catch-up)');
  const [a, b] = csvs().sort();
  const chainOk = a.match(/_to_(.+)\.csv$/)[1] === b.match(/^decisions_auto_(.+?)_to_/)[1];
  ok(chainOk, '7) the second export window starts exactly at the end of the first (no gap and no overlap)');

  // Retention: 8 old copies + the two real ones, maintenance.dbBackup.keep for the database
  const dbDir = path.join(root, 'backups', 'db');
  for (let i = 1; i <= 8; i++) { const f = path.join(dbDir, `database.db.bak_2026-10-0${i}_0900`); fs.writeFileSync(f, 'x'); const t = new Date(2026, 9, i); fs.utimesSync(f, t, t); }
  const real = dbs().filter((n) => !n.includes('2026-10-')).sort();
  for (const n of real) { const t = new Date(clock - 100 * H); fs.utimesSync(path.join(dbDir, n), t, t); }
  clock += 25 * H;
  disposed.length = 0; await quiet(() => m.tick());
  const keepDb = settings.get('maintenance.dbBackup.keep');
  ok(dbs().length === keepDb && disposed.filter((x) => x.startsWith('database')).length === 11 - keepDb && disposed.includes('database.db.bak_2026-10-01_0900'), `8) keeping the last ${keepDb}: the oldest (${11 - keepDb} of 11) were removed, oldest name first`);

  // failure then recovery
  fs.renameSync(path.join(sess, 'creds.json'), path.join(root, 'creds.hidden'));
  clock += 25 * H; sent.length = 0; disposed.length = 0; const zipsBefore = zips().length;
  await quiet(() => m.tick());
  ok(sent.length === 1 && sent[0].includes('WhatsApp session backup') && sent[0].includes('creds.json'), '9) the session without creds.json: one alert with the reason');
  ok(disposed.filter((x) => x.endsWith('.zip')).length === 2 && zips().length === zipsBefore, '10) the failed archive was removed (both attempts) and not counted as a copy');
  clock += 1 * H; await quiet(() => m.tick());
  ok(sent.length === 1, '11) the same failure in the next check: the alert is not repeated');
  fs.renameSync(path.join(root, 'creds.hidden'), path.join(sess, 'creds.json'));
  clock += 1 * H; await quiet(() => m.tick());
  ok(zips().length === 3 && sent.length === 1, '12) creds.json came back: the copy was made without a new alert');
  fs.renameSync(path.join(sess, 'creds.json'), path.join(root, 'creds.hidden'));
  clock += 25 * H; await quiet(() => m.tick());
  ok(sent.length === 2, '13) another failure after recovery: a new alert');

  // ---- stats log rotation ----
  fs.renameSync(path.join(root, 'creds.hidden'), path.join(sess, 'creds.json'));
  clock += 25 * H; await quiet(() => m.tick());
  const statsFile = path.join(root, 'whatsapp-job-filter', 'stats_log.jsonl');
  const rotateBytes = settings.get('maintenance.statsLog.rotateBytes'); const keepTail = settings.get('maintenance.statsLog.keepTailBytes'); const keepRot = settings.get('maintenance.statsLog.keep');
  const appDir = path.join(root, 'whatsapp-job-filter');
  const rots = () => list(appDir, /^stats_log\.jsonl\.\d{8}-\d{6}$/).sort();
  const line = (i) => JSON.stringify({ timestamp: new Date(clock).toISOString(), bucket: 'x', n: i, pad: 'y'.repeat(40) }) + '\n';
  let seq = 0; const fill = (target) => { const parts = []; let bytes = 0; while (bytes < target) { const l = line(seq++); parts.push(l); bytes += Buffer.byteLength(l); } fs.appendFileSync(statsFile, parts.join('')); };
  const parses = (l) => { try { JSON.parse(l); return true; } catch (_) { return false; } };
  sent.length = 0; disposed.length = 0;
  fill(rotateBytes - 5000);
  clock += 1 * H; await quiet(() => m.tick());
  ok(rots().length === 0 && fs.statSync(statsFile).size < rotateBytes && sent.length === 0, '14) the stats log is under the limit: not rotated');
  fill(10000);
  const sizeBefore = fs.statSync(statsFile).size; const linesBefore = fs.readFileSync(statsFile, 'utf8').trimEnd().split('\n');
  clock += 1 * H; await quiet(() => m.tick());
  const live = fs.readFileSync(statsFile, 'utf8'); const liveLines = live.trimEnd().split('\n');
  ok(rots().length === 1 && fs.statSync(path.join(appDir, rots()[0])).size === sizeBefore, '15) over the limit: rotated and the rotated copy is complete with the same size (no loss)');
  ok(Buffer.byteLength(live) > 0 && Buffer.byteLength(live) <= keepTail && liveLines.every(parses), '16) the live file has only the tail (<= keepTailBytes) and every line is complete JSON (no cut line)');
  ok(linesBefore.slice(-liveLines.length).join('\n') === liveLines.join('\n'), '17) the remaining tail is exactly the last lines of the old file (the heartbeat window is intact)');
  fs.appendFileSync(statsFile, JSON.stringify({ bucket: 'after_rotation' }) + '\n');
  ok(fs.readFileSync(statsFile, 'utf8').includes('after_rotation') && !fs.readFileSync(path.join(appDir, rots()[0]), 'utf8').includes('after_rotation'), '18) writing after the rotation goes to the new live file');
  for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(appDir, `stats_log.jsonl.20200101-00000${i}`), 'x');
  fill(rotateBytes); disposed.length = 0;
  clock += 1 * H; await quiet(() => m.tick());
  const statsDisposed = disposed.filter((x) => x.startsWith('stats_log.jsonl.'));
  ok(rots().length === keepRot && statsDisposed.length === 7 - keepRot && statsDisposed.every((x) => x.startsWith('stats_log.jsonl.2020')), `19) keeping the last ${keepRot} rotated copies: only the oldest were removed (${7 - keepRot} of 7)`);
  const badCfg = JSON.parse(fs.readFileSync(path.join(app, 'settings.json'), 'utf8')); badCfg.maintenance.statsLog.keepTailBytes = badCfg.maintenance.statsLog.rotateBytes;
  let rejected = false; try { settings.validate(badCfg); } catch (_) { rejected = true; }
  ok(rejected, '20) a keepTailBytes >= rotateBytes setting (endless rotation every hour) is rejected');
  ok(sent.length === 0, '21) no false alert during the stats rotation');

  // ---- duplicate-fingerprint cleanup ----
  clock += 25 * H;
  const keepDays = settings.get('maintenance.dupHashes.keepDays');
  const cut = new Date(clock); cut.setHours(0, 0, 0, 0); cut.setDate(cut.getDate() - keepDays);
  const putHash = (h, t) => db.prepare('INSERT INTO duplicate_hashes (hash, timestamp) VALUES (?, ?)').run(h, iso(t));
  putHash('old', cut.getTime() - H); putHash('edge', cut.getTime() + H); putHash('today', clock);
  await quiet(() => m.tick());
  const left = db.prepare('SELECT hash FROM duplicate_hashes ORDER BY hash').all().map((x) => x.hash);
  ok(left.join(',') === 'edge,today', '22) duplicate fingerprints: those older than (start of day - keepDays) were deleted and the rest (even the fingerprint of today) are intact');  db.close();
  const r = await disposeFiles([root]);
  console.log(`(temporary test folder: ${r.recycled} to the Recycle Bin, ${r.moved} moved to _old_rotations)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });