// Test of heartbeatSchedule.js: the time until the next boundary and the start of the report window, without touching anything real.
const path = require('path');
const { msUntilNext, previousBoundary } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'heartbeatSchedule.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const H = 3600e3;
const at = (h, m = 0, s = 0, ms = 0) => new Date(2026, 10, 19, h, m, s, ms);
const hhmm = (d) => `${d.getDate()}/${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

ok(msUntilNext(at(7), [9, 21]) === 2 * H, '1) 7 AM and boundaries 9 and 21: 2 hours until 9 AM');
ok(msUntilNext(at(9), [9, 21]) === 12 * H, '2) exactly 9:00: the next boundary is 9 PM (12 hours), not the same instant');
ok(msUntilNext(at(22), [9, 21]) === 11 * H, '3) 10 PM: 11 hours until 9 AM the next day');
ok(hhmm(previousBoundary(at(21, 0, 0, 200), [9, 21])) === '19/9:00', '4) the timer fired at 21:00:00.2: the window starts at 9 AM (not empty)');
ok(hhmm(previousBoundary(at(8, 59, 59), [9, 21])) === '18/21:00', '5) the timer fired one second before 9 AM: the window starts at 9 PM yesterday');
ok(hhmm(previousBoundary(at(9, 0, 1), [9, 21])) === '18/21:00', '6) 9:00:01: the window is 9 PM yesterday -> now (12 hours)');
ok(msUntilNext(at(13), [20, 8, 12, 8]) === 7 * H && hhmm(previousBoundary(at(12, 0, 0, 500), [20, 8, 12])) === '19/8:00', '7) 3 hours (unsorted and duplicated): order and duplication do not matter');
ok(msUntilNext(at(10), [9]) === 23 * H && hhmm(previousBoundary(at(9, 0, 0, 100), [9])) === '18/9:00', '8) a single hour: once a day');
process.exit(failed ? 1 : 0);