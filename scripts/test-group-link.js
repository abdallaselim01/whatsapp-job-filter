// Automated test of the group link in Telegram alerts (src/groupLinks.js + entities in src/telegram.js) - a fake bot that sends nothing real and never touches database.db or group_registry.json
const path = require('path'), fs = require('fs'), os = require('os');
const root = path.join(__dirname, '..', 'whatsapp-job-filter');
const srcDir = path.join(root, 'src');
const TMP = (fs.mkdirSync(path.join(__dirname, '..', 'test-tmp'), { recursive: true }), fs.mkdtempSync(path.join(__dirname, '..', 'test-tmp', 'grouplink-')));
const OUTBOX = path.join(TMP, 'outbox.json'); let resets = 0;
process.env.TELEGRAM_BOT_TOKEN = 'x'; process.env.TELEGRAM_CHAT_ID = '111'; process.env.TELEGRAM_DISABLED_CHAT_IDS = '';
process.env.TELEGRAM_OUTBOX_PATH = OUTBOX; process.env.TELEGRAM_RETRY_SCALE = '0.01';
let behavior = () => Promise.resolve(); const sent = []; let calls = 0;
class FakeBot { sendMessage(id, text, options = {}) { calls++; return behavior(options).then(() => { sent.push({ text, options }); }); } }
function mock(resolved, exports) { require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }; }
mock(path.join(srcDir, 'telegramClient.js'), { createBot: () => new FakeBot() });
mock(path.join(srcDir, 'db.js'), { prepare: () => ({ run: () => {} }) });
const tgPath = path.join(srcDir, 'telegram.js');
const fresh = () => { delete require.cache[tgPath]; return require(tgPath); };
const tgErr = (status) => Object.assign(new Error(`ETELEGRAM: ${status}`), { code: 'ETELEGRAM', response: { statusCode: status, body: {} } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const readBox = () => (fs.existsSync(OUTBOX) ? JSON.parse(fs.readFileSync(OUTBOX, 'utf8')) : []);
const reset = () => { sent.length = 0; calls = 0; if (fs.existsSync(OUTBOX)) fs.renameSync(OUTBOX, `${OUTBOX}.${++resets}`); };
const nameAt = (m) => { const e = m.options.entities && m.options.entities[0]; return e ? m.text.slice(e.offset, e.offset + e.length) : null; };
const alertArgs = (groupName, groupLink) => ({ groupName, groupLink, matchingListings: [{ decision: 'Accepted', job_title: 'x', reason: 'r' }], originalText: 'job text <b>& "q"', timestamp: Math.floor(Date.now() / 1000) });
let failed = 0; const ok = (c, m) => { process.stdout.write((c ? 'PASS ' : 'FAIL ') + m + '\n'); if (!c) failed++; };
(async () => {
  const URL1 = 'https://chat.whatsapp.com/ABC123';
  reset(); let tg = fresh();
  await tg.sendCombinedAlert(alertArgs('Test Group', URL1));
  ok(sent.length === 1 && nameAt(sent[0]) === 'Test Group' && sent[0].options.entities[0].url === URL1 && sent[0].options.entities[0].type === 'text_link' && sent[0].options.parse_mode === undefined, '1) the name became a link (offset/length correct) and no parse_mode');
  reset(); tg = fresh();
  await tg.sendCombinedAlert(alertArgs('🩺 Jobs 😀 Group', URL1));
  ok(nameAt(sent[0]) === '🩺 Jobs 😀 Group', '2) the name contains emoji (UTF-16) and the offset is still correct');
  reset(); tg = fresh();
  await tg.sendCombinedAlert(alertArgs('Group', null));
  ok(sent.length === 1 && sent[0].options.entities === undefined && sent[0].text.includes('📍 Group: Group'), '3) without a link: the message is as is, without entities');
  reset(); tg = fresh(); let n = 0; behavior = (o) => (o.entities && ++n === 1 ? Promise.reject(tgErr(400)) : Promise.resolve());
  await tg.sendCombinedAlert(alertArgs('Group', URL1));
  ok(sent.length === 1 && calls === 2 && sent[0].options.entities === undefined && readBox().length === 0, '4) Telegram rejected the link (400): sent without it and not lost');
  reset(); tg = fresh(); behavior = () => Promise.reject(Object.assign(new Error('EFATAL: x'), { code: 'EFATAL' }));
  await tg.sendTechnicalFailureAlert({ groupName: 'Failed Group', groupLink: URL1, originalText: 'text', timestamp: 1 });
  const box = readBox(); ok(box.length === 1 && box[0].entities && box[0].entities[0].url === URL1, '5a) internet down: the link was saved in the queue with the message');
  fs.writeFileSync(OUTBOX, JSON.stringify([{ ...box[0], createdAt: Date.now() - 5 * 60 * 1000 }]));
  behavior = () => Promise.resolve(); tg = fresh(); await wait(300);
  ok(sent.some((m) => m.text.includes('Delivered late') && nameAt(m) === 'Failed Group'), '5b) after a restart with the "Delivered late" note: the link is still on the name (the offset shifted correctly)');
  reset(); fs.writeFileSync(OUTBOX, JSON.stringify([{ chatId: '111', text: 'old', source: 'sendCombinedAlert', decision: 'Accepted', createdAt: Date.now() - 5 * 60 * 1000 }]));
  behavior = () => Promise.resolve(); fresh(); await wait(300);
  ok(sent.length === 1 && sent[0].options.entities === undefined && sent[0].text.includes('old'), '5c) an old message in the queue without entities is sent normally (compatible with the old format)');

  // ---- groupLinks + the registry
  const { createGroupRegistry } = require(path.join(srcDir, 'groupRegistry.js'));
  const { createGroupLinks } = require(path.join(srcDir, 'groupLinks.js'));
  const regFile = path.join(TMP, 'registry.json');
  const reg = createGroupRegistry({ file: regFile, flushEveryMs: 3600000 }); reg.observe('g1@g.us', 'Group 1'); reg.observe('g2@g.us', 'Group 2');
  let fetches = 0; let impl = async () => 'https://chat.whatsapp.com/XYZ';
  const gl = createGroupLinks({ registry: reg, fetchLink: (jid) => { fetches++; return impl(jid); } });
  const logs = []; const oldLog = console.log; console.log = (...a) => logs.push(a.join(' '));
  const first = await gl.get('g1@g.us');
  ok(first === 'https://chat.whatsapp.com/XYZ' && fetches === 1, '6) the link is fetched live from WhatsApp');
  impl = async () => 'https://chat.whatsapp.com/NEW'; const second = await gl.get('g1@g.us');
  ok(second === 'https://chat.whatsapp.com/NEW' && fetches === 2, '7) a fresh fetch every time (no storage): the changed link showed up immediately');
  impl = async () => { throw new Error('not-authorized'); };
  ok(await gl.get('g2@g.us') === null && fetches === 3, '8) WhatsApp refused: null (the name is sent as plain text)');
  const stored = reg.get('g1@g.us'); ok(!('link' in stored) && !('linkStatus' in stored) && !('linkCheckedAt' in stored), '9) nothing was stored in the registry');
  impl = async () => 'ftp://bad'; ok(await gl.get('g1@g.us') === null, '10) invalid link: null');
  ok(await gl.get('unknown@g.us') === null && await gl.get(null) === null, '11) unregistered group or empty jid: null without an error');
  console.log = oldLog; ok(!logs.some((x) => x.includes('https://')), '12) the link was not printed to the log');
  reset();
  process.stdout.write(failed ? `\n${failed} tests failed\n` : '\nAll tests passed\n'); process.exit(failed ? 1 : 0);
})();