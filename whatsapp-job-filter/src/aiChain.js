// Dynamic AI chain: built from ai_chain.json (providers + model order) and the .env keys (discovered automatically: KEY, KEY_2, KEY_3 ... any number).
// Each chain step expands to all of the provider's keys in order, so the actual order is: step 1 x all keys, then step 2 x all keys ...
// Any edit to ai_chain.json or .env loads automatically without a restart. An invalid file = the previous chain keeps running + one alert.
// A tier whose quota is exhausted is skipped temporarily (per the provider's retry-after); a model that returns 404 or a key that returns 401/403 is skipped until the responsible file changes.
// Skipping is a preference, not a ban: if every tier is skipped, all of them are tried so that no ad is lost.
const fs = require('fs');
const path = require('path');
const { parseEnv } = require('./liveEnv');
const settings = require('./settings');

const KINDS = ['openai', 'gemini'];
// Skip durations from settings.json (ai.minuteBlock*, ai.dayBlock*): design values, not measured.

function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new Error('The file is not a JSON object');
  if (!cfg.providers || typeof cfg.providers !== 'object') throw new Error('providers is missing');
  for (const [name, p] of Object.entries(cfg.providers)) {
    if (!p || !KINDS.includes(p.kind)) throw new Error(`${name}: kind must be ${KINDS.join(' or ')}`);
    if (typeof p.keyEnv !== 'string' || !/^[A-Z0-9_]+$/.test(p.keyEnv)) throw new Error(`${name}: keyEnv is invalid`);
    if (typeof p.label !== 'string' || !p.label) throw new Error(`${name}: label is missing`);
    if (p.kind === 'openai' && !(typeof p.url === 'string' && p.url.startsWith('https://'))) throw new Error(`${name}: url must start with https://`);
  }
  if (!Array.isArray(cfg.chain) || cfg.chain.length === 0) throw new Error('chain is empty');
  for (const step of cfg.chain) {
    if (!step || !cfg.providers[step.provider]) throw new Error(`chain: unknown provider (${step && step.provider})`);
    if (typeof step.model !== 'string' || !step.model.trim()) throw new Error('chain: model is missing');
  }
}

// Provider keys: BASE (number 1) then BASE_2, BASE_3 ... in numeric order; empty ones are skipped
function keysFor(base, env) {
  const found = [];
  if (env[base]) found.push({ n: 1, value: env[base] });
  for (const [k, v] of Object.entries(env)) {
    const m = k.match(new RegExp(`^${base}_(\\d+)$`));
    if (!m || !v) continue;
    const n = Number(m[1]);
    if (n === 1 && env[base]) continue;
    found.push({ n, value: v });
  }
  return found.sort((a, b) => a.n - b.n);
}

