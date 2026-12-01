// Group/channel messages that WhatsApp could not decrypt (Baileys sends a placeholder message without text: messageStubType = CIPHERTEXT).
// Before, they were skipped silently without any row, so we did not know how many messages were being lost. Now a row is recorded in raw_messages with outcome='undecryptable'
// (no AI and no alert), and if the same message later arrives decrypted (WhatsApp retry) the row is marked 'undecryptable_recovered' and the message is processed normally.
// Recording and measurement only: no change in the behavior of other messages. (21 Nov 2026)
// detail in each row = JSON with sinceOpenS: how many seconds passed since the last WhatsApp connection open (null = the connection was closed when the message arrived), so we can tell by measurement whether failures cluster after a reconnect.
// Extra measurement (23 Nov 2026): at the time of each failure we record the state of the sender's keys in the session store (booleans and counts only, with no phone number or identifier) so the cause can be determined by measurement before any fix:
// addr = the form of the sender address in the message (lid/pn), alt = whether WhatsApp sent the other address, lidSess/pnSess = number of Signal session files for the sender in each form (null = this address is unknown),
// mapFwd/mapRev = whether the number<->LID mapping file exists (null = unknown), senderKey = whether the group sender key exists. Read-only; if reading fails, recording continues (diagErr).
const fs = require('fs');
const CIPHERTEXT = 2; // proto.WebMessageInfo.StubType.CIPHERTEXT
const ABSENT_TEXT = 'Message absent from node'; // nothing to decrypt in the first place (not a decryption failure)

const userOf = (j) => String(j || '').split('@')[0].split(':')[0];
function describeSender({ msg, jid, sessionDir, readdir = fs.readdirSync }) {
  if (!sessionDir) return {};
  try {
    const k = (msg && msg.key) || {};
    const p = String(k.participant || '');
    const alt = String(k.participantAlt || '');
    const isLid = (j) => j.endsWith('@lid');
    const isPn = (j) => j.endsWith('@s.whatsapp.net');
    const lid = isLid(p) ? userOf(p) : isLid(alt) ? userOf(alt) : '';
    const pn = isPn(p) ? userOf(p) : isPn(alt) ? userOf(alt) : '';
    const names = readdir(sessionDir);
    const count = (prefix) => { let n = 0; for (const f of names) if (f.startsWith(prefix)) n++; return n; };
    return {
      addr: isLid(p) ? 'lid' : isPn(p) ? 'pn' : null,
      alt: Boolean(alt),
      lidSess: lid ? count('session-' + lid + '_') : null,
      pnSess: pn ? count('session-' + pn + '_') : null,
      mapFwd: pn ? names.includes('lid-mapping-' + pn + '.json') : null,
      mapRev: lid ? names.includes('lid-mapping-' + lid + '_reverse.json') : null,
      senderKey: lid && jid ? count('sender-key-' + jid + '--' + lid + '_') > 0 : null,
    };
  } catch (e) {
    return { diagErr: String((e && e.code) || 'error').slice(0, 30) };
  }
}

function createUndecryptable({ db, toSqlUtc, sessionDir }) {
  const findOpen = db.prepare("SELECT id FROM raw_messages WHERE msg_id = ? AND outcome = 'undecryptable' LIMIT 1");
  const insert = db.prepare(
    "INSERT INTO raw_messages (raw_text, source, jid, msg_id, sender, msg_type, msg_time, upsert_type, outcome, decided_by, reason, alerted, detail, decided_at) " +
    "VALUES ('', ?, ?, ?, ?, 'undecryptable', ?, ?, 'undecryptable', 'system:decrypt', ?, 0, ?, CURRENT_TIMESTAMP)"
  );
  const recover = db.prepare(
    "UPDATE raw_messages SET outcome = 'undecryptable_recovered', reason = ?, decided_at = CURRENT_TIMESTAMP WHERE msg_id = ? AND outcome = 'undecryptable'"
  );

  // placeholder message caused by a decryption failure (not "nothing to decrypt")
  function isStub(msg) {
    if (!msg || Number(msg.messageStubType) !== CIPHERTEXT) return false;
    const reason = String((msg.messageStubParameters || [])[0] || '');
    return reason !== ABSENT_TEXT;
  }

  // returns true if a new row was recorded, and false if the same message was already recorded (WhatsApp retries, so it sends the same placeholder more than once)
  function record({ msg, groupName, jid, upsertType, sinceOpenSec }) {
    const id = msg.key && msg.key.id;
    if (id && findOpen.get(id)) return false;
    const ts = typeof msg.messageTimestamp === 'number' ? msg.messageTimestamp : msg.messageTimestamp && msg.messageTimestamp.toNumber ? msg.messageTimestamp.toNumber() : null;
    const reason = String((msg.messageStubParameters || [])[0] || '').slice(0, 300);
    insert.run(groupName, jid || null, id || null, (msg.key && msg.key.participant) || jid || null, toSqlUtc(ts), upsertType || null, reason, JSON.stringify({ sinceOpenS: Number.isFinite(sinceOpenSec) ? sinceOpenSec : null, ...describeSender({ msg, jid, sessionDir }) }));
    return true;
  }

  // returns the number of rows that were marked (0 in the normal case)
  function markRecovered(msgId) {
    if (!msgId) return 0;
    return recover.run('arrived later decrypted (WhatsApp retry)', msgId).changes;
  }

  return { isStub, record, markRecovered };
}

module.exports = { createUndecryptable, describeSender };