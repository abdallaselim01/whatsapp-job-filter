// Automated test of the reliable Telegram sending logic (src/telegram.js) with a fake bot - sends no real message and never touches database.db
const path = require('path'), fs = require('fs');
const root = path.join(__dirname, '..', 'whatsapp-job-filter');
const srcDir = path.join(root, 'src');
const TMP = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'tgretry-')));
const OUTBOX = path.join(TMP, 'outbox.json'); let resets = 0;
process.env.TELEGRAM_BOT_TOKEN = 'x'; process.env.TELEGRAM_CHAT_ID = '111'; process.env.TELEGRAM_DISABLED_CHAT_IDS = '';
process.env.TELEGRAM_OUTBOX_PATH = OUTBOX; process.env.TELEGRAM_RETRY_SCALE = '0.01';
let behavior = () => Promise.resolve(); const sent = []; let calls = 0; const dbLogs = [];
class FakeBot { sendMessage(id, text) { calls++; return behavior(id, text).then(() => { sent.push(text); }); } }
function mock(resolved, exports) { require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }; }
mock(path.join(srcDir, 'telegramClient.js'), { createBot: () => new FakeBot() });
mock(path.join(srcDir, 'db.js'), { prepare: () => ({ run: (...a) => dbLogs.push(a) }) });
const tgPath = path.join(srcDir, 'telegram.js');
const fresh = () => { delete require.cache[tgPath]; return require(tgPath); };
const netErr = () => Object.assign(new Error('EFATAL: Error: getaddrinfo ENOTFOUND api.telegram.org'), { code: 'EFATAL' });
const tgErr = (status) => Object.assign(new Error(`ETELEGRAM: ${status}`), { code: 'ETELEGRAM', response: { statusCode: status, body: {} } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const readBox = () => (fs.existsSync(OUTBOX) ? JSON.parse(fs.readFileSync(OUTBOX, 'utf8')) : []);
const reset = () => { sent.length = 0; calls = 0; dbLogs.length = 0; if (fs.existsSync(OUTBOX)) fs.renameSync(OUTBOX, `${OUTBOX}.${++resets}`); };
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
(async () => {
  reset(); let tg = fresh();
  await tg.sendSystemMessage('t1'); ok(sent.length === 1 && calls === 1 && readBox().length === 0, '1) direct success');
  reset(); tg = fresh(); let n = 0; behavior = () => (++n <= 2 ? Promise.reject(netErr()) : Promise.resolve());
  await tg.sendSystemMessage('t2'); ok(sent.length === 1 && calls === 3 && readBox().length === 0, '2) failed twice then succeeded with the quick attempts (3 attempts, no queue)');
  reset(); tg = fresh(); behavior = () => Promise.reject(netErr());
  await tg.sendCombinedAlert({ groupName: 'g', matchingListings: [{ decision: 'Accepted', job_title: 'x', reason: 'r' }], originalText: 'job text', timestamp: Math.floor(Date.now() / 1000) });
  ok(sent.length === 0 && calls === 3 && readBox().length === 1, '3a) internet down: 3 attempts then saved in the queue on disk');
  const c0 = calls; await tg.sendSystemMessage('t3b'); ok(calls === c0 && readBox().length === 2, '3b) during the outage the new message entered the queue immediately without attempts');
  behavior = () => Promise.resolve(); await wait(900);
  ok(sent.length === 2 && readBox().length === 0 && sent[0].includes('job text') && sent[1].includes('t3b'), '3c) internet back: the queue was sent in order (FIFO) and emptied');
  ok(dbLogs.length === 2, '3d) the audit log was written only on the actual send');
  reset(); tg = fresh(); behavior = () => Promise.reject(tgErr(403));
  await tg.sendSystemMessage('t4'); ok(calls === 1 && readBox().length === 0, '4) permanent error (403): no retry and no queue');
  reset(); tg = fresh(); behavior = () => Promise.reject(tgErr(429));
  await tg.sendSystemMessage('t5'); ok(readBox().length === 1, '5) 429 (rate limit): treated as transient and saved');
  behavior = () => Promise.resolve(); await wait(900); ok(sent.length === 1 && readBox().length === 0, '5b) sent after the rate limit ended');
  reset(); fs.writeFileSync(OUTBOX, JSON.stringify([{ chatId: '111', text: 'old 5 minutes', source: 'sendCombinedAlert', decision: 'Accepted', createdAt: Date.now() - 5 * 60 * 1000 }]));
  behavior = () => Promise.resolve(); fresh(); await wait(300);
  ok(sent.length === 1 && sent[0].includes('Delivered late') && sent[0].includes('old 5 minutes') && readBox().length === 0, '6) restart: a saved message was sent after startup with the "Delivered late" note');
  reset(); fs.writeFileSync(OUTBOX, JSON.stringify([{ chatId: '111', text: 'old system', source: 'sendSystemMessage', createdAt: Date.now() - 4 * 3600 * 1000 }]));
  fresh(); await wait(300); ok(sent.length === 0 && readBox().length === 0, '7) a system message 4 hours old was dropped without sending');
  reset(); tg = fresh(); behavior = () => new Promise(() => {});
  await tg.sendSystemMessage('t8'); ok(readBox().length === 1, '8) a hanging reply (packet loss): the timeout worked and it was saved in the queue');
  behavior = () => Promise.resolve(); await wait(900); ok(sent.length === 1 && readBox().length === 0, '8b) sent when the connection was fixed');
  reset(); process.stdout.write(failed ? `\n${failed} tests failed\n` : '\nAll tests passed\n'); process.exit(failed ? 1 : 0);
})();