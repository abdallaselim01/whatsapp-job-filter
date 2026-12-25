// run-tests.js - runs every scripts/test-*.js (and, on Windows, the watchdog PowerShell tests) and exits non-zero if any fails.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const dir = __dirname;
const failed = [];
for (const f of fs.readdirSync(dir).filter((n) => /^test-.*\.js$/.test(n)).sort()) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], { encoding: 'utf8' });
  const ok = r.status === 0;
  console.log((ok ? 'PASS ' : 'FAIL ') + f);
  if (!ok) { failed.push(f); console.log((r.stdout || '') + (r.stderr || '')); }
}
if (process.platform === 'win32') {
  const wd = path.join(dir, 'watchdog.ps1');
  for (const f of fs.readdirSync(dir).filter((n) => /^test-watchdog-.*\.ps1$/.test(n)).sort()) {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, f), '-Target', wd];
    if (f === 'test-watchdog-format.ps1') args.push('-OutFile', path.join((fs.mkdirSync(path.join(dir, '..', 'test-tmp'), { recursive: true }), path.join(dir, '..', 'test-tmp')), 'watchdog-format-test.txt'));
    const r = spawnSync('powershell.exe', args, { encoding: 'utf8' });
    const ok = r.status === 0;
    console.log((ok ? 'PASS ' : 'FAIL ') + f);
    if (!ok) { failed.push(f); console.log((r.stdout || '') + (r.stderr || '')); }
  }
}
console.log(failed.length ? `\n${failed.length} test file(s) failed: ${failed.join(', ')}` : '\nAll test files passed');
// scratch folder of the tests: to the Recycle Bin after a fully passing run; kept for debugging after a failure
const testTmp = path.join(dir, '..', 'test-tmp');
const { disposeFiles } = require(path.join(dir, '..', 'whatsapp-job-filter', 'src', 'logRetention.js'));
const cleanup = !failed.length && fs.existsSync(testTmp) ? disposeFiles([testTmp]) : Promise.resolve();
cleanup.then(() => process.exit(failed.length ? 1 : 0));