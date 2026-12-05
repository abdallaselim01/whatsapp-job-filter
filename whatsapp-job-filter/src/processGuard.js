'use strict';

// Safety net against unhandled failures (previously there was no handler: any unexpected error stopped the process without the cause being recorded).
// - uncaughtException: the process is in an unreliable state afterwards, so we record the full cause + send one Telegram alert and exit (exit 1); the watchdog restarts it.
// - unhandledRejection: we record the cause + alert (with a minimum gap between alerts) and continue, but if it repeats guard.rejectionLimit times within guard.rejectionWindowMs it is a persistent fault, so we exit too.
// - Exit waits for the alert to be delivered for at most guard.exitDelayMs (the alert is stored in the Telegram queue and sent after the restart if it did not make it).
// All values come from settings.json -> guard.*; there is no semantic decision here.
const settings = require('./settings');

function createProcessGuard({
  send,
  proc = process,
  now = Date.now,
  exit = (code) => proc.exit(code),
  get = (key) => settings.get(key),
  log = console,
}) {
  let lastAlertAt = -Infinity;
  let exiting = false;
  let rejections = [];

  const text = (err) => (err && err.stack ? String(err.stack) : String(err));

  function alertText(kind, err, suffix) {
    const head = err && err.message ? String(err.message) : String(err);
    const where = err && err.stack ? String(err.stack).split('\n').slice(1, 3).map((s) => s.trim()).join(' ← ') : '';
    const body = `⚠️ Unhandled error (${kind}): ${head}${where ? `\n${where}` : ''}`.slice(0, get('telegram.failureAlertTextMaxChars'));
    return suffix ? `${body}\n${suffix}` : body;
  }

  function safeSend(msg) {
    try { return Promise.resolve(send(msg)).catch(() => {}); } catch (_) { return Promise.resolve(); }
  }

  async function fatal(kind, err, reason) {
    if (exiting) return;
    exiting = true;
    try {
      log.error(`💥 ${kind}${reason ? ` (${reason})` : ''} - exiting so the watchdog restarts the process:`, text(err));
      let timer;
      const limit = new Promise((resolve) => { timer = setTimeout(resolve, get('guard.exitDelayMs')); });
      await Promise.race([safeSend(alertText(kind, err, 'The server will be restarted automatically.')), limit]);
      clearTimeout(timer);
    } catch (_) { /* the exit must happen no matter what */ }
    exit(1);
  }

  function onUncaught(err) { return fatal('uncaughtException', err); }

  function onRejection(reason) {
    if (exiting) return;
    try {
      const t = now();
      log.error('⚠️ unhandledRejection:', text(reason));
      rejections = rejections.filter((x) => t - x < get('guard.rejectionWindowMs'));
      rejections.push(t);
      if (rejections.length >= get('guard.rejectionLimit')) return fatal('unhandledRejection', reason, `${rejections.length} times within the window`);
      if (t - lastAlertAt >= get('guard.alertMinGapMs')) {
        lastAlertAt = t;
        safeSend(alertText('unhandledRejection', reason));
      }
    } catch (_) { /* the handler itself must never throw */ }
  }

  function install() {
    proc.on('uncaughtException', onUncaught);
    proc.on('unhandledRejection', onRejection);
    return { uninstall: () => { proc.removeListener('uncaughtException', onUncaught); proc.removeListener('unhandledRejection', onRejection); } };
  }

  return { install, onUncaught, onRejection };
}

module.exports = { createProcessGuard };