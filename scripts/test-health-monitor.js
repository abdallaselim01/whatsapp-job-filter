// Test of the automatic health check (healthMonitor.js): an in-memory database and a fake clock, nothing real is touched.
const path = require('path');
const fs = require('fs');
// better-sqlite3 is installed in whatsapp-job-filter\node_modules (not next to scripts); if it is not there (staging folder) we try the normal resolve
const dbModule = path.join(__dirname, '..', 'whatsapp-job-filter', 'node_modules', 'better-sqlite3');
const Database = require(fs.existsSync(dbModule) ? dbModule : 'better-sqlite3');
const { createHealthMonitor } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'healthMonitor.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const MIN = 60 * 1000, H = 60 * MIN;

const db = new Database(':memory:');
db.exec('CREATE TABLE raw_messages (id INTEGER PRIMARY KEY, timestamp TEXT, outcome TEXT, alerted INTEGER)');
const iso = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);
const add = (t, outcome, alerted) => db.prepare('INSERT INTO raw_messages (timestamp, outcome, alerted) VALUES (?,?,?)').run(iso(t), outcome, alerted);

let clock = new Date(2026, 10, 17, 14, 0, 0).getTime(); // 2 PM machine time
let openSince = clock - 5 * H; let free = 50 * 1024 ** 3; const sent = [];
const mon = createHealthMonitor({ db, send: (m) => sent.push(m), getOpenSince: () => openSince, now: () => clock, freeBytes: () => free });
const advance = (ms) => { clock += ms; mon.tick(); };

add(clock - 10 * MIN, 'Accepted', 1); add(clock - 20 * MIN, 'Rejected', 0);
mon.tick();
ok(sent.length === 0, '1) everything is healthy (a message from 10 minutes ago, large disk): no alert');

add(clock - 1 * MIN, 'Unclear', 0); advance(10 * MIN);
ok(sent.length === 1 && sent[0].includes('1 alerts') , '2) an Unclear alert was not sent: one alert');
advance(10 * MIN); advance(10 * MIN);
ok(sent.length === 1, '3) the same problem still exists: not repeated');
db.exec("UPDATE raw_messages SET alerted = 1"); advance(10 * MIN);
add(clock, 'Accepted', 0); advance(10 * MIN);
ok(sent.length === 2, '4) resolved and then came back: another alert');
db.exec("UPDATE raw_messages SET alerted = 1"); advance(10 * MIN);

// silence: WhatsApp connected for 5 hours and the last message from two hours ago, at 2 PM
db.exec('DELETE FROM raw_messages'); add(clock - 2 * H, 'Rejected', 1); sent.length = 0; advance(10 * MIN);
ok(sent.length === 1 && sent[0].includes('no message has been recorded'), '5) silence of more than 90 minutes with the connection up during active hours: alert');
db.exec('DELETE FROM raw_messages'); add(clock, 'Rejected', 1); advance(10 * MIN); sent.length = 0;

const quietCase = (hour, label, open) => {
  const m2 = createHealthMonitor({ db, send: (x) => sent.push(x), getOpenSince: () => open, now: () => clock, hourOf: () => hour, freeBytes: () => free });
  m2.tick(); ok(sent.length === 0, label);
};
db.exec('DELETE FROM raw_messages'); add(clock - 5 * H, 'Rejected', 1);
quietCase(3, '6) the same silence at 3 AM: no alert (outside active hours)', clock - 8 * H);
quietCase(14, '7) WhatsApp came back only 10 minutes ago: no alert (after waking up, for example)', clock - 10 * MIN);
quietCase(14, '8) WhatsApp closed (null): no silence alert (a disconnection has its own monitor)', null);

db.exec('DELETE FROM raw_messages'); add(clock, 'Rejected', 1); free = 1 * 1024 ** 3; const before = sent.length; mon.tick();
ok(sent.length === before + 1 && sent[sent.length - 1].includes('Free disk space') && sent[sent.length - 1].includes('below 2 GB'), '9) the disk is below 2 GB: alert');
free = 50 * 1024 ** 3;

// laptop sleep: a big gap between two checks = the check is skipped
db.exec('DELETE FROM raw_messages'); add(clock, 'Rejected', 1); mon.tick(); // clears the active states
sent.length = 0; clock += 6 * H; mon.tick();
ok(sent.length === 0, '10) a 6-hour gap between two checks (sleep): this check was skipped');
clock += 10 * MIN; mon.tick();
ok(sent.length === 1 && sent[0].includes('no message has been recorded'), '11) the next check works normally');

// database integrity
const bad = { prepare: (sql) => ({ get: () => (/quick_check/.test(sql) ? { quick_check: '*** in database main *** Page 5: btreeInitPage() returned error code 11' } : { n: 0, t: null }) }) };
const sent2 = []; let c2 = new Date(2026, 10, 17, 5, 0, 0).getTime();
const m3 = createHealthMonitor({ db: bad, send: (x) => sent2.push(x), getOpenSince: () => null, now: () => c2, freeBytes: () => free });
m3.tick(); ok(sent2.length === 1 && sent2[0].includes('quick_check'), '12) quick_check returned an error: alert');
c2 += 10 * MIN; m3.tick(); c2 += 10 * MIN; m3.tick();
ok(sent2.length === 1, '13) checked once a day and the alert is not repeated');
const ok3 = createHealthMonitor({ db, send: (x) => sent2.push(x), getOpenSince: () => null, now: () => new Date(2026, 10, 18, 5, 0, 0).getTime(), freeBytes: () => free }); const n0 = sent2.length; ok3.tick();
ok(sent2.length === n0, '14) a healthy database: no alert');

// a check that fails by itself must not stop the rest
const broken = { prepare: (sql) => { if (/COUNT/.test(sql)) throw new Error('boom'); return { get: () => (/quick_check/.test(sql) ? { quick_check: 'ok' } : { t: null }) }; } };
const sent3 = []; const oldErr = console.error; console.error = () => {};
const m4 = createHealthMonitor({ db: broken, send: (x) => sent3.push(x), getOpenSince: () => null, now: () => clock, freeBytes: () => 1024 });
m4.tick(); console.error = oldErr;
ok(sent3.length === 1 && sent3[0].includes('Free disk space'), '15) the alerts check broke: the remaining checks (disk) continued');

console.log(failed === 0 ? 'All tests passed' : `${failed} tests failed`);
process.exit(failed === 0 ? 0 : 1);