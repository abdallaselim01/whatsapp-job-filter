// Test of consoleStamp.js (timestamp) and logRetention.js (keep only the latest rotated copies, the older ones go to the Recycle Bin) without touching any real file.
const fs = require('fs'), os = require('os'), path = require('path');
const src = path.join(__dirname, '..', 'whatsapp-job-filter', 'src');
const { stampArgs } = require(path.join(src, 'consoleStamp.js'));
const { oldRotations, pruneRotations } = require(path.join(src, 'logRetention.js'));
let passed = 0, failed = 0;
const ok = (c, name) => { if (c) { passed++; console.log('PASS ' + name); } else { failed++; console.log('FAIL ' + name); } };

const TS = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /;
let a = stampArgs(['regular message', 5]);
ok(TS.test(a[0]) && a[0].endsWith('regular message') && a[1] === 5, '1) the first line is written with a timestamp and the other args are unchanged');
a = stampArgs(['\n📩 new message']);
ok(a[0].startsWith('\n[') && a[0].endsWith('] 📩 new message'), '2) a line that starts with a blank line: the stamp comes after the blank line');
const obj = { x: 1 }; a = stampArgs([obj]);
ok(/^\[\d{4}-/.test(a[0]) && a[1] === obj, '3) the first arg is not a string (object): the stamp is added as its own arg and the object is intact');

const dir = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'ret-')));
const file = path.join(dir, 'app.log');
for (const s of ['20261101-0900', '20261102-0900', '20261103-090000', '20261104-0900', '20261105-0900']) fs.writeFileSync(`${file}.${s}`, 'x');
fs.writeFileSync(file, 'live'); fs.writeFileSync(`${file}.notes`, 'n'); fs.writeFileSync(path.join(dir, 'other.log.20261101-0900'), 'o');
const old = oldRotations(file, 3).map((p) => path.basename(p));
ok(JSON.stringify(old) === JSON.stringify(['app.log.20261102-0900', 'app.log.20261101-0900']), '4) keeps the latest 3 rotated copies and returns only the older ones');
ok(!old.includes('app.log') && !old.includes('app.log.notes') && !old.some((x) => x.startsWith('other')), '5) the live file and the other files are untouched');
(async () => {
  let got = null; const logs = []; const oldLog = console.log; console.log = (...x) => logs.push(x.join(' '));
  let res = await pruneRotations(file, 3, async (p) => { got = p; });
  console.log = oldLog;
  ok(got.length === 2 && res.moved === 2 && res.recycled === 0, '6) recycle did not work (fake): the two older files were moved to _old_rotations');
  ok(fs.existsSync(path.join(dir, '_old_rotations', 'app.log.20261101-0900')) && !fs.existsSync(path.join(dir, 'app.log.20261101-0900')) && logs.length === 1, '7) the file was moved, not deleted, and one log line with the result');
  res = await pruneRotations(file, 3, async (p) => { for (const x of p) fs.renameSync(x, x + '.recycled'); });
  ok(res.recycled === 0 && res.moved === 0, '8) nothing to clean up if there are no extra copies');
  // scratch inside test-tmp: deploy.ps1 moves it to the Recycle Bin (no permanent delete)
  console.log(failed === 0 ? `All tests passed (${passed})` : `${failed} tests failed`);
  process.exit(failed === 0 ? 0 : 1);
})();