// Test of processGuard.js (the safety net against unhandled errors) with a fake process and a fake clock: no real exit and no Telegram.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const app = path.join(__dirname, '..', 'whatsapp-job-filter');
const { createProcessGuard } = require(path.join(app, 'src', 'processGuard.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { error: () => {}, log: () => {} };
const cfg = { 'guard.alertMinGapMs': 600000, 'guard.exitDelayMs': 50, 'guard.rejectionLimit': 3, 'guard.rejectionWindowMs': 60000, 'telegram.failureAlertTextMaxChars': 400 };

function make(extra = {}) {
  const proc = new EventEmitter(); const sent = []; const exits = []; let clock = 1e12;
  const g = createProcessGuard({ send: extra.send || ((m) => { sent.push(m); return Promise.resolve(); }), proc, now: () => clock, exit: (c) => exits.push(c), get: (k) => cfg[k], log: quiet });
  g.install();
  return { proc, sent, exits, advance: (ms) => { clock += ms; } };
}

(async () => {
  let t = make();
  t.proc.emit('uncaughtException', new Error('boom internal'));
  await wait(10);
  ok(t.sent.length === 1 && t.sent[0].includes('uncaughtException') && t.sent[0].includes('boom internal') && t.sent[0].includes('restarted automatically'), '1) uncaughtException: one alert with the cause and the restart sentence');
  ok(t.exits.length === 1 && t.exits[0] === 1, '2) after the alert: exit with code 1 once');
  t.proc.emit('uncaughtException', new Error('again'));
  await wait(10);
  ok(t.exits.length === 1 && t.sent.length === 1, '3) any error after the exit started: no alert and no repeated exit');

  t = make({ send: () => new Promise(() => {}) });
  t.proc.emit('uncaughtException', new Error('x'));
  await wait(20);
  ok(t.exits.length === 0, '4a) the alert is pending: the exit is still waiting (less than exitDelayMs)');
  await wait(60);
  ok(t.exits.length === 1, '4b) the alert did not finish: the exit still happens after exitDelayMs');

  t = make({ send: () => { throw new Error('send crashed'); } });
  t.proc.emit('uncaughtException', new Error('y'));
  await wait(10);
  ok(t.exits.length === 1, '5) send throws an error: the exit happens without the handler breaking');

  t = make();
  t.proc.emit('unhandledRejection', new Error('rej1'));
  await wait(5);
  ok(t.sent.length === 1 && t.sent[0].includes('unhandledRejection') && t.sent[0].includes('rej1') && t.exits.length === 0, '6) a single rejection: one alert without an exit');
  t.advance(1000); t.proc.emit('unhandledRejection', 'non-Error text');
  await wait(5);
  ok(t.sent.length === 1 && t.exits.length === 0, '7) another rejection soon after: no second alert (the minimum gap between alerts)');
  t.advance(1000); t.proc.emit('unhandledRejection', undefined);
  await wait(60);
  ok(t.exits.length === 1 && t.sent.length === 2 && t.sent[1].includes('restarted automatically'), '8) a third rejection in the window (limit = 3): alert + exit');

  t = make();
  t.proc.emit('unhandledRejection', new Error('a')); t.advance(70000);
  t.proc.emit('unhandledRejection', new Error('b')); t.advance(70000);
  t.proc.emit('unhandledRejection', new Error('c'));
  await wait(60);
  ok(t.exits.length === 0, '9) 3 rejections but each outside the window of the previous one: no exit');

  const msg = 'x'.repeat(2000);
  t = make(); t.proc.emit('uncaughtException', new Error(msg));
  await wait(10);
  ok(t.sent[0].split('\n')[0].length <= 400, '10) the alert text is truncated by telegram.failureAlertTextMaxChars');

  t = make(); const before = t.proc.listenerCount('uncaughtException');
  const g2 = createProcessGuard({ send: () => {}, proc: t.proc, get: (k) => cfg[k], log: quiet }).install();
  g2.uninstall();
  ok(t.proc.listenerCount('uncaughtException') === before && t.proc.listenerCount('unhandledRejection') === 1, '11) uninstall removes only its own handlers');

  const src = fs.readFileSync(path.join(app, 'src', 'index.js'), 'utf8');
  ok(/createProcessGuard\(\{ send: \(msg\) => sendSystemMessage\(msg\) \}\)\.install\(\)/.test(src), '12) index.js actually installs the guard');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });