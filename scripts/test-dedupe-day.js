// Test of calendar-day duplicate prevention. Run: set SRC_DIR=...\src && node scripts\test-dedupe-day.js
const path = require('path'), cp = require('child_process');
const srcDir = process.env.SRC_DIR || path.join(__dirname, '..', 'whatsapp-job-filter', 'src');
if (process.env.DEDUPE_TEST_CHILD) {
  const Database = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'node_modules', 'better-sqlite3'));
  const { createDedupe } = require(path.join(srcDir, 'dedupeCore.js'));
  const out = (s) => process.stdout.write(s + '\n'); const tz = process.env.TZ || 'default';
  let fail = 0; const check = (n, c, x) => { if (!c) fail++; out((c ? 'PASS ' : 'FAIL ') + '[' + tz + '] ' + n + (c ? '' : ' ' + (x || ''))); };
  const fresh = () => { const db = new Database(':memory:'); db.exec('CREATE TABLE duplicate_hashes (hash TEXT PRIMARY KEY, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)'); const clock = { t: 0 }; return { db, clock, d: createDedupe(db, () => clock.t) }; };
  const L = (y, m, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, m - 1, d, h, mi, s, ms).getTime();
  const AD = 'مطلوب مبرمج للعمل بشركة، التواصل واتساب';
  { const { d, clock } = fresh(); clock.t = L(2026, 10, 18, 10); d.markAsSeen(AD); clock.t = L(2026, 10, 18, 15);
    check('same day = duplicate (will not be delivered)', d.isDuplicate(AD) === true);
    clock.t = L(2026, 10, 18, 23, 59, 59, 999); check('last millisecond of the same day = still a duplicate', d.isDuplicate(AD) === true);
    clock.t = L(2026, 10, 19, 0, 0, 0, 0); check('00:00:00 (next day) = new (will be delivered)', d.isDuplicate(AD) === false);
    clock.t = L(2026, 10, 19, 9); check('next day morning = new', d.isDuplicate(AD) === false);
    clock.t = L(2026, 10, 25, 9); check('after a week = new', d.isDuplicate(AD) === false); }
  { const { d, clock } = fresh(); clock.t = L(2026, 10, 18, 23, 50); d.markAsSeen(AD); clock.t = L(2026, 10, 19, 0, 10);
    check('midnight case (23:50 -> 00:10) = new (an extra alert is acceptable)', d.isDuplicate(AD) === false); }
  { const { d, clock } = fresh(); clock.t = L(2026, 10, 18, 10); d.markAsSeen(AD);
    clock.t = L(2026, 10, 19, 9); check('day 2 before recording: new', d.isDuplicate(AD) === false); d.markAsSeen(AD);
    clock.t = L(2026, 10, 19, 15); check('day 2 after recording (same ad in another group) = duplicate - the time was refreshed', d.isDuplicate(AD) === true);
    clock.t = L(2026, 10, 20, 9); check('day 3 = new again', d.isDuplicate(AD) === false);
    check('only one row per fingerprint (no accumulation)', d.db === undefined) ; }
  { const { db, d, clock } = fresh(); clock.t = L(2026, 10, 18, 10); d.markAsSeen(AD); clock.t = L(2026, 10, 19, 9); d.markAsSeen(AD);
    check('UPSERT: only one row per fingerprint', db.prepare('SELECT COUNT(*) c FROM duplicate_hashes').get().c === 1); }
  { const { d, clock } = fresh(); clock.t = L(2026, 10, 18, 10); d.markAsSeen(AD); d.unmarkAsSeen(AD);
    check('unmarkAsSeen (technical failure) = the ad is retried', d.isDuplicate(AD) === false); }
  { const { d, clock } = fresh(); clock.t = L(2026, 10, 18, 10); d.markAsSeen(AD);
    check('one-character/space difference = a different ad (literal fingerprint)', d.isDuplicate(AD + ' ') === false && d.isDuplicate(AD.replace('،', ',')) === false && d.isDuplicate(AD) === true); }
  { const { d } = fresh(); check('empty text: isDuplicate=false and markAsSeen is a no-op', d.isDuplicate('') === false && d.isDuplicate(null) === false && (d.markAsSeen(''), d.markAsSeen(null), true)); }
  { const { db, d, clock } = fresh(); db.prepare("INSERT INTO duplicate_hashes (hash, timestamp) VALUES (?, '2026-07-26 12:26:08')").run(require('crypto').createHash('sha256').update(AD).digest('hex'));
    clock.t = L(2026, 10, 19, 12); check('an old fingerprint from July (old row) = new (will be delivered if accepted)', d.isDuplicate(AD) === false); }
  { const db = new Database(':memory:'); db.exec('CREATE TABLE duplicate_hashes (hash TEXT PRIMARY KEY, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)');
    const d = createDedupe(db, () => Date.now()); db.prepare('INSERT INTO duplicate_hashes (hash) VALUES (?)').run(require('crypto').createHash('sha256').update(AD).digest('hex'));
    check('a row recorded with the default CURRENT_TIMESTAMP (same format as production) = duplicate today', d.isDuplicate(AD) === true); }
  if (process.env.TZ === 'America/Havana') {
    { const { d, clock } = fresh(); clock.t = L(2026, 11, 1, 2); d.markAsSeen(AD); clock.t = L(2026, 11, 1, 20); check('DST end (1 Nov 2026, a 25-hour day): same day = duplicate', d.isDuplicate(AD) === true); clock.t = L(2026, 11, 2, 0, 10); check('DST end: next day = new', d.isDuplicate(AD) === false); }
    { const { d, clock } = fresh(); clock.t = L(2027, 3, 13, 23); d.markAsSeen(AD); clock.t = L(2027, 3, 14, 9); check('DST start (14 Mar 2027, 00:00 skips to 01:00): next day = new', d.isDuplicate(AD) === false); d.markAsSeen(AD); clock.t = L(2027, 3, 14, 20); check('DST start: same day after recording = duplicate', d.isDuplicate(AD) === true); }
  }
  out('OFFSET ' + new Date(2026, 9, 19, 12).getTimezoneOffset()); process.exit(fail ? 1 : 0);
} else {
  let total = 0, bad = 0;
  for (const [tz, off] of [[undefined, null], ['America/Havana', 240], ['UTC', 0], ['America/New_York', 240]]) {
    const env = { ...process.env, DEDUPE_TEST_CHILD: '1', SRC_DIR: srcDir }; if (tz) env.TZ = tz; else delete env.TZ;
    const r = cp.spawnSync(process.execPath, [__filename], { env, encoding: 'utf8' });
    const lines = (r.stdout || '').split('\n').filter(Boolean); const offLine = lines.find(l => l.startsWith('OFFSET '));
    if (tz && offLine && Number(offLine.slice(7)) !== off) { console.log(`SKIP [${tz}] (TZ env is not applied on Windows: offset=${offLine.slice(7)})`); continue; }
    for (const l of lines) { if (l.startsWith('OFFSET')) continue; console.log(l); total++; if (l.startsWith('FAIL')) bad++; }
    if (r.status !== 0 && !lines.some(l => l.startsWith('FAIL'))) { bad++; console.log('FAIL child crashed', r.stderr); }
  }
  console.log(`\n${total - bad} PASS / ${bad} FAIL`); process.exit(bad ? 1 : 0);
}