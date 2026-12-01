// The system's numeric settings (timeouts, retry counts, limits, intervals) live in one settings.json file that refreshes automatically without a restart.
// The file is the only source of values (no duplicated defaults in code); the SCHEMA here is for validation only: a missing key, a wrong type, or an unknown key = a clear error.
// At startup: an invalid file = an error that stops startup with a clear message. At runtime: an invalid file = the previous values keep running, and a single alert is sent if the file is still invalid after alerts.settingsInvalidDelayMs.
// This delay prevents a false alert during deploys: the old server sees the new settings.json (with new keys) before it is replaced by the new code, and the restart happens in less than the delay.
// Semantic decisions (what gets accepted) are not here: they are in prompt.md.
const fs = require('fs');
const path = require('path');

const ms = { min: 0 };
const count = { int: true, min: 0 };
const SCHEMA = {
  'ai.chainPasses': { int: true, min: 1, max: 10 },
  'ai.passPauseMs': ms, 'ai.passPauseRateLimitMs': ms, 'ai.requestTimeoutMs': { min: 1000 },
  'ai.minuteBlockDefaultMs': ms, 'ai.minuteBlockMaxMs': ms, 'ai.dayBlockDefaultMs': ms, 'ai.dayBlockMaxMs': ms,
  'ai.techRetryDelayMs': ms, 'ai.techRetryMax': count,
  'preFilter.minTextLength': count, 'preFilter.standaloneLinkMinText': count,
  'telegram.quickRetryDelaysMs': { list: true, min: 0 }, 'telegram.attemptTimeoutMs': { min: 1000 },
  'telegram.queueBackoffMs': { list: true, min: 1, nonEmpty: true }, 'telegram.lateNoteAfterMs': ms,
  'telegram.systemMessageMaxAgeHours': { min: 0 }, 'telegram.alertMaxAgeHours': { min: 0 },
  'groupLinks.fetchTimeoutMs': { min: 1000 },
  'whatsapp.downtimeThresholdMs': ms, 'whatsapp.downtimeGraceMs': ms, 'whatsapp.reconnectBaseMs': { min: 100 },
  'whatsapp.reconnectMaxMs': { min: 100 }, 'whatsapp.appendQuietMs': ms, 'whatsapp.appendMaxMs': ms, 'whatsapp.channelResubscribeDefaultMs': { min: 60000 },
  'heartbeat.statsTailMaxBytes': { int: true, min: 1048576 }, 'telegram.retryAfterMaxMs': ms, 'telegram.startupDrainDelayMs': { min: 0 }, 'telegram.failureAlertTextMaxChars': { int: true, min: 100 },
  'whatsapp.channelResubscribeMinMs': { min: 1000 }, 'whatsapp.channelResubscribeFactor': { min: 0.1, max: 1 }, 'whatsapp.connectTimeoutMs': { min: 1000 }, 'whatsapp.keepAliveIntervalMs': { min: 1000 }, 'logs.recycleTimeoutMs': { min: 1000 },
  'heartbeat.hours': { list: true, nonEmpty: true, int: true, min: 0, max: 23 }, 'heartbeat.minGapMs': ms,
  'maintenance.startDelayMs': ms, 'maintenance.checkEveryMs': { min: 60000 }, 'maintenance.jobTimeoutMs': { min: 60000 },
  'maintenance.dbBackup.maxAgeHours': { min: 1 }, 'maintenance.dbBackup.keep': { int: true, min: 1 },
  'maintenance.sessionBackup.maxAgeHours': { min: 1 }, 'maintenance.sessionBackup.keep': { int: true, min: 1 },
  'maintenance.decisionsExport.maxAgeHours': { min: 1 }, 'maintenance.decisionsExport.keep': { int: true, min: 1 }, 'maintenance.decisionsExport.settleMs': ms,
  'maintenance.statsLog.rotateBytes': { int: true, min: 1048576 }, 'maintenance.statsLog.keepTailBytes': { int: true, min: 524288 }, 'maintenance.statsLog.keep': { int: true, min: 1 },
  'maintenance.dupHashes.keepDays': { int: true, min: 1 }, 'maintenance.dupHashes.everyHours': { min: 1 },
  'guard.alertMinGapMs': ms, 'guard.exitDelayMs': ms, 'guard.rejectionLimit': { int: true, min: 1 }, 'guard.rejectionWindowMs': { min: 1000 },
  'alerts.settingsInvalidDelayMs': ms,
  'alerts.logoutReminderMs': { min: 3600000 },
  'restart.idleWaitMaxMs': ms, 'restart.idleStableMs': ms, 'restart.idlePollMs': { min: 100 },
  'health.tickMs': { min: 60000 }, 'health.silenceMs': { min: 60000 },
  'health.activeHoursFrom': { int: true, min: 0, max: 23 }, 'health.activeHoursTo': { int: true, min: 1, max: 24 },
  'health.minFreeBytes': ms, 'health.integrityHour': { int: true, min: 0, max: 23 },
  'groupRegistry.flushEveryMs': { min: 1000 }, 'maintenance.jobMaxBufferBytes': { int: true, min: 1048576 },
  'watchdog.logTrimBytes': { int: true, min: 65536 }, 'watchdog.logKeepLines': { int: true, min: 100 }, 'watchdog.serverLogRotateBytes': { int: true, min: 1048576 }, 'watchdog.pendingNoticeMaxAgeHours': { min: 1 },
  'logs.baileysRotateBytes': { min: 1 }, 'logs.baileysMaxRunBytes': { min: 1 }, 'logs.keepRotations': { int: true, min: 1 },
};

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

