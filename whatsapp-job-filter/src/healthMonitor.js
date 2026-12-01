// Automatic health check: runs every 10 minutes inside the server and sends a Telegram alert to the operator **only when a new problem appears** (not a periodic report).
// Each problem is alerted once when it appears, and alerted again only if it was resolved and then came back. A dead server itself is covered by the watchdog (not here).
const fs = require('fs');
const path = require('path');

// All numbers come from settings.json (health.*). Silence was set from measurement: the longest gap between two messages in active hours (8am-11pm) was p99 = 15 minutes over the last 14 days, so 90 minutes = 6 times that.
const settings = require('./settings');

const dbTime = (ts) => Date.parse(String(ts).replace(' ', 'T') + 'Z');
const fmtMin = (ms) => `${Math.round(ms / 60000)} min`;

function createHealthMonitor({
  db, send, getOpenSince,
  now = Date.now,
  hourOf = (t) => new Date(t).getHours(),
  dayOf = (t) => new Date(t).toDateString(),
  freeBytes = () => { const f = fs.statfsSync(path.parse(__dirname).root); return f.bavail * f.bsize; },
}) {
  const active = new Set();
  let lastTick = null;
  let integrityDay = null;
  let timer = null;

  const checks = {
    alertsFailed() {
      const n = db.prepare("SELECT COUNT(*) n FROM raw_messages WHERE outcome IN ('Accepted','Unclear') AND (alerted IS NULL OR alerted = 0) AND timestamp > datetime(?, '-24 hours')").get(new Date(now()).toISOString().replace('T', ' ').slice(0, 19)).n;
      return n > 0 ? `${n} alerts (Accepted/Unclear) were not sent to Telegram in the last 24 hours` : null;
    },
    silence() {
      const openSince = getOpenSince();
      const t = now();
      const h = hourOf(t);
      const silenceMs = settings.get('health.silenceMs');
      if (openSince == null || h < settings.get('health.activeHoursFrom') || h >= settings.get('health.activeHoursTo') || t - openSince < silenceMs) return null;
      const row = db.prepare('SELECT MAX(timestamp) t FROM raw_messages').get();
      const last = row && row.t ? dbTime(row.t) : 0;
      return t - last > silenceMs ? `WhatsApp has been connected for ${fmtMin(t - openSince)} and no message has been recorded for ${fmtMin(t - last)}` : null;
    },
    disk() {
      const free = freeBytes();
      return free < settings.get('health.minFreeBytes') ? `Free disk space is ${(free / 1024 ** 3).toFixed(1)} GB (below ${Number((settings.get('health.minFreeBytes') / 1024 ** 3).toFixed(1))} GB)` : null;
    },
    integrity() {
      const t = now();
      if (hourOf(t) < settings.get('health.integrityHour') || integrityDay === dayOf(t)) return active.has('integrity') ? 'The database still has an integrity problem' : null;
      integrityDay = dayOf(t);
      const r = db.prepare('PRAGMA quick_check').get();
      const v = r && Object.values(r)[0];
      return v === 'ok' ? null : `Database integrity check (quick_check) returned: ${String(v).slice(0, 120)}`;
    },
  };

  function tick() {
    const t = now();
    // If the laptop was asleep (the gap between two checks is much larger than usual) we skip this check: the WhatsApp connection comes back and messages arrive late after waking
    const suspended = lastTick !== null && t - lastTick > 2 * settings.get('health.tickMs');
    lastTick = t;
    if (suspended) return;
    for (const [name, run] of Object.entries(checks)) {
      let problem = null;
      try { problem = run(); } catch (err) { console.error(`Health check "${name}" itself failed:`, err.message); continue; }
      if (problem && !active.has(name)) {
        active.add(name);
        try { Promise.resolve(send(`⚠️ Automatic health check: ${problem}`)).catch(() => {}); } catch (_) { /* the alert must never stop the server */ }
      } else if (!problem) {
        active.delete(name);
      }
    }
  }

  function start() {
    // The first check runs after half the check interval (the server settles), then every health.tickMs (read each time, so changing it applies immediately)
    const schedule = (delay) => { timer = setTimeout(() => { tick(); schedule(settings.get('health.tickMs')); }, delay); if (timer.unref) timer.unref(); };
    schedule(settings.get('health.tickMs') / 2);
  }

  return { tick, start, stop: () => clearTimeout(timer) };
}

module.exports = { createHealthMonitor };