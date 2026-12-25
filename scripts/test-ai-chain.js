// Test of the dynamic AI chain (aiChain.js + filter.js) with a fake fetch: no real connection to any provider.
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', 'whatsapp-job-filter');
const tmp = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'aichain-')));
const cfgFile = path.join(tmp, 'ai_chain.json'), envFile = path.join(tmp, '.env');
const CFG = { providers: { groq: { kind: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions', keyEnv: 'GROQ_API_KEY', label: 'Groq' }, gemini: { kind: 'gemini', keyEnv: 'GEMINI_API_KEY', label: 'Gemini' } }, chain: [{ provider: 'groq', model: 'openai/gpt-oss-120b' }, { provider: 'gemini', model: 'gemini-4-hydrogen' }, { provider: 'gemini', model: 'gemini-3.6-flash' }] };
const write = (f, v) => fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const envFull = 'GROQ_API_KEY=a\nGROQ_API_KEY_2=a\nGROQ_API_KEY_3=a\nGROQ_API_KEY_4=a\nGROQ_API_KEY_5=a\nGROQ_API_KEY_6=a\nGEMINI_API_KEY=g\nGEMINI_API_KEY_2=g\nGEMINI_API_KEY_3=g\nTELEGRAM_BOT_TOKEN=x\n';
let passed = 0, failed = 0;
const ok = (c, name) => { if (c) { passed++; console.log('PASS ' + name); } else { failed++; console.log('FAIL ' + name); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { createAiChain } = require(path.join(root, 'src', 'aiChain.js'));
const labels = (c) => c.tiers().map((t) => `${t.label}|${t.model}`);
const quiet = () => {};

(async () => {
  write(cfgFile, CFG); write(envFile, envFull);
  let clock = 1000000; const now = () => clock;
  let alerts = [];
  const mk = (extra = {}) => createAiChain({ configFile: cfgFile, envFile, notify: (m) => alerts.push(m), now, watch: false, log: quiet, ...extra });

  let c = mk();
  const exp = []; for (let n = 1; n <= 6; n++) exp.push(`Groq (Key ${n})|openai/gpt-oss-120b`); for (const m of ['gemini-4-hydrogen', 'gemini-3.6-flash']) for (let n = 1; n <= 3; n++) exp.push(`Gemini (Key ${n})|${m}`);
  ok(JSON.stringify(labels(c)) === JSON.stringify(exp), '1) order = the previous order exactly (Groq 1-6, then Gemini 4 Hydrogen x3, then Gemini 3.6 x3)');

  write(envFile, envFull + 'GROQ_API_KEY_9=a\nGROQ_API_KEY_7=\n'); c.reload();
  ok(c.tiers().length === 13 && c.tiers()[6].label === 'Groq (Key 9)', '2) a new key (number 9) was discovered in place, and the empty key (7) was skipped');

  write(cfgFile, '{ bad json'); const before = c.tiers().length; c.reload(); c.reload();
  ok(c.tiers().length === before && alerts.length === 1, '3) invalid file: the previous chain keeps running and exactly one alert');
  let threw = false; try { mk(); } catch (e) { threw = /is invalid/.test(e.message); }
  ok(threw, '3b) invalid file at startup: a clear error');
  write(cfgFile, CFG); write(envFile, envFull); c.reload(); alerts = [];

  const t0 = c.tiers()[0];
  const e429 = (extra) => Object.assign(new Error('HTTP 429'), { status: 429, ...extra });
  c.reportFailure(t0, e429({ retryAfterMs: 5000, quotaScope: 'minute' }));
  ok(!c.usable().includes(t0) && c.usable().length === 11, '4) per-minute 429 with retry-after 5 s: the tier was skipped');
  clock += 7000;
  ok(c.usable().includes(t0), '4b) it came back automatically after the duration');

  c.reportFailure(t0, e429({ quotaScope: 'day' })); clock += 29 * 60 * 1000;
  ok(!c.usable().includes(t0), '5) daily quota without a hint: skipped for 30 minutes');
  clock += 2 * 60 * 1000; ok(c.usable().includes(t0), '5b) back after 30 minutes');
  c.reportFailure(t0, e429({ retryAfterMs: 10 * 3600 * 1000, quotaScope: 'day' })); clock += 3 * 3600 * 1000 + 2000;
  ok(c.usable().includes(t0), '5c) a 10-hour hint was clipped to the 3-hour cap');

  const gh = c.tiers().filter((t) => t.model === 'gemini-4-hydrogen');
  c.reportFailure(gh[0], { status: 404 }); c.reportFailure(gh[1], { status: 404 });
  ok(gh.every((t) => !c.usable().includes(t)) && alerts.length === 1, '6) 404: the model was skipped on all keys and exactly one alert');
  write(cfgFile, { ...CFG, chain: CFG.chain.concat([{ provider: 'groq', model: 'x/y' }]) }); c.reload();
  ok(gh.every((t) => c.usable().some((u) => u.id === t.id)), '6b) editing ai_chain.json re-enables the model');
  write(cfgFile, CFG); c.reload(); alerts = [];

  const gk = c.tiers().find((t) => t.label === 'Gemini (Key 2)');
  c.reportFailure(gk, { status: 401 }); c.reportFailure(gk, { status: 401 });
  ok(!c.usable().includes(gk) && alerts.length === 1, '7) 401: the key was skipped and exactly one alert');
  clock += 24 * 3600 * 1000; ok(!c.usable().includes(gk), '7b) a wrong key does not come back with time');
  write(envFile, envFull + '# changed\n'); c.reload();
  ok(c.usable().some((u) => u.id === gk.id), '7c) changing .env re-enables the key');

  for (const t of c.tiers()) c.reportFailure(t, e429({ retryAfterMs: 60000, quotaScope: 'minute' }));
  ok(c.usable().length === c.tiers().length, '8) all tiers skipped: all are tried (skipping is not a ban)');
  const one = c.tiers()[3]; c.reportSuccess(one);
  ok(c.usable().length === 1 && c.usable()[0] === one, '9) a successful call clears the tier skip');

  // hot reload with real file watching
  write(cfgFile, CFG); write(envFile, envFull);
  const w = mk({ watch: true, now: Date.now }); await sleep(600);
  write(envFile, envFull + 'GEMINI_API_KEY_4=g\n'); await sleep(2500);
  ok(w.tiers().length === 14, '10) an .env edit loaded automatically without a restart');
  await w.close();

  // the full filter.js with a fake fetch
  process.env.AI_CHAIN_FILE = cfgFile; process.env.AI_ENV_FILE = envFile;
  write(envFile, 'GROQ_API_KEY=a\nGROQ_API_KEY_2=a\nGEMINI_API_KEY=g\n');
  const calls = []; const origFetch = global.fetch;
  global.fetch = async (url) => {
    calls.push(url.includes('groq') ? 'groq' : 'gemini');
    if (url.includes('groq')) return { ok: false, status: 429, headers: { get: (h) => (h === 'retry-after' ? '20' : null) }, text: async () => 'Rate limit reached ... tokens per minute (TPM)' };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"listings":[{"is_job_post":true,"decision":"Accepted","reason":"r","excerpt":"e"}]}' }] } }] }) };
  };
  const origErr = console.error, origLog = console.log; console.error = quiet; console.log = quiet;
  require(path.join(root, 'src', 'promptLoader.js')).watchPrompt();
  const { evaluateJobPost } = require(path.join(root, 'src', 'filter.js'));
  const r1 = await evaluateJobPost('test 1'); const n1 = calls.length;
  const r2 = await evaluateJobPost('test 2'); const n2 = calls.length - n1;
  console.error = origErr; console.log = origLog; global.fetch = origFetch;
  ok(!r1.technical_failure && r1.answeredBy === 'Gemini (Key 1) - gemini-4-hydrogen' && n1 === 3, '11) first message: Groq 1 and 2 refused (429) and Gemini replied (3 calls)');
  ok(n2 === 1 && r2.answeredBy === 'Gemini (Key 1) - gemini-4-hydrogen', '12) second message: Groq skipped per retry-after, only one call (no wasted calls)');

  write(cfgFile, CFG); write(envFile, envFull);
  const rr = mk();
  const first = rr.usable()[0];
  rr.reportSuccess(first);
  ok(rr.usable()[0] !== first && rr.usable()[0].model === first.model && rr.usable()[5] === first, '13) rotation: a used key moves to the end of its model');
  const second = rr.usable()[0];
  rr.reportSuccess(second, { remaining: 100, needed: 900, resetMs: 5000 });
  ok(!rr.usable().includes(second) && rr.msUntilFree() === 5000, '14) not enough quota: the key is skipped before being refused');

  // scratch inside test-tmp: deploy.ps1 moves it to the Recycle Bin (no permanent delete)
  console.log(failed === 0 ? `All tests passed (${passed})` : `${failed} tests failed`);
  process.exit(failed === 0 ? 0 : 1);
})();