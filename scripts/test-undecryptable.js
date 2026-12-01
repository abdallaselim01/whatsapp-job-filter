// Test of the recording of messages that could not be decrypted (undecryptable.js): an in-memory database, nothing real is touched.
const path = require('path');
const fs = require('fs');
// better-sqlite3 is installed in whatsapp-job-filter\node_modules (not next to scripts); if it is not there (staging folder) we try the normal resolve
const dbModule = path.join(__dirname, '..', 'whatsapp-job-filter', 'node_modules', 'better-sqlite3');
const Database = require(fs.existsSync(dbModule) ? dbModule : 'better-sqlite3');
const { createUndecryptable } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'undecryptable.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };

const db = new Database(':memory:');
db.exec('CREATE TABLE raw_messages (id INTEGER PRIMARY KEY, raw_text TEXT, source TEXT, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP, jid TEXT, msg_id TEXT, sender TEXT, msg_type TEXT, msg_time DATETIME, upsert_type TEXT, outcome TEXT, decided_by TEXT, reason TEXT, alerted INTEGER, detail TEXT, decided_at DATETIME)');
const toSqlUtc = (ts) => (Number(ts) > 0 ? new Date(Number(ts) * 1000).toISOString().slice(0, 19).replace('T', ' ') : null);
const u = createUndecryptable({ db, toSqlUtc });

const stub = (id, reason = 'No session found to decrypt message') => ({ key: { id, remoteJid: 'g1@g.us', participant: 'p1@lid' }, messageStubType: 2, messageStubParameters: [reason], messageTimestamp: 1795179658 });
ok(u.isStub(stub('A1')) === true, '1) a placeholder message caused by a decryption failure: recognized');
ok(u.isStub(stub('A2', 'Message absent from node')) === false, '2) "nothing to decrypt" is not a decryption failure: not recorded');
ok(u.isStub({ key: { id: 'T1' }, message: { conversation: 'text' } }) === false && u.isStub(null) === false, '3) a regular or empty message: not a placeholder message');
ok(u.isStub({ key: { id: 'S1' }, messageStubType: 20 }) === false, '4) another system message type (not CIPHERTEXT): not recorded');

ok(u.record({ msg: stub('A1'), groupName: 'Group 1', jid: 'g1@g.us', upsertType: 'notify' }) === true, '5) first time: a new row was recorded');
const r = db.prepare("SELECT * FROM raw_messages WHERE msg_id='A1'").get();
ok(r.outcome === 'undecryptable' && r.decided_by === 'system:decrypt' && r.alerted === 0 && r.raw_text === '' && r.source === 'Group 1' && r.jid === 'g1@g.us' && r.sender === 'p1@lid' && r.msg_type === 'undecryptable' && r.upsert_type === 'notify' && r.msg_time === '2026-11-20 13:00:58' && /No session found/.test(r.reason), '6) the row has all the fields and a ready decision (no row without a decision)');
ok(u.record({ msg: stub('A1'), groupName: 'Group 1', jid: 'g1@g.us', upsertType: 'notify' }) === false && db.prepare("SELECT COUNT(*) n FROM raw_messages WHERE msg_id='A1'").get().n === 1, '7) WhatsApp sent the same placeholder message again: not duplicated');
ok(u.markRecovered('NOPE') === 0 && u.markRecovered(null) === 0, '8) a regular message has no undecryptable row: nothing changes');
ok(u.markRecovered('A1') === 1 && db.prepare("SELECT outcome FROM raw_messages WHERE msg_id='A1'").get().outcome === 'undecryptable_recovered', '9) the message arrived decrypted: the row was marked recovered');
ok(u.markRecovered('A1') === 0, '10) marking recovered again: no effect');
ok(u.record({ msg: stub('A1'), groupName: 'Group 1', jid: 'g1@g.us', upsertType: 'notify' }) === true, '11) if the message is sent as a placeholder again after being marked recovered: it is recorded again (nothing is lost)');

