// Test of settings.json (settings.js): validation, live update without a restart, protection from a wrong file, and use of live values in the modules (numbers or functions).
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', 'whatsapp-job-filter');
const src = path.join(root, 'src');
const { createSettings, validate, SCHEMA } = require(path.join(src, 'settings.js'));
const out = console.log.bind(console);
let failed = 0; const ok = (c, m) => { out((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const real = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(real));
const throws = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };

(async () => {
  ok(throws(() => validate(real)) === null, '1) the real settings.json is valid');
  let c = clone(); delete c.ai.chainPasses; ok(/missing key: ai.chainPasses/.test(throws(() => validate(c))), '2) a missing key: an error that names it');
  c = clone(); c.ai.chainPases = 3; ok(/unknown key: ai.chainPases/.test(throws(() => validate(c))), '3) a misspelled key (typo): error');
  c = clone(); c.ai.chainPasses = '3'; ok(/must be a number/.test(throws(() => validate(c))), '4) a string value instead of a number: error');
  c = clone(); c.ai.chainPasses = 0; ok(/below the minimum/.test(throws(() => validate(c))), '5) below the minimum: error');
  c = clone(); c.telegram.queueBackoffMs = []; ok(/that is not empty/.test(throws(() => validate(c))), '6) an empty list is not allowed: error');
  c = clone(); c.health.activeHoursFrom = 23; ok(/must be lower than/.test(throws(() => validate(c))), '7) contradictory active hours: error');
  ok(Object.keys(SCHEMA).length === Object.keys(flat(real)).length, '8) every key in the file has a validation rule (no dead value)');
  function flat(o, p = '', r = {}) { for (const [k, v] of Object.entries(o)) { const key = p ? `${p}.${k}` : k; if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, key, r); else r[key] = v; } return r; }

  const tmp = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'settings-'))); const file = path.join(tmp, 'settings.json');
  fs.writeFileSync(file, JSON.stringify(real));
  const alerts = [];
  const st = createSettings({ file, notify: (m) => alerts.push(m), log: () => {}, debounceMs: 100, alertDelayMs: 0 });
  ok(st.get('ai.chainPasses') === 3 && Array.isArray(st.get('telegram.queueBackoffMs')), '9) reading from the file');
  ok(/unknown setting/.test(throws(() => st.get('ai.nope'))), '10) get for a key that does not exist: an error, not undefined');
  await wait(600);
  c = clone(); c.ai.chainPasses = 5; fs.writeFileSync(file, JSON.stringify(c)); await wait(1500);
  ok(st.get('ai.chainPasses') === 5, '11) the file edit applied without a restart');
  fs.writeFileSync(file, '{ bad'); await wait(1500); fs.writeFileSync(file, '{ still bad'); await wait(1500);
  ok(st.get('ai.chainPasses') === 5 && alerts.length === 1, '12) a wrong file: the previous values keep working and exactly one alert');
  c = clone(); c.ai.chainPasses = 4; fs.writeFileSync(file, JSON.stringify(c)); await wait(1500);
  ok(st.get('ai.chainPasses') === 4, '13) valid again: applied');
  ok(/is invalid/.test(throws(() => { fs.writeFileSync(file, '{}'); createSettings({ file, watch: false, log: () => {} }); })), '14) a wrong file at startup: a clear error that stops startup');
  await st.close();

  // the modules read the live values
  const { createAppendOrderer } = require(path.join(src, 'appendOrderer.js'));
  const flushed = []; let quiet = 40;
  const ord = createAppendOrderer({ quietMs: () => quiet, maxMs: 1000, process: async (b) => { flushed.push(b.length); } });
  ord.push([{ messageTimestamp: 1 }]); await wait(120); quiet = 5000; ord.push([{ messageTimestamp: 2 }]); await wait(150);
  ok(flushed.length === 1 && ord.size() === 1, '15) appendOrderer: quietMs as a function is read at use time (at first 40ms was flushed, after the change 5000 is still waiting)');
  await ord.flush();
  const { createDowntimeMonitor } = require(path.join(src, 'downtimeMonitor.js'));
  const sentD = []; let th = 50; const dm = createDowntimeMonitor({ send: (m) => sentD.push(m), thresholdMs: () => th, graceMs: () => 20 });
  dm.onClose(); await wait(200);
  ok(sentD.length === 1, '16) downtimeMonitor: thresholdMs/graceMs as functions work');
  const { isStandaloneLink } = require(path.join(src, 'preFilter.js'));
  ok(isStandaloneLink('https://x.com/abc 1234') === true && isStandaloneLink('https://x.com/abc ' + 'a'.repeat(15)) === false, '17) preFilter: the standalone text limit from settings (15)');

  // scratch inside test-tmp: deploy.ps1 moves it to the Recycle Bin (no permanent delete)
  out(failed === 0 ? 'All tests passed' : `${failed} tests failed`);
  process.exit(failed === 0 ? 0 : 1);
})();