// Live .env: any edit applies without a restart. Until the first edit the values are process.env as dotenv loaded them at startup (so send-test behavior does not change),
// and after the first edit the file is the reference (a key removed from it counts as absent). Handlers (onChange) are called once per actual content change.
const fs = require('fs');
const path = require('path');

function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || m[1].startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function createLiveEnv({ envFile, env = process.env, watch = true, debounceMs = 500 }) {
  let values = null;
  let lastText = null;
  try { lastText = fs.readFileSync(envFile, 'utf8'); } catch (_) { /* no file: values come from process.env */ }
  const listeners = [];

  function refresh() {
    let text;
    try { text = fs.readFileSync(envFile, 'utf8'); } catch (_) { return; }
    if (text === lastText) return;
    lastText = text;
    values = parseEnv(text);
    for (const cb of listeners) {
      try { cb(); } catch (err) { console.error('Error in .env change handler:', err.message); }
    }
  }

  let watcher = null;
  if (watch) {
    const chokidar = require('chokidar');
    let timer = null;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, debounceMs); };
    // persistent:false so watching never keeps any process (such as tests) from exiting
    watcher = chokidar.watch(envFile, { ignoreInitial: true, persistent: false });
    watcher.on('add', schedule).on('change', schedule);
  }

  return {
    get: (name) => (values || env)[name],
    onChange: (cb) => { listeners.push(cb); },
    refresh,
    close: () => (watcher ? watcher.close() : Promise.resolve()),
  };
}

const live = createLiveEnv({ envFile: process.env.LIVE_ENV_FILE || path.join(__dirname, '..', '.env') });

module.exports = { createLiveEnv, parseEnv, get: live.get, onChange: live.onChange };