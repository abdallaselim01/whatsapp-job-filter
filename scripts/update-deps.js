// update-deps.js - keeps the npm dependencies on the newest STABLE release, the safe way.
//
// The scheduled task "JobFilter Deps Update" runs this daily; the work itself happens once the last success is CHECK_EVERY_DAYS old.
//
// WHICH VERSION. For every direct dependency in package.json the newest release that is stable (no -alpha/-beta/-rc/-next/... tag) and
// at least MIN_AGE_DAYS old (a brand-new release is the one most likely to be pulled again). Major versions are taken too.
// HELD: packages in HOLD are never changed here. @whiskeysockets/baileys speaks the WhatsApp protocol: a new version can end the linked
// session (a QR scan then needs someone at the phone), so its upgrade is done on purpose, not by a timer:
// `node scripts/update-deps.js --include=@whiskeysockets/baileys` does it, with a copy of session_baileys/ taken first and put back on a rollback.
// (package.json carries an `overrides` entry: Baileys declares an optional peer of better-sqlite3 for an SQLite auth-state helper this project
// does not use, and npm refuses our newer better-sqlite3 against it without the override.) Every install uses npm --before (3 days back), so the
// packages Baileys pulls in obey the same minimum age.
//
// WHEN IT IS KEPT. The server is stopped through the watchdog (it waits for a quiet moment; maintenance mode, as scripts/stop-server.ps1
// -Hold), node_modules and the two package files are copied to backups/deps_<time>/, the new versions are installed in place and
// everything below must pass:
//   1. npm ls finds no missing or invalid package;
//   2. every src/*.js passes `node --check`;
//   3. the whole test suite (scripts/run-tests.js) passes;
//   4. the server, started again, answers /health and reports the WhatsApp connection ready within a few minutes.
// Any failure puts the copy back, starts the server on it again and sends one Telegram message. A plan that failed once is not tried
// again until a newer release changes it. When all goes well nothing is sent; the log is logs/deps-update.log.
//
// After a success package.json and package-lock.json are committed in the project's local git history (nothing is pushed).
// Exit codes: 0 = done / nothing to do / could not check (offline), 1 = the update failed and was rolled back.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'whatsapp-job-filter');
const LOGS = path.join(ROOT, 'logs');
const BACKUPS = path.join(ROOT, 'backups');
const STATE_PATH = path.join(LOGS, 'deps-update-state.json');
const LOG_PATH = path.join(LOGS, 'deps-update.log');
const TASK = 'JobFilter Server (auto-start)';
const MIN_AGE_DAYS = Number(process.env.DEPS_MIN_AGE_DAYS) || 3;
const CHECK_EVERY_DAYS = Number(process.env.DEPS_CHECK_EVERY_DAYS) || 6;
const HOLD = new Set(['@whiskeysockets/baileys']);
const INCLUDE = new Set(((process.argv.find((a) => a.startsWith('--include=')) || '').slice(10)).split(',').filter(Boolean));   // held packages named on purpose
const SESSION_DIR = path.join(APP, 'session_baileys');
const DAY = 86400000;

// ---------------------------------------------------------------- pure helpers (tested in scripts/test-update-deps.js)
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim());   // stable only: anything with a tag (-rc.1, -beta ...) does not match
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
/** The newest stable version, newer than `current`, published at least `minAgeDays` before `now`; null when there is none. */
function pickVersion(current, timeMap, now, minAgeDays = MIN_AGE_DAYS) {
  const cur = parseVersion(current);
  let best = null;
  for (const [version, published] of Object.entries(timeMap || {})) {
    const parsed = parseVersion(version);
    if (!parsed || (cur && compareVersions(parsed, cur) <= 0)) continue;
    if (now - Date.parse(published) < minAgeDays * DAY) continue;
    if (!best || compareVersions(parsed, best.parsed) > 0) best = { version, parsed };
  }
  return best ? best.version : null;
}
/** package.json "allowScripts" keys are `name@exact-version`: follow an updated package to its new version, keep the value. */
function rewriteAllowScripts(allow, updates) {
  if (!allow) return allow;
  const to = new Map(updates.map((u) => [u.name, u]));
  const out = {};
  for (const [key, value] of Object.entries(allow)) {
    const at = key.lastIndexOf('@');
    const u = at > 0 ? to.get(key.slice(0, at)) : null;
    out[u && key.slice(at + 1) === u.from ? `${u.name}@${u.to}` : key] = value;
  }
  return out;
}
function planSignature(updates) {
  return crypto.createHash('sha256').update(updates.map((u) => `${u.name}@${u.to}`).sort().join('\n')).digest('hex').slice(0, 16);
}
/** npm --before takes a moment: nothing published later than `minAgeDays` ago is installed, the packages Baileys pulls in included.
 *  A whole timestamp, not a day: a release made 3 days and 6 hours ago must not be refused because of the date's midnight. */