function createAiChain({ configFile, envFile, notify = () => {}, now = Date.now, watch = true, log = console.log }) {
  let tiers = [];
  let lastConfigText = null;
  let lastEnvText = null;
  const blocks = new Map(); // tier.id -> { kind: 'quota'|'badkey', until, reason }
  const retired = new Set(); // `${provider}:${model}`
  const alerted = new Set();
  const lastUsed = new Map(); // tier.id -> order of last use (spreads load across the keys of one model)
  let useCounter = 0;
  let invalidAlerted = false;

  const say = (text) => { try { Promise.resolve(notify(text)).catch(() => {}); } catch (e) { /* the alert must never stop the system */ } };
  const alertOnce = (key, text) => { if (alerted.has(key)) return; alerted.add(key); say(text); };

  function summary(list) {
    const groups = [];
    for (const t of list) {
      const last = groups[groups.length - 1];
      if (last && last.model === t.model && last.provider === t.provider) last.n++;
      else groups.push({ provider: t.provider, model: t.model, n: 1 });
    }
    return groups.map((g) => `${g.model}×${g.n}`).join(' ← ');
  }

  function build() {
    const configText = fs.readFileSync(configFile, 'utf8');
    const cfg = JSON.parse(configText);
    validateConfig(cfg);
    const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : null;
    const env = envText === null ? process.env : parseEnv(envText);
    const list = [];
    for (const step of cfg.chain) {
      const p = cfg.providers[step.provider];
      for (const k of keysFor(p.keyEnv, env)) {
        list.push({
          id: `${step.provider}_${k.n}:${step.model}`,
          provider: step.provider,
          kind: p.kind,
          url: p.url || null,
          apiKey: k.value,
          model: step.model,
          label: `${p.label} (Key ${k.n})`,
        });
      }
    }
    return { list, configText, envText };
  }

  function reload(initial = false) {
    let built;
    try {
      built = build();
    } catch (err) {
      if (initial) throw new Error(`ai_chain.json or .env is invalid: ${err.message}`);
      log(`❌ AI chain: invalid file (${err.message}) - the previous chain is still running`);
      if (!invalidAlerted) { invalidAlerted = true; say(`ai_chain.json or .env is invalid (${err.message}). The previous chain is still running.`); }
      return false;
    }
    invalidAlerted = false;
    if (built.configText !== lastConfigText) { for (const k of retired) alerted.delete(`retired:${k}`); retired.clear(); }
    if (built.envText !== lastEnvText) {
      for (const [id, b] of [...blocks]) if (b.kind === 'badkey') { blocks.delete(id); alerted.delete(`badkey:${id}`); }
    }
    const before = summary(tiers);
    tiers = built.list;
    lastConfigText = built.configText;
    lastEnvText = built.envText;
    const after = summary(tiers);
    if (initial || before !== after) log(`🔁 AI chain: ${tiers.length} tiers (${after || 'empty'})`);
    return true;
  }

  function isBlocked(t) {
    if (retired.has(`${t.provider}:${t.model}`)) return true;
    const b = blocks.get(t.id);
    if (!b) return false;
    if (b.until <= now()) { blocks.delete(t.id); return false; }
    return true;
  }

  // Available tiers in order; if all are skipped, all are tried (skipping is a preference, not a ban)
  // Model order follows ai_chain.json; within one model the least recently used key goes first
  function usable() {
    const ok = tiers.filter((t) => !isBlocked(t));
    const list = ok.length > 0 ? ok : tiers;
    const step = (t) => `${t.provider}:${t.model}`;
    const order = [...new Set(tiers.map(step))];
    return [...list].sort((a, b) => order.indexOf(step(a)) - order.indexOf(step(b)) || (lastUsed.get(a.id) || 0) - (lastUsed.get(b.id) || 0));
  }

  // Soonest time (ms) a quota-skipped key frees up; Infinity if none
  function msUntilFree() {
    const waits = tiers.map((t) => blocks.get(t.id)).filter((b) => b && b.kind === 'quota').map((b) => Math.max(0, b.until - now()));
    return waits.length ? Math.min(...waits) : Infinity;
  }

  function block(t, kind, ms, reason) {
    const until = ms === Infinity ? Infinity : now() + ms;
    const existing = blocks.get(t.id);
    blocks.set(t.id, { kind, until, reason });
    if (!existing || existing.until <= now()) log(`⏸️ ${t.label} - ${t.model}: skipped ${ms === Infinity ? 'until the settings change' : `${Math.round(ms / 1000)} s`} (${reason})`);
  }

  function reportFailure(t, err) {
    lastUsed.set(t.id, ++useCounter);
    const status = err && err.status;
    if (status === 404) {
      const key = `${t.provider}:${t.model}`;
      if (!retired.has(key)) log(`⏸️ ${t.model}: skipped on all keys of ${t.provider} until ai_chain.json changes (HTTP 404)`);
      retired.add(key);
      alertOnce(`retired:${key}`, `Model ${t.model} on ${t.label.replace(/ \(Key \d+\)/, '')} returned HTTP 404. The system skips it automatically. If it was really retired, update ai_chain.json.`);
    } else if (status === 401 || status === 403) {
      block(t, 'badkey', Infinity, `HTTP ${status}`);
      alertOnce(`badkey:${t.id}`, `${t.label} returned HTTP ${status}. The system skips this key until .env changes.`);
    } else if (status === 402) {
      block(t, 'quota', settings.get('ai.dayBlockDefaultMs'), 'HTTP 402 balance');
    } else if (status === 429) {
      const day = err.quotaScope === 'day';
      const cap = settings.get(day ? 'ai.dayBlockMaxMs' : 'ai.minuteBlockMaxMs');
      const ms = err.retryAfterMs > 0 ? Math.min(err.retryAfterMs + 1000, cap) : settings.get(day ? 'ai.dayBlockDefaultMs' : 'ai.minuteBlockDefaultMs');
      block(t, 'quota', ms, day ? 'daily quota' : 'per-minute quota');
    }
  }

  // quota = { remaining, needed, resetMs } from provider headers: skip a key that cannot fit one more request, before it is refused
  function reportSuccess(t, quota) {
    lastUsed.set(t.id, ++useCounter);
    if (blocks.delete(t.id)) log(`✅ ${t.label} - ${t.model}: working again`);
    if (quota && quota.needed > 0 && quota.resetMs > 0 && quota.remaining < quota.needed) {
      block(t, 'quota', Math.min(quota.resetMs, settings.get('ai.minuteBlockMaxMs')), 'minute quota nearly used up');
    }
  }

  reload(true);
  let watcher = null;
  if (watch) {
    const chokidar = require('chokidar');
    let timer = null;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(() => reload(false), 500); };
    watcher = chokidar.watch([configFile, envFile], { ignoreInitial: true });
    watcher.on('add', schedule).on('change', schedule);
  }

  return { tiers: () => tiers, usable, msUntilFree, reportFailure, reportSuccess, reload: () => reload(false), close: () => (watcher ? watcher.close() : Promise.resolve()) };
}

module.exports = { createAiChain, defaultPaths: () => ({ configFile: process.env.AI_CHAIN_FILE || path.join(__dirname, '..', 'ai_chain.json'), envFile: process.env.AI_ENV_FILE || path.join(__dirname, '..', '.env') }) };