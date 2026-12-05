// The repeating logout alert: sent at once, repeats, and stops when the connection is back. No real Telegram.
const path = require('path');
const { createLogoutReminder } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'logoutReminder.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const sent = []; let pending = null;
const r = createLogoutReminder({ send: (m) => sent.push(m), intervalMs: () => 1000, setTimer: (fn) => { pending = fn; return 1; }, clearTimer: () => { pending = null; } });
r.start('x'); ok(sent.length === 1, '1) sent at once');
r.start('x'); ok(sent.length === 1, '2) a second start does not double it');
pending(); ok(sent.length === 2, '3) repeats');
r.stop(); ok(pending === null, '4) stops when the connection is back');
process.exit(failed ? 1 : 0);