function cutoffDate(now, minAgeDays = MIN_AGE_DAYS) {
  return new Date(now - minAgeDays * DAY).toISOString().slice(0, 19) + 'Z';
}
function isDue(state, now) {
  return !state.lastSuccess || now - Date.parse(state.lastSuccess) >= CHECK_EVERY_DAYS * DAY;
}

// ---------------------------------------------------------------- plumbing
function log(msg) {
  const line = `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${msg}`;
  console.log(line);
  try { fs.mkdirSync(LOGS, { recursive: true }); fs.appendFileSync(LOG_PATH, line + '\n'); } catch { /* the log is a convenience */ }
}
function readJson(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
function writeJson(p, value) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(value, null, 1)); }
// npm is started as "node npm-cli.js" (no shell: arguments are passed as they are); a Node without its bundled npm falls back to the shell.
const NPM_CLI = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
function run(cmd, args, opts = {}) {
  const viaCli = cmd === 'npm' && fs.existsSync(NPM_CLI);
  const [file, argv] = viaCli ? [process.execPath, [NPM_CLI, ...args]] : [cmd, args];
  return spawnSync(file, argv, { cwd: APP, encoding: 'utf8', shell: cmd === 'npm' && !viaCli, windowsHide: true, timeout: 900000, ...opts });
}
function tail(r, n = 400) { return `${r.stdout || ''}${r.stderr || ''}`.trim().slice(-n); }
function ps(args, opts = {}) {
  return run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { cwd: ROOT, ...opts });
}
function healthPort() {
  try {
    const line = fs.readFileSync(path.join(APP, '.env'), 'utf8').split(/\r?\n/).find((l) => /^\s*HEALTH_PORT\s*=/.test(l));
    const v = line && line.split('=')[1].trim().replace(/^["']|["']$/g, '');
    return Number(v) || 8787;
  } catch { return 8787; }
}
function readyCount() {
  try { return (fs.readFileSync(path.join(LOGS, 'server.out.log'), 'utf8').match(/Connection ready/g) || []).length; } catch { return 0; }
}
async function healthy() {
  try { return (await (await fetch(`http://localhost:${healthPort()}/health`, { signal: AbortSignal.timeout(4000) })).text()).trim() === 'ok'; } catch { return false; }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function telegram(text) {
  try {
    const env = {};
    for (const l of fs.readFileSync(path.join(APP, '.env'), 'utf8').split(/\r?\n/)) { const m = /^\s*([A-Z_]+)\s*=\s*(.*)$/.exec(l); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, ''); }
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }), signal: AbortSignal.timeout(15000),
    });
  } catch (e) { log(`telegram alert not sent: ${e.message}`); }
}
function robocopy(from, to) {   // mirror; robocopy exit codes below 8 mean success
  const r = spawnSync('robocopy', [from, to, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1', '/MT:16'], { encoding: 'utf8', windowsHide: true, timeout: 900000 });
  return r.status !== null && r.status < 8;
}

// ---------------------------------------------------------------- the update
function installedVersion(name) { return readJson(path.join(APP, 'node_modules', ...name.split('/'), 'package.json'), {}).version || null; }

function plan(now) {
  const deps = readJson(path.join(APP, 'package.json'), {}).dependencies || {};
  const updates = [];
  for (const name of Object.keys(deps)) {
    if (HOLD.has(name) && !INCLUDE.has(name)) continue;
    const from = installedVersion(name);
    const r = run('npm', ['view', name, 'time', '--json']);
    if (r.status !== 0) return { error: `npm view ${name} failed: ${tail(r, 200)}` };
    const to = pickVersion(from, JSON.parse(r.stdout), now);
    if (to) updates.push({ name, from, to });
  }
  return { updates };
}

function checks() {
  const ls = run('npm', ['ls', '--depth=0']);
  if (ls.status !== 0) return `npm ls: ${tail(ls)}`;
  const srcDir = path.join(APP, 'src');
  for (const f of fs.readdirSync(srcDir).filter((n) => n.endsWith('.js'))) {
    const c = run(process.execPath, ['--check', path.join(srcDir, f)]);
    if (c.status !== 0) return `syntax ${f}: ${tail(c)}`;
  }
  const tests = run(process.execPath, [path.join(ROOT, 'scripts', 'run-tests.js')], { cwd: ROOT, timeout: 1200000 });
  if (tests.status !== 0) return `tests: ${tail(tests, 600)}`;
  return null;
}

async function resumeAndVerify() {
  try { fs.rmSync(path.join(LOGS, 'maintenance.flag'), { force: true }); } catch { /* ignore */ }
  const before = readyCount();
  ps(['-Command', `Start-ScheduledTask '${TASK}'`]);
  const deadline = Date.now() + 5 * 60000;
  while (Date.now() < deadline) {
    await sleep(10000);
    if (await healthy() && readyCount() > before) return true;
  }
  return false;
}

function stopServer() { return ps(['-File', path.join(ROOT, 'scripts', 'stop-server.ps1'), '-Hold'], { timeout: 420000 }).status === 0; }

// One log line when the public copy is behind the project. It only looks: nothing is copied or pushed.
function mirrorDrift(root = ROOT, mirror = path.join(root, 'whatsapp-job-filter-publish')) {
  if (!fs.existsSync(path.join(mirror, '.git'))) return '';
  const r = spawnSync('git', ['-C', mirror, 'log', '-1', '--format=%ct'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const since = Number(String(r.stdout || '').trim()) * 1000;
  if (r.status !== 0 || !since) return '';
  const behind = [];
  for (const folder of ['whatsapp-job-filter/src', 'scripts']) {
    const dir = path.join(root, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.mtimeMs <= since) continue;
      const twin = path.join(mirror, folder, name);
      if (!fs.existsSync(twin) || !fs.readFileSync(twin).equals(fs.readFileSync(file))) behind.push(`${folder}/${name}`);
    }
  }
  return behind.length ? `the public copy is behind: ${behind.length} file(s), e.g. ${behind.slice(0, 3).join(', ')}` : '';
}

async function main(now = Date.now()) {
  try { const note = mirrorDrift(); if (note) log(note); } catch (e) { log(`the public copy could not be compared: ${e.message}`); }
  const state = readJson(STATE_PATH, {});
  if (!INCLUDE.size && !isDue(state, now)) { log(`nothing to do: last successful check ${state.lastSuccess}`); return 0; }
  const { updates, error } = plan(now);
  if (error) { log(`could not check (offline?): ${error}`); return 0; }          // tomorrow's run tries again
  const stamp = new Date(now).toISOString().replace(/[-:T]/g, '').slice(0, 14);
  if (!updates.length) { log('all dependencies are on the newest stable release (at least 3 days old; held: ' + [...HOLD].join(', ') + ')'); writeJson(STATE_PATH, { ...state, lastSuccess: new Date(now).toISOString(), lastResult: 'up to date' }); return 0; }
  if (process.argv.includes('--plan')) { log('plan only: ' + updates.map((u) => `${u.name} ${u.from} -> ${u.to}`).join(', ')); return 0; }
  const signature = planSignature(updates);
  const names = updates.map((u) => `${u.name} ${u.from} -> ${u.to}`).join(', ');
  if (state.failedPlan === signature) { log(`this update failed before and nothing newer exists: ${names}`); return 0; }

  log(`updating: ${names}`);
  if (!stopServer()) {
    for (const f of ['maintenance.flag', 'stop.request']) fs.rmSync(path.join(LOGS, f), { force: true });
    log('the server could not be stopped (busy?): nothing changed, tomorrow tries again');
    return 0;
  }
  const bk = path.join(BACKUPS, `deps_${stamp}`);
  fs.mkdirSync(bk, { recursive: true });
  const nodeModules = path.join(APP, 'node_modules');
  const pkgFiles = ['package.json', 'package-lock.json'];
  if (!robocopy(nodeModules, path.join(bk, 'node_modules'))) { log('backup of node_modules failed: nothing changed'); await resumeAndVerify(); return 0; }
  for (const f of pkgFiles) fs.copyFileSync(path.join(APP, f), path.join(bk, f));
  const touchesSession = updates.some((u) => u.name === '@whiskeysockets/baileys');          // the WhatsApp protocol layer: keep the linked session too
  if (touchesSession && !robocopy(SESSION_DIR, path.join(bk, 'session_baileys'))) { log('backup of session_baileys failed: nothing changed'); await resumeAndVerify(); return 0; }

  let reason = null;
  const install = run('npm', ['install', '--no-audit', '--no-fund', `--before=${cutoffDate(now)}`, ...updates.map((u) => `${u.name}@${u.to}`)]);
  if (install.status !== 0) reason = `npm install: ${tail(install)}`;
  if (!reason) {                                                                // follow the allowScripts keys to the new versions
    let text = fs.readFileSync(path.join(APP, 'package.json'), 'utf8');
    for (const u of updates) text = text.split(`\"${u.name}@${u.from}\"`).join(`\"${u.name}@${u.to}\"`);
    fs.writeFileSync(path.join(APP, 'package.json'), text);
    try { fs.writeFileSync(path.join(LOGS, 'maintenance.flag'), new Date().toISOString().slice(0, 19)); } catch { /* keep the hold fresh */ }
    reason = checks();
  }
  if (!reason) {
    if (!(await resumeAndVerify())) reason = 'the server did not come back healthy and connected within 5 minutes';
  }
  if (reason) {
    log(`FAILED: ${reason}`);
    stopServer();
    const back = robocopy(path.join(bk, 'node_modules'), nodeModules) && (!touchesSession || robocopy(path.join(bk, 'session_baileys'), SESSION_DIR));
    for (const f of pkgFiles) fs.copyFileSync(path.join(bk, f), path.join(APP, f));
    const up = await resumeAndVerify();
    log(`rolled back: files ${back ? 'restored' : 'NOT restored'}, server ${up ? 'running' : 'NOT confirmed running'}`);
    writeJson(STATE_PATH, { ...state, failedPlan: signature, lastResult: 'rolled back' });
    await telegram(`Dependency update undone (${names.slice(0, 200)}): ${reason.split('\n')[0].slice(0, 200)}${up ? '' : ' - the server is NOT confirmed running, check logs/deps-update.log'}`);
    return 1;
  }
  const { failedPlan, ...rest } = state;
  writeJson(STATE_PATH, { ...rest, lastSuccess: new Date(now).toISOString(), lastResult: `updated ${updates.length}` });
  log(`updated and verified: ${names}`);
  spawnSync('git', ['add', 'whatsapp-job-filter/package.json', 'whatsapp-job-filter/package-lock.json'], { cwd: ROOT, windowsHide: true });
  spawnSync('git', ['-c', 'user.name=Dependency updater', '-c', 'user.email=updater@localhost', 'commit', '-q', '-m', `Automatic dependency update: ${names}`, '--',
    'whatsapp-job-filter/package.json', 'whatsapp-job-filter/package-lock.json'], { cwd: ROOT, windowsHide: true });
  return 0;
}

// One run at a time: the scheduled task and a manual run must never work on node_modules together (the first drill showed it).
const LOCK_PATH = path.join(LOGS, 'deps-update.lock');
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function takeLock() {
  fs.mkdirSync(LOGS, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { fs.writeFileSync(LOCK_PATH, String(process.pid), { flag: 'wx' }); return true; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const owner = Number(fs.readFileSync(LOCK_PATH, 'utf8'));
      const stale = !alive(owner) || Date.now() - fs.statSync(LOCK_PATH).mtimeMs > 3 * 3600000;   // a crashed run, or one stuck for hours
      if (!stale) return false;
      fs.rmSync(LOCK_PATH, { force: true });
    }
  }
  return false;
}
function releaseLock() { try { fs.rmSync(LOCK_PATH, { force: true }); } catch { /* ignore */ } }

module.exports = { mirrorDrift, parseVersion, compareVersions, pickVersion, rewriteAllowScripts, planSignature, isDue, cutoffDate };
if (require.main === module) {
  if (!takeLock()) { log('another update run is in progress: nothing to do'); process.exit(0); }
  process.on('exit', releaseLock);
  main().then((c) => process.exit(c), (e) => { log(`unexpected error: ${e.stack || e}`); process.exit(1); });
}
