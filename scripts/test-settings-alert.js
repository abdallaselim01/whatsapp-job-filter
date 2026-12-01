// Test of the delay of the "settings.json is invalid" alert: it is not sent during a deploy (the old server sees the new file moments before the restart), and it is sent once if the error persists. A temporary folder inside the project.
const fs = require('fs');
const path = require('path');
const app = path.join(__dirname, '..', 'whatsapp-job-filter');
const { createSettings } = require(path.join(app, 'src', 'settings.js'));
const { disposeFiles } = require(path.join(app, 'src', 'logRetention.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(path.join(__dirname, '..', 'logs'), { recursive: true });
const dir = fs.mkdtempSync(path.join(__dirname, '..', 'logs', 't-setalert-'));
const file = path.join(dir, 'settings.json');
const good = JSON.parse(fs.readFileSync(path.join(app, 'settings.json'), 'utf8'));
good.alerts.settingsInvalidDelayMs = 150; // the delay is read from the file itself
const writeGood = () => fs.writeFileSync(file, JSON.stringify(good));
const writeBad = (extra) => fs.writeFileSync(file, JSON.stringify({ ...good, ...extra }));
const alerts = [];
writeGood();
const st = createSettings({ file, notify: (m) => alerts.push(m), log: () => {}, watch: false });

(async () => {
  writeBad({ brandNewKey: { x: 1 } }); st.reload();
  await wait(40);
  ok(alerts.length === 0, '1) a new key (as during a deploy): no immediate alert');
  writeGood(); st.reload();
  await wait(250);
  ok(alerts.length === 0 && st.get('alerts.settingsInvalidDelayMs') === 150, '2) fixed before the delay (the server was replaced): no alert at all');

  writeBad({ brandNewKey: { x: 1 } }); st.reload();
  await wait(250);
  ok(alerts.length === 1 && /unknown key: brandNewKey\.x/.test(alerts[0]), '3) still wrong after the delay: one alert with the real cause');
  writeBad({ otherKey: 1 }); st.reload(); await wait(250);
  ok(alerts.length === 1, '4) another wrong edit while the first is not fixed: the alert is not repeated');
  writeGood(); st.reload(); writeBad({ againKey: 1 }); st.reload(); await wait(250);
  ok(alerts.length === 2, '5) fixed then broken again: the alert is renewed once');

  const alerts2 = []; writeGood();
  const st2 = createSettings({ file, notify: (m) => alerts2.push(m), log: () => {}, watch: false });
  writeBad({ deployKey: 1 }); st2.reload(); await st2.close(); await wait(250);
  ok(alerts2.length === 0, '6) the server was closed (the deploy restart) before the delay: no alert');

  const alerts3 = []; writeGood();
  const st3 = createSettings({ file, notify: (m) => alerts3.push(m), log: () => {}, watch: false, alertDelayMs: 0 });
  writeBad({ k: 1 }); st3.reload();
  ok(alerts3.length === 1, '7) delay 0: the alert is immediate as at the start');
  await st3.close();

  const r = await disposeFiles([dir]);
  console.log(`(temporary test folder: ${r.recycled} to the Recycle Bin, ${r.moved} moved to _old_rotations)`);
  process.exit(failed ? 1 : 0);
})();