// timing measurement: detail has how many seconds passed since the last connection open (null if the connection was closed)
ok(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='A1' ORDER BY id LIMIT 1").get().detail === '{"sinceOpenS":null}', '11a) without connection timing: detail = {"sinceOpenS":null}');
u.record({ msg: stub('D1'), groupName: 'Group 1', jid: 'g1@g.us', upsertType: 'notify', sinceOpenSec: 42 });
ok(JSON.parse(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='D1'").get().detail).sinceOpenS === 42, '11b) 42 seconds after the connection opened: recorded in detail');
u.record({ msg: stub('D2'), groupName: 'Group 1', jid: 'g1@g.us', upsertType: 'notify', sinceOpenSec: NaN });
ok(JSON.parse(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='D2'").get().detail).sinceOpenS === null, '11c) a non-numeric value: null, not NaN');

// a message with missing data (no timestamp or participant) must not break everything
ok(u.record({ msg: { key: { id: 'B1' }, messageStubType: 2, messageStubParameters: ['x'] }, groupName: 'G', jid: 'g2@g.us', upsertType: null }) === true && db.prepare("SELECT msg_time, sender FROM raw_messages WHERE msg_id='B1'").get().sender === 'g2@g.us', '12) without timestamp/participant: recorded (time null, sender = the group)');
const longMsg = stub('C1', 'x'.repeat(1000)); u.record({ msg: longMsg, groupName: 'G', jid: 'g1@g.us' });
ok(db.prepare("SELECT length(reason) n FROM raw_messages WHERE msg_id='C1'").get().n === 300, '13) a long reason: truncated to 300 characters');
const long2 = { key: { id: 'L1', remoteJid: 'g1@g.us' }, messageStubType: 2, messageStubParameters: ['e'], messageTimestamp: { toNumber: () => 1795179700 } };
u.record({ msg: long2, groupName: 'G', jid: 'g1@g.us' });
ok(db.prepare("SELECT msg_time t FROM raw_messages WHERE msg_id='L1'").get().t === '2026-11-20 13:01:40', '14) a timestamp in Long form (toNumber): converted correctly');

// measuring the sender session state (describeSender): a synthetic session folder inside test-tmp (deploy.ps1 moves it to the Recycle Bin)
const { describeSender } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'undecryptable.js'));
const sdir = path.join(__dirname, '..', 'test-tmp', 'undec_' + Date.now());
fs.mkdirSync(sdir, { recursive: true });
for (const f of ['session-111_1.0.json', 'session-111_1.5.json', 'session-222_1.0.json', 'lid-mapping-999.json', 'lid-mapping-111_reverse.json', 'sender-key-g1@g.us--111_1--0.json', 'sender-key-g1@g.us--222_1--0.json', 'sender-key-g2@g.us--333_1--0.json']) fs.writeFileSync(path.join(sdir, f), '{}');
const u2 = createUndecryptable({ db, toSqlUtc, sessionDir: sdir });
const kmsg = (id, participant, participantAlt) => ({ key: { id, remoteJid: 'g1@g.us', participant, participantAlt }, messageStubType: 2, messageStubParameters: ['No session found to decrypt message'], messageTimestamp: 1795179658 });
u2.record({ msg: kmsg('M1', '111@lid', '999@s.whatsapp.net'), groupName: 'G', jid: 'g1@g.us', upsertType: 'notify', sinceOpenSec: 7 });
const d1 = JSON.parse(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='M1'").get().detail);
ok(d1.sinceOpenS === 7 && d1.addr === 'lid' && d1.alt === true && d1.lidSess === 2 && d1.pnSess === 0 && d1.mapFwd === true && d1.mapRev === true && d1.senderKey === true, '15) a LID sender with a number: all fields measured correctly (two LID sessions, no number session, mapping in both directions, the group key exists)');
u2.record({ msg: kmsg('M2', '333@lid'), groupName: 'G', jid: 'g1@g.us' });
const d2 = JSON.parse(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='M2'").get().detail);
ok(d2.addr === 'lid' && d2.alt === false && d2.lidSess === 0 && d2.pnSess === null && d2.mapFwd === null && d2.mapRev === false && d2.senderKey === false, '16) a LID sender with no session, no mapping and no key in this group: zero/false, and the unknown number is null (no guessing)');
u2.record({ msg: kmsg('M3', '999@s.whatsapp.net'), groupName: 'G', jid: 'g1@g.us' });
const d3 = JSON.parse(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='M3'").get().detail);
ok(d3.addr === 'pn' && d3.lidSess === null && d3.pnSess === 0 && d3.mapFwd === true && d3.mapRev === null && d3.senderKey === null, '17) a sender with a number only: the LID-specific fields are null');
ok(!/111|222|333|999/.test(db.prepare("SELECT detail FROM raw_messages WHERE msg_id IN ('M1','M2','M3')").all().map((r) => r.detail).join('')), '18) no sender number/identifier is stored in detail');
const bad = createUndecryptable({ db, toSqlUtc, sessionDir: path.join(sdir, 'missing') });
ok(bad.record({ msg: kmsg('M4', '111@lid'), groupName: 'G', jid: 'g1@g.us' }) === true && typeof JSON.parse(db.prepare("SELECT detail FROM raw_messages WHERE msg_id='M4'").get().detail).diagErr === 'string', '19) the session folder is not available: the row is still recorded and detail has diagErr');
ok(JSON.stringify(describeSender({ msg: kmsg('M5', '111@lid'), jid: 'g1@g.us' })) === '{}', '20) without sessionDir: no measurement (detail as it was)');

console.log(failed === 0 ? 'All tests passed' : `${failed} tests failed`);
process.exit(failed === 0 ? 0 : 1);