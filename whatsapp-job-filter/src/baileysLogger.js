'use strict';

// Custom logger for the Baileys library (it used to be 'silent', so any library-level failure, such as a failed message decryption, was never recorded at all).
// - warn level and above only (warn/error/fatal), in a separate file logs\baileys-warn.log so it does not crowd server.out.log.
// - singleton: makeWASocket is called on every reconnect, so the stream must be created only once.
// - Protection: (1) rotate the file at startup if it exceeds the size limit (moved to a timestamped name, never deleted),
//   (2) a per-run write cap, (3) any failure to open/write the file falls back to silent and never takes the server down.
// Optional environment variables (for testing only): BAILEYS_LOG_FILE, BAILEYS_LOG_ROTATE_BYTES, BAILEYS_LOG_MAX_RUN_BYTES.
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const { pruneRotations } = require('./logRetention');

const LOG_FILE = process.env.BAILEYS_LOG_FILE || path.join(__dirname, '..', '..', 'logs', 'baileys-warn.log');
const settings = require('./settings');
// Limits come from settings.json (logs.*); the test environment variables override them
const ROTATE_BYTES = () => Number(process.env.BAILEYS_LOG_ROTATE_BYTES) || settings.get('logs.baileysRotateBytes');
const MAX_RUN_BYTES = () => Number(process.env.BAILEYS_LOG_MAX_RUN_BYTES) || settings.get('logs.baileysMaxRunBytes');
const KEEP_ROTATIONS = () => settings.get('logs.keepRotations'); // the oldest goes to the Recycle Bin
// Known harmless warnings (Baileys warns when newsletter counters arrive: forwards and reactions, which carry no messages) used to be 82% of the log and hid the real warnings.
const IGNORED_MSGS = ['Unknown newsletter notification child'].map((m) => '"msg":"' + m + '"');

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function rotateIfNeeded() {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > ROTATE_BYTES()) {
      fs.renameSync(LOG_FILE, `${LOG_FILE}.${stamp()}`);
      pruneRotations(LOG_FILE, KEEP_ROTATIONS());
    }
  } catch (_) { /* rotation must never stop anything */ }
}

function create() {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    rotateIfNeeded();
    const dest = pino.destination({ dest: LOG_FILE, sync: true, append: true });
    dest.on('error', () => {}); // a later write error must not become an unhandled 'error' event
    let bytes = 0;
    let capped = false;
    const guarded = {
      write(chunk) {
        try {
          if (capped) return;
          if (IGNORED_MSGS.some((m) => chunk.includes(m))) return;
          bytes += Buffer.byteLength(chunk);
          if (bytes > MAX_RUN_BYTES()) {
            capped = true;
            dest.write(JSON.stringify({ level: 50, time: new Date().toISOString(), msg: 'baileys log cap reached for this run; further lines dropped' }) + '\n');
            return;
          }
          dest.write(chunk);
        } catch (_) { /* ignore */ }
      },
    };
    return pino({ level: 'warn', base: { svc: 'baileys' }, timestamp: pino.stdTimeFunctions.isoTime }, guarded);
  } catch (_) {
    return pino({ level: 'silent' });
  }
}

const baileysLogger = create();
module.exports = { baileysLogger };