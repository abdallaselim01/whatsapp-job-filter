// When WhatsApp logs out, a single alert gets lost among other messages while the server stays silent. This repeats it every alerts.logoutReminderMs until the link is back.
function createLogoutReminder({ send, intervalMs, setTimer = setTimeout, clearTimer = clearTimeout, logError = console.error }) {
  let timer = null;
  let text = null;
  const fire = () => {
    try { Promise.resolve(send(text)).catch((e) => logError('logout reminder: ' + e.message)); } catch (e) { logError('logout reminder: ' + e.message); }
    timer = setTimer(fire, intervalMs());
    if (timer && timer.unref) timer.unref();
  };
  return {
    start(message) { if (timer !== null) return; text = message; fire(); },
    stop() { if (timer !== null) clearTimer(timer); timer = null; },
  };
}

module.exports = { createLogoutReminder };
