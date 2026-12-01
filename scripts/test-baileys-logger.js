// Test of baileysLogger. Run: set SRC_DIR=...\src && node scripts\test-baileys-logger.js
const fs = require('fs'), path = require('path'), cp = require('child_process');
const srcDir = process.env.SRC_DIR || path.join(__dirname, '..', 'whatsapp-job-filter', 'src');
const tmp = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'baileys-')));
fs.mkdirSync(tmp, { recursive: true });
let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x || ''); } };
// each scenario in a separate process (the logger singleton is created at require time)
function run(env, body) { const r = cp.spawnSync(process.execPath, ['-e', `const { baileysLogger: L } = require(${JSON.stringify(path.join(srcDir, 'baileysLogger.js'))}); ${body}`], { env: { ...process.env, ...env }, encoding: 'utf8' }); return r; }
const readLines = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
// 1) levels, child and format
{ const f = path.join(tmp, 't1.log');
  const r = run({ BAILEYS_LOG_FILE: f }, `L.info('i-should-not-appear'); L.debug('d-no'); L.warn('w-yes'); L.child({ class: 'baileys' }).error({ err: new Error('boom') }, 'failed to decrypt message'); `);
  const ls = readLines(f);
  check('1: process exited cleanly', r.status === 0, r.stderr);
  check('1: info/debug are not recorded', !ls.some(l => l.includes('i-should-not-appear') || l.includes('d-no')));
  check('1: warn + error (from child) are recorded', ls.length === 2 && ls[0].includes('w-yes') && ls[1].includes('failed to decrypt message'), JSON.stringify(ls));
  const o = JSON.parse(ls[1]);
  check('1: ISO time, error cause and the child field', /^\d{4}-\d\d-\d\dT/.test(o.time) && o.class === 'baileys' && o.svc === 'baileys' && /boom/.test(JSON.stringify(o.err)), ls[1]); }
// 2) singleton: require twice = same object, one file
{ const f = path.join(tmp, 't2.log');
  const r = run({ BAILEYS_LOG_FILE: f }, `const M = require(${JSON.stringify(path.join(srcDir, 'baileysLogger.js'))}); if (M.baileysLogger !== L) process.exit(3); for (let i = 0; i < 3; i++) require(${JSON.stringify(path.join(srcDir, 'baileysLogger.js'))}).baileysLogger.warn('x' + i);`);
  check('2: singleton (same object)', r.status === 0, r.stderr + r.status); check('2: exactly 3 lines', readLines(f).length === 3); }
// 3) rotating the big file at startup (without deleting)
{ const f = path.join(tmp, 't3.log');
  fs.writeFileSync(f, 'x'.repeat(500) + '\n');
  const r = run({ BAILEYS_LOG_FILE: f, BAILEYS_LOG_ROTATE_BYTES: '100' }, `L.warn('after-rotate');`);
  const rotated = fs.readdirSync(tmp).filter(x => x.startsWith('t3.log.'));
  check('3: the old one was moved to a timestamped name (not deleted)', rotated.length === 1 && fs.readFileSync(path.join(tmp, rotated[0]), 'utf8').startsWith('xxxx'), String(rotated));
  check('3: the new file has only the new line', readLines(f).length === 1 && readLines(f)[0].includes('after-rotate')); }
// 4) per-run write cap
{ const f = path.join(tmp, 't4.log');
  const r = run({ BAILEYS_LOG_FILE: f, BAILEYS_LOG_MAX_RUN_BYTES: '400' }, `for (let i = 0; i < 50; i++) L.warn('line-' + i + '-' + 'y'.repeat(40));`);
  const ls = readLines(f);
  check('4: the cap worked: one cap line and it is the last line', ls.length < 50 && ls[ls.length - 1].includes('cap reached') && ls.filter(l => l.includes('cap reached')).length === 1, 'lines=' + ls.length);
  check('4: the size did not exceed the cap by much', fs.statSync(f).size < 400 + 300); }
// 5) failure to open the file -> silent fallback without a crash
{ const r = run({ BAILEYS_LOG_FILE: 'Z:\\no_such_drive_xyz\\sub\\x.log' }, `L.warn('should be swallowed'); L.child({a:1}).error('also fine'); console.log('alive');`);
  check('5: impossible path -> no crash and the process continued', r.status === 0 && r.stdout.includes('alive'), r.stderr + r.status); }
// 6) the known newsletter-counters warning is ignored, and any other warning (even of the same type with different text) is recorded
{ const f = path.join(tmp, 't6.log');
  const r = run({ BAILEYS_LOG_FILE: f }, `L.warn({ node: { tag: 'live_updates' } }, 'Unknown newsletter notification child'); L.child({ class: 'baileys' }).warn('Unknown newsletter notification child'); L.warn('Unknown newsletter notification child x'); L.warn('real-warning'); L.error('real-error');`);
  const ls = readLines(f);
  check('6: the known warning is ignored (even from a child)', r.status === 0 && !ls.some(l => l.includes('"msg":"Unknown newsletter notification child"')), JSON.stringify(ls));
  check('6: the other warnings and errors are recorded (3 lines)', ls.length === 3 && ls.some(l => l.includes('real-warning')) && ls.some(l => l.includes('real-error')) && ls.some(l => l.includes('child x')), JSON.stringify(ls)); }
// cleanup: moving the temporary test folder to the Recycle Bin is done from outside (PowerShell)
console.log(`\n${pass} PASS / ${fail} FAIL`); process.exit(fail ? 1 : 0);