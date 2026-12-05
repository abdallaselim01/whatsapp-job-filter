// Test of the live .env: liveEnv.js (immediate loading without a restart) + its application in telegram.js (recipients and token) with a fake bot: no real message is sent.
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', 'whatsapp-job-filter');
const srcDir = path.join(root, 'src');
const tmp = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'liveenv-')));
const envFile = path.join(tmp, '.env');
const out = console.log.bind(console);
let failed = 0; const ok = (c, m) => { out((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.LIVE_ENV_FILE = envFile;
process.env.TELEGRAM_BOT_TOKEN = 'tok1'; process.env.TELEGRAM_CHAT_ID = '1,2'; process.env.TELEGRAM_DISABLED_CHAT_IDS = '';
process.env.TELEGRAM_OUTBOX_PATH = path.join(tmp, 'outbox.json'); process.env.TELEGRAM_RETRY_SCALE = '0.01';
fs.writeFileSync(envFile, 'TELEGRAM_BOT_TOKEN=tok1\nTELEGRAM_CHAT_ID=1,2\n');

(async () => {
  const { parseEnv, createLiveEnv } = require(path.join(srcDir, 'liveEnv.js'));
  const p = parseEnv('# comment\r\nA=1\r\nexport B="two words"\nC=\'x\'\n  D = 4  \nBAD LINE\n');
  ok(p.A === '1' && p.B === 'two words' && p.C === 'x' && p.D === '4' && Object.keys(p).length === 4, '1) parseEnv: comments, CRLF, quotes, export and spaces');

  const f2 = path.join(tmp, 'second.env'); fs.writeFileSync(f2, 'K=file\n');
  const le = createLiveEnv({ envFile: f2, env: { K: 'process', ONLY_PROC: 'p' }, debounceMs: 100 });
  let fired = 0; le.onChange(() => { fired++; });
  ok(le.get('K') === 'process' && le.get('ONLY_PROC') === 'p', '2) before the first edit: values come from process.env as they were');
  await wait(600);
  fs.writeFileSync(f2, 'K=changed\nNEW=1\n'); await wait(1500);
  ok(le.get('K') === 'changed' && le.get('NEW') === '1' && le.get('ONLY_PROC') === undefined && fired === 1, '3) after the edit: the file is the reference (a key not in it = absent) and the handler was called once');
  fs.writeFileSync(f2, 'K=changed\nNEW=1\n'); await wait(1000);
  ok(fired === 1, '4) rewriting the same content: no actual change');
  await le.close();

  // telegram.js with the live recipients and token
  const sent = []; const tokens = [];
  class FakeBot { constructor(t) { this.t = t; } sendMessage(id, text) { sent.push({ token: this.t, id: String(id) }); return Promise.resolve(); } }
  const mock = (resolved, exports) => { require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }; };
  mock(path.join(srcDir, 'telegramClient.js'), { createBot: (t) => { tokens.push(t); return new FakeBot(t); } });
  mock(path.join(srcDir, 'db.js'), { prepare: () => ({ run: () => {} }) });
  const logs = []; const oldLog = console.log; console.log = (...a) => logs.push(a.join(' '));
  const tg = require(path.join(srcDir, 'telegram.js'));
  const alert = { groupName: 'g', matchingListings: [{ decision: 'Accepted', job_title: 'x', reason: 'r' }], originalText: 't', timestamp: Math.floor(Date.now() / 1000) };
  await tg.sendCombinedAlert(alert);
  ok(JSON.stringify(sent.map((s) => s.id).sort()) === '["1","2"]' && sent.every((s) => s.token === 'tok1'), '5) at the start: the accepted alert goes to recipients 1 and 2 with the first token');
  sent.length = 0;
  await wait(600);
  fs.writeFileSync(envFile, 'TELEGRAM_BOT_TOKEN=tok2\nTELEGRAM_CHAT_ID=3,4,5\nTELEGRAM_DISABLED_CHAT_IDS=4\n'); await wait(1500);
  await tg.sendCombinedAlert(alert);
  ok(JSON.stringify(sent.map((s) => s.id).sort()) === '["3","5"]' && sent.every((s) => s.token === 'tok2'), '6) after editing .env without a restart: recipients 3 and 5 (4 is disabled) and the new token');
  sent.length = 0; await tg.sendSystemMessage('sys');
  ok(sent.length === 1 && sent[0].id === '3', '7) the system message goes to the new owner (the first active recipient)');
  console.log = oldLog;
  ok(logs.some((l) => l.includes('Telegram recipients updated: 2 recipients')) && !logs.some((l) => /\b[345]\b,/.test(l)), '8) one log line with the count and without the Chat IDs');
  sent.length = 0; fs.writeFileSync(envFile, 'TELEGRAM_BOT_TOKEN=tok2\nTELEGRAM_CHAT_ID=\n'); await wait(1500);
  let threw = false; try { await tg.sendCombinedAlert(alert); await tg.sendSystemMessage('x'); } catch (e) { threw = true; }
  ok(!threw && sent.length === 0, '9) all recipients were removed: no sending and no exception');

  // scratch inside test-tmp: deploy.ps1 moves it to the Recycle Bin (no permanent delete)
  out(failed === 0 ? 'All tests passed' : `${failed} tests failed`);
  process.exit(failed === 0 ? 0 : 1);
})();