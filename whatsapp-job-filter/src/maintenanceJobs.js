// Automatic maintenance inside the server in a "catch-up" style: every hour it checks the age of the last copy, and if it is older than the limit (settings.json -> maintenance.*) it runs now.
// This fixes the root cause of missed backups when the laptop is off/asleep at the scheduled time (a task scheduled at a fixed time misses that day).
// 3 jobs: database backup (backups\db), WhatsApp session backup (backups\session, zip), daily decisions export for review (audit\decisions_auto_*.csv).
// and two cleanup jobs so that growing files do not grow without limit: size-based rotation of stats_log.jsonl (keeping its tail for the heartbeat), and deleting duplicate_hashes fingerprints older than maintenance.dupHashes.keepDays.
// Any failure = one Telegram alert until the job succeeds again. Old files go to the Recycle Bin (no permanent delete).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const settings = require('./settings');
const { disposeFiles, oldRotations } = require('./logRetention');
const { exportDecisions, localToUtc, fmtLocal } = require('./decisionsExport');
const { toSqlUtc } = require('./dedupeCore');

const H = 3600e3;
const pad = (n) => String(n).padStart(2, '0');
const localStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
const reportStamp = (d) => fmtLocal(d).slice(0, 16).replace(' ', '_').replace(':', '');
const rotationStamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

