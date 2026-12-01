'use strict';

// Long WhatsApp downtime monitor - logic separated from index.js so it can be tested with a fake clock and timers.
//
// Behavior:
// 1) The first disconnect starts a timer (thresholdMs = 10 minutes). When it expires we do not send the critical alert immediately; instead we wait a
//    grace period (graceMs) and re-check the connection. Reason: if the laptop went to Sleep, the timer counts as expired the moment it wakes,
//    and the connection comes back seconds later, so "offline - manual intervention" and "connection restored" used to arrive together (seen on 19 Oct 2026).
// 2) If still disconnected after the grace period: the critical alert is sent once (a real outage).
// 3) When the connection returns: send "connection restored" if the critical alert was sent, or if the actual outage duration by the real clock
//    (Date.now keeps advancing even while the process is frozen) exceeded thresholdMs (including Sleep periods, by design since 15 Aug 2026).
//    Quick reconnects (shorter than thresholdMs) send nothing.
// Duration in hours and minutes (e.g. 6 h 19 min / 2 h / 45 min) - minimum value one minute
function fmtDuration(ms) {
  const total = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(total / 60), mm = total % 60;
  if (h && mm) return `${h} h ${mm} min`;
  if (h) return `${h} h`;
  return `${mm} min`;
}
// thresholdMs/graceMs: a number or a function returning a number (read at use time, so editing settings.json applies immediately)
const val = (x) => (typeof x === 'function' ? x() : x);

function createDowntimeMonitor({ send, thresholdMs, graceMs, now = Date.now, setT = setTimeout, clearT = clearTimeout }) {
  let startedAt = null;
  let timer = null;
  let graceTimer = null;
  let alertSent = false;

  function safeSend(msg) {
    try {
      const r = send(msg);
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch (_) { /* the alert must never stop the server */ }
  }

  function onClose() {
    if (startedAt === null) startedAt = now();
    // avoids piling up timers on every failed reconnect attempt
    if (!timer && !graceTimer && !alertSent) {
      timer = setT(() => {
        timer = null;
        graceTimer = setT(() => {
          graceTimer = null;
          if (startedAt !== null && !alertSent) {
            alertSent = true;
            safeSend('⚠️ [CRITICAL ALERT] - System Offline: WhatsApp connection has been lost for over 10 minutes. Manual intervention required.');
          }
        }, val(graceMs));
      }, val(thresholdMs));
    }
  }

  function onOpen() {
    if (timer) { clearT(timer); timer = null; }
    if (graceTimer) { clearT(graceTimer); graceTimer = null; }
    const elapsedMs = startedAt !== null ? now() - startedAt : 0;
    if (alertSent || elapsedMs >= val(thresholdMs)) {
      safeSend(`✅ WhatsApp connection successfully restored. System is back online. (Offline ≈ ${fmtDuration(elapsedMs)})`);
    }
    alertSent = false;
    startedAt = null;
  }

  return { onClose, onOpen, _state: () => ({ startedAt, timer: !!timer, graceTimer: !!graceTimer, alertSent }) };
}

module.exports = { createDowntimeMonitor };