function validate(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('The file is not a JSON object');
  const flat = flatten(cfg);
  for (const key of Object.keys(flat)) if (!SCHEMA[key]) throw new Error(`unknown key: ${key}`);
  for (const [key, rule] of Object.entries(SCHEMA)) {
    if (!(key in flat)) throw new Error(`missing key: ${key}`);
    const v = flat[key];
    const items = rule.list ? v : [v];
    if (rule.list && (!Array.isArray(v) || (rule.nonEmpty && v.length === 0))) throw new Error(`${key}: must be a list of numbers${rule.nonEmpty ? ' that is not empty' : ''}`);
    for (const x of items) {
      if (typeof x !== 'number' || !Number.isFinite(x)) throw new Error(`${key}: must be a number`);
      if (rule.int && !Number.isInteger(x)) throw new Error(`${key}: must be an integer`);
      if (rule.min !== undefined && x < rule.min) throw new Error(`${key}: below the minimum ${rule.min}`);
      if (rule.max !== undefined && x > rule.max) throw new Error(`${key}: above the maximum ${rule.max}`);
    }
  }
  if (flat['health.activeHoursFrom'] >= flat['health.activeHoursTo']) throw new Error('health.activeHoursFrom must be lower than activeHoursTo');
  if (flat['maintenance.statsLog.keepTailBytes'] >= flat['maintenance.statsLog.rotateBytes']) throw new Error('maintenance.statsLog: keepTailBytes must be lower than rotateBytes');
  if (flat['ai.minuteBlockDefaultMs'] > flat['ai.minuteBlockMaxMs'] || flat['ai.dayBlockDefaultMs'] > flat['ai.dayBlockMaxMs']) throw new Error('ai: a default is larger than its cap');
}

function createSettings({ file, notify = () => {}, watch = true, log = console.log, debounceMs = 500, alertDelayMs = null }) {
  let flat = null;
  let lastText = null;
  let invalidAlerted = false;
  let invalidTimer = null;
  let latestErr = null;
  const delayMs = () => (alertDelayMs !== null ? alertDelayMs : flat['alerts.settingsInvalidDelayMs']);
  function sendInvalid() {
    invalidAlerted = true;
    try { Promise.resolve(notify(`settings.json is invalid (${latestErr.message}). The previous values are still in effect.`)).catch(() => {}); } catch (_) { /* the alert must never stop anything */ }
  }

  function load(initial) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(text);
      validate(parsed);
      if (text !== lastText || initial) { flat = flatten(parsed); if (!initial) log('🔁 settings.json reloaded'); }
      lastText = text;
      invalidAlerted = false;
      clearTimeout(invalidTimer); invalidTimer = null; // fixed before the delay: no alert
    } catch (err) {
      if (initial) throw new Error(`settings.json is invalid: ${err.message}`);
      log(`❌ settings.json is invalid (${err.message}) - the previous values are still in effect`);
      latestErr = err;
      if (!invalidAlerted && !invalidTimer) {
        const d = delayMs();
        if (d <= 0) sendInvalid();
        else { invalidTimer = setTimeout(() => { invalidTimer = null; sendInvalid(); }, d); if (invalidTimer.unref) invalidTimer.unref(); }
      }
    }
  }
  load(true);

  let watcher = null;
  if (watch) {
    const chokidar = require('chokidar');
    let timer = null;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(() => load(false), debounceMs); };
    // persistent:false so watching never keeps the tests from finishing
    watcher = chokidar.watch(file, { ignoreInitial: true, persistent: false });
    watcher.on('add', schedule).on('change', schedule);
  }

  return {
    get(key) {
      if (!(key in flat)) throw new Error(`unknown setting: ${key}`);
      return flat[key];
    },
    reload: () => load(false),
    close: () => { clearTimeout(invalidTimer); invalidTimer = null; return watcher ? watcher.close() : Promise.resolve(); },
  };
}

const live = createSettings({
  file: process.env.SETTINGS_FILE || path.join(__dirname, '..', 'settings.json'),
  notify: (text) => require('./telegram').sendSystemMessage(text),
});

module.exports = { createSettings, validate, SCHEMA, get: live.get };