const DB_RE = /^database\.db\.bak_\d{4}-\d\d-\d\d_\d{4}$/;
const SESSION_RE = /^session_baileys_\d{4}-\d\d-\d\d_\d{4}\.zip$/;
const DECISIONS_RE = /^decisions_auto_\d{4}-\d\d-\d\d_\d{4}_to_(\d{4}-\d\d-\d\d)_(\d\d)(\d\d)\.csv$/;

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: settings.get('maintenance.jobTimeoutMs'), maxBuffer: settings.get('maintenance.jobMaxBufferBytes') }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(file)} failed: ${(stderr || err.message).toString().trim().slice(0, 200)}`));
      else resolve(stdout.toString());
    });
  });
}

function listMatching(dir, re) {
  try { return fs.readdirSync(dir).filter((n) => re.test(n)).sort(); } catch (_) { return []; }
}

function newestMtime(dir, re) {
  let best = null;
  for (const n of listMatching(dir, re)) {
    const m = fs.statSync(path.join(dir, n)).mtimeMs;
    if (best === null || m > best) best = m;
  }
  return best;
}

function createMaintenance({
  root, db, send,
  now = Date.now,
  sessionDir = path.join(root, 'whatsapp-job-filter', 'session_baileys'),
  statsFile = path.join(root, 'whatsapp-job-filter', 'stats_log.jsonl'),
  tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
  dispose = disposeFiles,
}) {
  const dbDir = path.join(root, 'backups', 'db');
  const sessionBackupDir = path.join(root, 'backups', 'session');
  const auditDir = path.join(root, 'audit');
  const groupFile = path.join(root, 'whatsapp-job-filter', 'group_registry.json');
  const active = new Set();
  let running = false;
  let timer = null;
  let lastDupPrune = null;

  const lastDecisionsTo = () => {
    const names = listMatching(auditDir, DECISIONS_RE);
    if (names.length === 0) return null;
    const m = DECISIONS_RE.exec(names[names.length - 1]);
    return localToUtc(`${m[1]} ${m[2]}:${m[3]}`);
  };

  const jobs = [
    {
      name: 'dbBackup', label: 'Database backup', dir: dbDir, re: DB_RE,
      isDue: () => { const last = newestMtime(dbDir, DB_RE); return last === null || now() - last >= settings.get('maintenance.dbBackup.maxAgeHours') * H; },
      async run() {
        fs.mkdirSync(dbDir, { recursive: true });
        const dest = path.join(dbDir, `database.db.bak_${localStamp(new Date(now()))}`);
        await db.backup(dest);
        const Database = require('better-sqlite3');
        const chk = new Database(dest);
        let result, n;
        try {
          chk.pragma('journal_mode = DELETE');
          result = chk.pragma('quick_check', { simple: true });
          n = chk.prepare('select count(*) n from raw_messages').get().n;
        } finally { chk.close(); }
        if (result !== 'ok') { fs.renameSync(dest, dest + '.CORRUPT'); throw new Error(`quick_check=${result}`); }
        return `OK ${path.basename(dest)} bytes=${fs.statSync(dest).size} raw_messages=${n}`;
      },
    },
    {
      name: 'sessionBackup', label: 'WhatsApp session backup', dir: sessionBackupDir, re: SESSION_RE,
      isDue: () => { const last = newestMtime(sessionBackupDir, SESSION_RE); return last === null || now() - last >= settings.get('maintenance.sessionBackup.maxAgeHours') * H; },
      async run() {
        fs.mkdirSync(sessionBackupDir, { recursive: true });
        const dest = path.join(sessionBackupDir, `session_baileys_${localStamp(new Date(now()))}.zip`);
        let lastErr;
        // two attempts: if WhatsApp was writing creds.json at the moment of archiving, the second one catches it intact
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            await run(tar, ['-a', '-c', '-f', dest, '-C', sessionDir, '.']);
            const entries = (await run(tar, ['-tf', dest])).split(/\r?\n/).filter((x) => x && !x.endsWith('/'));
            const creds = entries.find((x) => /^(\.\/)?creds\.json$/.test(x));
            if (!creds) throw new Error('creds.json is not in the archive');
            JSON.parse(await run(tar, ['-xOf', dest, creds]));
            return `OK ${path.basename(dest)} files=${entries.length} bytes=${fs.statSync(dest).size}`;
          } catch (err) {
            lastErr = err;
            if (fs.existsSync(dest)) await dispose([dest]);
          }
        }
        throw lastErr;
      },
    },
    {
      name: 'decisionsExport', label: 'Daily decisions export', dir: auditDir, re: DECISIONS_RE,
      isDue: () => {
        const last = lastDecisionsTo();
        return last === null || now() - settings.get('maintenance.decisionsExport.settleMs') - last.getTime() >= settings.get('maintenance.decisionsExport.maxAgeHours') * H;
      },
      async run() {
        // end = now - a settling period (so pending AI decisions finish), rounded to the minute; start = the end of the last export (or the last maxAgeHours if it is the first time)
        const to = new Date(Math.floor((now() - settings.get('maintenance.decisionsExport.settleMs')) / 60000) * 60000);
        const from = lastDecisionsTo() || new Date(to.getTime() - settings.get('maintenance.decisionsExport.maxAgeHours') * H);
        const res = exportDecisions({ db, from, to, groupFile, nowMs: now(), outFile: path.join(auditDir, `decisions_auto_${reportStamp(from)}_to_${reportStamp(to)}.csv`) });
        return `OK ${path.basename(res.file)} rows=${res.rows}`;
      },
    },
    {
      name: 'statsLog', label: 'Stats log rotation',
      isDue: () => { try { return fs.statSync(statsFile).size >= settings.get('maintenance.statsLog.rotateBytes'); } catch (_) { return false; } },
      async run() {
        // Fully synchronous (no await): an event recorded from the same process cannot fall between reading the tail and swapping the file.
        // The live file is replaced by its tail only (keepTailBytes) so the heartbeat window (12 hours) stays complete after rotation.
        const size = fs.statSync(statsFile).size;
        const len = Math.min(size, settings.get('maintenance.statsLog.keepTailBytes'));
        const buf = Buffer.alloc(len);
        const fd = fs.openSync(statsFile, 'r');
        try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
        let tail = buf.toString('utf8');
        if (size > len) { const nl = tail.indexOf('\n'); tail = nl === -1 ? '' : tail.slice(nl + 1); }
        const dest = `${statsFile}.${rotationStamp(new Date(now()))}`;
        fs.renameSync(statsFile, dest);
        fs.appendFileSync(statsFile, tail, 'utf8');
        return `OK ${path.basename(dest)} bytes=${size} remaining in the live file=${Buffer.byteLength(tail)}`;
      },
      async prune() {
        const old = oldRotations(statsFile, settings.get('maintenance.statsLog.keep'));
        if (old.length === 0) return;
        const r = await dispose(old);
        console.log(`🧹 stats log rotation: ${r.recycled} old to the Recycle Bin, ${r.moved} moved to _old_rotations`);
      },
    },
    {
      name: 'dupHashes', label: 'Old duplicate-fingerprint cleanup',
      isDue: () => lastDupPrune === null || now() - lastDupPrune >= settings.get('maintenance.dupHashes.everyHours') * H,
      async run() {
        // The duplicate check looks at today only (dedupeCore.js), so any fingerprint older than the start of the day - keepDays is deleted (the minimum keepDays = 1, so it can never touch today)
        const days = settings.get('maintenance.dupHashes.keepDays');
        const cut = new Date(now()); cut.setHours(0, 0, 0, 0); cut.setDate(cut.getDate() - days);
        const n = db.prepare('DELETE FROM duplicate_hashes WHERE timestamp < ?').run(toSqlUtc(cut.getTime())).changes;
        lastDupPrune = now();
        return `OK deleted ${n} fingerprints older than ${days} days`;
      },
      async prune() {},
    },  ];

  async function prune(job) {
    if (job.prune) return job.prune();
    const old = listMatching(job.dir, job.re).reverse().slice(settings.get(`maintenance.${job.name}.keep`)).map((n) => path.join(job.dir, n));
    if (old.length === 0) return;
    const r = await dispose(old);
    console.log(`🧹 ${job.label}: ${r.recycled} old to the Recycle Bin, ${r.moved} moved to _old_rotations`);
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const job of jobs) {
        try {
          if (!job.isDue()) continue;
          console.log(`🗄️ ${job.label}: ${await job.run()}`);
          active.delete(job.name);
          await prune(job);
        } catch (err) {
          console.error(`❌ ${job.label} failed:`, err.message);
          if (!active.has(job.name)) {
            active.add(job.name);
            try { Promise.resolve(send(`⚠️ Automatic maintenance: ${job.label} failed (${err.message}). It will be retried automatically.`)).catch(() => {}); } catch (_) { /* the alert must never stop anything */ }
          }
        }
      }
    } finally { running = false; }
  }

  function start() {
    const schedule = (delay) => { timer = setTimeout(async () => { await tick(); schedule(settings.get('maintenance.checkEveryMs')); }, delay); if (timer.unref) timer.unref(); };
    schedule(settings.get('maintenance.startDelayMs'));
  }

  return { tick, start, stop: () => clearTimeout(timer) };
}

module.exports = { createMaintenance };