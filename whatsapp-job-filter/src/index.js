require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
require('./consoleStamp'); // timestamp on every log line (must come before consoleRedact)
require('./consoleRedact'); // redacts libsignal session dumps (encryption keys) from server.out.log - see consoleRedact.js
const pino = require('pino');
const { baileysLogger } = require('./baileysLogger'); // custom logger for Baileys (warn+ in logs\baileys-warn.log) instead of silent
const qrcode = require('qrcode-terminal');
const QRCode = require('qrcode');

// The QR page refreshes automatically (the server runs without a window, so there is no terminal to scan from)
const QR_HTML_FILE = path.join(__dirname, '..', '..', 'logs', 'wa-qr.html');
function writeQrPage(qr) {
  QRCode.toDataURL(qr, { width: 520, margin: 2 }).then((url) => {
    const html = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="4"><title>WhatsApp QR</title></head>' +
      '<body style="font-family:sans-serif;text-align:center;background:#fff"><h2>Scan the code from WhatsApp: Linked devices > Link a device</h2>' +
      '<img src="' + url + '" width="520" height="520"><p>This page refreshes automatically every 4 seconds - ' + new Date().toLocaleTimeString() + '</p></body></html>';
    fs.writeFileSync(QR_HTML_FILE, html, 'utf-8');
  }).catch((e) => console.error('Failed to create the QR page:', e.message));
}
function writeQrConnectedPage() {
  try {
    if (!fs.existsSync(QR_HTML_FILE)) return;
    fs.writeFileSync(QR_HTML_FILE, '<!doctype html><html><head><meta charset="utf-8"><title>WhatsApp</title></head><body style="font-family:sans-serif;text-align:center"><h2>✅ WhatsApp linked successfully, you can close this page</h2></body></html>', 'utf-8');
  } catch (e) { /* ignore */ }
}
const { watchPrompt } = require('./promptLoader');
const liveEnv = require('./liveEnv');
const { createHealthServer } = require('./healthServer');
const { createLogoutReminder } = require('./logoutReminder');
let waState = 'connecting'; // connecting | open | closed | logged_out (shown on /status)
const logoutReminder = createLogoutReminder({ send: (msg) => sendSystemMessage(msg), intervalMs: () => settings.get('alerts.logoutReminderMs') });
const inFlight = require('./inFlight').createInFlight(); // work in the middle of processing: /inflight exposes it to the watchdog before any requested restart
const settings = require('./settings');
const { evaluateJobPost, getPrimaryModelInfo } = require('./filter');
const { sendSystemMessage, sendTechnicalFailureAlert, sendCombinedAlert } = require('./telegram');
require('./processGuard').createProcessGuard({ send: (msg) => sendSystemMessage(msg) }).install(); // safety net: any unhandled error is logged and alerted (processGuard.js)
const { logJobPost } = require('./storage');
const { isDuplicate, markAsSeen, unmarkAsSeen } = require('./dedupe');
const { isStandaloneLink } = require('./preFilter');
const { logRawMessage, toSqlUtc } = require('./rawLogger');
const { createAppendOrderer } = require('./appendOrderer');
const appendOrderer = createAppendOrderer({ quietMs: () => settings.get('whatsapp.appendQuietMs'), maxMs: () => settings.get('whatsapp.appendMaxMs'), process: async () => {} });
const { setOutcome, markErrorIfUndecided } = require('./decisionLog');
const undecryptable = require('./undecryptable').createUndecryptable({ db: require('./db'), toSqlUtc, sessionDir: require('path').join(__dirname, '..', 'session_baileys') });
const { isStructurallyExcluded } = require('./structuralExclusionCheck');
const { logStatEvent } = require('./statsLogger');
const { createGroupRegistry } = require('./groupRegistry');
const groupRegistry = createGroupRegistry({ file: require('path').join(__dirname, '..', 'group_registry.json'), flushEveryMs: () => settings.get('groupRegistry.flushEveryMs') });
// The current WhatsApp connection (updated on every reconnect) - used to fetch the group link at alert time
let activeSock = null;
let waOpenSince = null; // time the WhatsApp connection last opened (null = closed), used by the health check
const { createGroupLinks } = require('./groupLinks');
const groupLinks = createGroupLinks({
  registry: groupRegistry,
  fetchLink: async (jid) => {
    if (!activeSock) throw new Error('No WhatsApp connection');
    if (jid.endsWith('@newsletter')) {
      const m = await activeSock.newsletterMetadata('jid', jid);
      const code = m && (m.invite || (m.thread_metadata && m.thread_metadata.invite));
      if (!code) throw new Error('The channel has no invite code');
      return 'https://whatsapp.com/channel/' + code;
    }
    const code = await activeSock.groupInviteCode(jid);
    if (!code) throw new Error('No invite code');
    return 'https://chat.whatsapp.com/' + code;
  },
});

// Monitoring covers all groups by JID and they are registered automatically in group_registry.json

watchPrompt();

const groupNameCache = new Map();
let hasNotifiedStart = false;
let reconnectAttempts = 0;

// Long-downtime alert - the logic is in downtimeMonitor.js (testable with a fake clock and timers):
// - After 10 minutes of downtime + a 2-minute grace period, if the connection is still down, one critical alert is sent. The grace period prevents
//   "offline" and "back" from arriving together the moment the laptop wakes from Sleep (seen on 19 Oct 2026).
// - "Connection restored" is sent if the critical alert was sent, or if the actual outage duration by the real clock exceeded 10 minutes (including Sleep,
//   by design since 15 Aug 2026), together with the duration. Normal quick reconnects send nothing.
const { createDowntimeMonitor } = require('./downtimeMonitor');
const downtimeMonitor = createDowntimeMonitor({
  send: (msg) => sendSystemMessage(msg),
  thresholdMs: () => settings.get('whatsapp.downtimeThresholdMs'),
  graceMs: () => settings.get('whatsapp.downtimeGraceMs'), // grace period before the critical alert
});

// Automatic health check (healthMonitor.js): a Telegram alert only when a new problem appears (unsent alerts, abnormal silence, disk, database integrity)
const { createHealthMonitor } = require('./healthMonitor');
createHealthMonitor({ db: require('./db'), send: (msg) => sendSystemMessage(msg), getOpenSince: () => waOpenSince }).start();

// Automatic maintenance in catch-up style (maintenanceJobs.js): database backup, WhatsApp session backup, daily decisions export; a failure = one alert
const { createMaintenance } = require('./maintenanceJobs');
createMaintenance({ root: path.join(__dirname, '..', '..'), db: require('./db'), send: (msg) => sendSystemMessage(msg) }).start();

// System status report (heartbeat): the send hours come from settings.json -> heartbeat.hours (currently 9:00 and 21:00, every 12 hours) and apply without a restart
const { msUntilNext, previousBoundary } = require('./heartbeatSchedule');
const heartbeatCounters = { received: 0, evaluated: 0, accepted: 0, rejected: 0, unclear: 0, technicalFailures: 0, notJobPost: 0, duplicates: 0 };
let heartbeatWindowStart = new Date();

// TKT Section 21 (scaling/performance risk): the maximum number of bytes we read from the end of stats_log.jsonl instead of reading the whole file.
// 16 MB is enough to cover far more than the 12-hour heartbeat window even at the highest observed message rate
// (8 MB was added when the window doubled from 6 to 12 hours on 6 Aug 2026),
// and it prevents any chance of loading the bloated log file entirely into RAM over time (memory crash risk).
// Maximum size when reading the tail of the stats file: settings.json -> heartbeat.statsTailMaxBytes

function formatClockLabel(date) {
  let hours = date.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${hours}:00 ${ampm}`;
}

function msUntilNextBoundary() {
  return msUntilNext(new Date(), settings.get('heartbeat.hours'));
}

// New function to record excluded messages moment by moment (append)
function logFilteredOutMessage(text, reason, groupName) {
  try {
    const outPath = path.join(__dirname, '..', 'filtered_out_messages.txt');
    const timestamp = new Date().toLocaleString('en-US', { timeZone: require('./timezone').TIMEZONE });
    const entry = `[${timestamp}] 📍 Group: ${groupName}\n🛑 Exclusion reason: ${reason}\n📄 Original text:\n${text}\n\n--- separator ---\n\n`;
    fs.appendFileSync(outPath, entry, 'utf8');
  } catch (err) {
    console.error('❌ Error writing an excluded message to the file:', err.message);
  }
}

// TKT Section 21: a "bounded" read of the last part of the log file instead of reading the whole file into memory.
// We open the file, compute its size, and read only the last maxBytes bytes of it (or the whole file if it is smaller than that).
// The first line after the start point may be cut off (a partial line) if we started from the middle of the file, so we discard it.
function readLogTail(filePath, maxBytes = settings.get('heartbeat.statsTailMaxBytes')) {
  let fd;
  try {
    const stats = fs.statSync(filePath);
    const fileSize = stats.size;
    const readSize = Math.min(fileSize, maxBytes);
    const startPosition = fileSize - readSize;

    const buffer = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buffer, 0, readSize, startPosition);

    let content = buffer.toString('utf-8');
    // If we started from the middle of the file (not the beginning), the first line may be cut off - we discard it so JSON.parse does not break
    if (startPosition > 0) {
      const firstNewline = content.indexOf('\n');
      content = firstNewline === -1 ? '' : content.slice(firstNewline + 1);
    }
    return content.split('\n').filter(Boolean);
  } catch (err) {
    console.error('❌ Error in the bounded read from stats_log.jsonl:', err.message);
    return [];
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

function sendHeartbeatReport() {
  // Report period: end = now, start = the previous heartbeat boundary (from settings.json)
  const windowEnd = new Date();
  const windowStart = previousBoundary(windowEnd, settings.get('heartbeat.hours'));

  // Read from stats_log.jsonl directly (instead of in-memory counters) to guarantee accuracy even if the server was restarted
  // at any time - relying on the log is the source of truth.
  // We read only the bounded tail (readLogTail); the file is rotated by size from maintenanceJobs.js (statsLog) while keeping its tail,
  // so the heartbeat window (12 hours) is always inside the part that is read.
  const STATS_PATH = path.join(__dirname, '..', 'stats_log.jsonl');
  let received = 0, evaluated = 0, accepted = 0, rejected = 0, unclear = 0, notJobPost = 0, duplicates = 0, technicalFailures = 0;
  const logLines = readLogTail(STATS_PATH);
  for (const line of logLines) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const t = new Date(entry.timestamp);
    if (t < windowStart || t >= windowEnd) continue;
    switch (entry.bucket) {
      case 'raw_message_received': received += 1; break;
      case 'ai_evaluated': evaluated += 1; break;
      case 'excluded_not_job_post': notJobPost += 1; break;
      case 'excluded_duplicate': duplicates += 1; break;
      case 'technical_failure': technicalFailures += 1; break;
      case 'final_decision':
        if (entry.decision === 'Accepted') accepted += 1;
        else if (entry.decision === 'Unclear') unclear += 1;
        else rejected += 1;
        break;
    }
  }

  const accountedFor = accepted + rejected + unclear + notJobPost + duplicates;
  logStatEvent('heartbeat_report', {
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    received, evaluated, accepted, rejected, unclear, notJobPost, duplicates, technicalFailures,
  });
  sendSystemMessage(
    `Heartbeat\n\n` +
    `🕛 ${formatClockLabel(windowStart)} ➔ ${formatClockLabel(windowEnd)}\n\n` +
    `📨 Messages: ${received}\n` +
    `🤖 Evaluated (AI): ${evaluated} (total accounted: ${accountedFor})\n\n` +
    `✅ Accepted: ${accepted}\n` +
    `❌ Rejected: ${rejected}\n` +
    `🟡 Unclear: ${unclear}\n` +
    `🚫 Not a job post: ${notJobPost}\n` +
    `♻️ Duplicates: ${duplicates}\n\n` +
    (waState === 'open' ? `🟢 Status: connected` : waState === 'logged_out' ? `🔴 Status: logged out, scan a new QR code (scripts\\relink-whatsapp.ps1)` : `🟠 Status: disconnected`)
  );
}

function startHeartbeat() {
  heartbeatWindowStart = new Date();
  // Defensive protection (added 16 Aug 2026) against sending the heartbeat twice close together. We noticed a heartbeat
  // sent twice only one minute apart (nearly identical data) - the first timer fired one minute before the 9 AM boundary
  // (probably because of Node/libuv timer drift after the device came back from Sleep close to the exact hour boundary),
  // then it re-armed itself correctly on the exact 9:00 boundary a minute later. This protection prevents the duplicate send
  // without cancelling the original schedule or missing any legitimate heartbeat - the correct second timer still sends normally.
  let lastHeartbeatFiredAt = 0;
  function scheduleNext() {
    setTimeout(() => {
      const now = Date.now();
      if (now - lastHeartbeatFiredAt >= settings.get('heartbeat.minGapMs')) {
        lastHeartbeatFiredAt = now;
        sendHeartbeatReport();
      } else {
        console.log('   ⏭️ Ignored a duplicate heartbeat (less than heartbeat.minGapMs after the previous one) - probably timer drift');
      }
      scheduleNext();
    }, msUntilNextBoundary());
  }
  scheduleNext();
}

// Register the group by JID and update the name if it changed (24 Oct 2026). silent=true for bulk registration on connect.
function registerGroup(jid, subject, { silent = false } = {}) {
  const r = groupRegistry.observe(jid, subject);
  if (!r) return subject || null;
  if (r.unresolved) return r.name;
  groupNameCache.set(jid, r.name);
  if (!silent && r.isNew) {
    console.log(`🆕 New group added to monitoring automatically: ${r.name}`);
    logStatEvent('group_discovered', { groupName: r.name });
  }
  if (r.renamedFrom) {
    console.log(`✏️ Group renamed: "${r.renamedFrom}" ← "${r.name}"`);
    logStatEvent('group_renamed', { groupName: r.name, previousName: r.renamedFrom });
  }
  return r.name;
}

const isChannelJid = (jid) => typeof jid === 'string' && jid.endsWith('@newsletter');
// The channel name comes as an object { text } in WhatsApp metadata (not a plain string like a group), so we extract it from every possible shape.
const channelNameOf = (m) => {
  if (!m) return null;
  const n = m.name && typeof m.name === 'object' ? m.name.text : m.name;
  const t = m.thread_metadata && m.thread_metadata.name && m.thread_metadata.name.text;
  const v = (typeof n === 'string' && n.trim()) ? n : t;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

async function getGroupName(sock, jid) {
  if (groupNameCache.has(jid)) return groupNameCache.get(jid);
  try {
    if (isChannelJid(jid)) {
      const meta = await sock.newsletterMetadata('jid', jid);
      return registerGroup(jid, channelNameOf(meta));
    }
    const metadata = await sock.groupMetadata(jid);
    return registerGroup(jid, metadata.subject);
  } catch (err) {
    const known = groupRegistry.get(jid);
    return known ? known.name : null;
  }
}

// Channels (newsletters): there is no API that lists followed channels, so we subscribe to live updates of the channels registered in the registry (+ invite codes in CHANNEL_INVITE_CODES). A subscription has a duration, so we renew it.
let channelSubTimer = null;
async function startChannelSubscriptions(sock, { seed = false } = {}) {
  if (channelSubTimer) { clearTimeout(channelSubTimer); channelSubTimer = null; }
  if (seed) {
    const codes = (liveEnv.get('CHANNEL_INVITE_CODES') || '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const code of codes) {
      try {
        const meta = await sock.newsletterMetadata('invite', code);
        if (meta && meta.id) registerGroup(meta.id, channelNameOf(meta));
        else console.error('A channel invite code returned no data:', code);
      } catch (e) { console.error('Could not read the channel from the invite code:', e.message); }
    }
  }
  let nextMs = settings.get('whatsapp.channelResubscribeDefaultMs');
  const channels = groupRegistry.all().filter((g) => isChannelJid(g.jid));
  for (const c of channels) {
    try {
      const r = await sock.subscribeNewsletterUpdates(c.jid);
      const sec = Number(r && r.duration);
      if (seed) console.log('📡 Subscribed to channel "' + c.name + '" - subscription duration (s): ' + (sec || 'unknown'));
      if (sec > 0) nextMs = Math.min(nextMs, Math.max(settings.get('whatsapp.channelResubscribeMinMs'), sec * 1000 * settings.get('whatsapp.channelResubscribeFactor')));
    } catch (e) {
      console.error('Could not subscribe to updates of channel "' + c.name + '":', e.message);
      nextMs = Math.min(nextMs, settings.get('whatsapp.channelResubscribeMinMs')); // the subscription is short-lived: after any failure we retry quickly instead of waiting for the long default
    }
  }
  if (seed) console.log('📡 Registered and subscribed channels: ' + channels.length);
  channelSubTimer = setTimeout(() => startChannelSubscriptions(sock), nextMs);
  if (channelSubTimer.unref) channelSubTimer.unref();
}

// Editing CHANNEL_INVITE_CODES in .env applies immediately without a restart: new codes are read, registered and subscribed.
let lastChannelCodes = liveEnv.get('CHANNEL_INVITE_CODES') || '';
liveEnv.onChange(() => {
  const now = liveEnv.get('CHANNEL_INVITE_CODES') || '';
  if (now === lastChannelCodes) return;
  lastChannelCodes = now;
  if (!activeSock) return;
  console.log('📡 Channel codes changed in .env - applying');
  startChannelSubscriptions(activeSock, { seed: true }).catch((e) => console.error('Could not apply the channel codes:', e.message));
});
// The content type the text came from (not the first key in the message, because the first key is sometimes senderKeyDistributionMessage next to the actual text)
function contentType(message) {
  if (!message) return 'unknown';
  if (message.conversation) return 'conversation';
  if (message.extendedTextMessage && message.extendedTextMessage.text) return 'extendedTextMessage';
  if (message.imageMessage && message.imageMessage.caption) return 'imageMessage';
  if (message.videoMessage && message.videoMessage.caption) return 'videoMessage';
  return Object.keys(message)[0] || 'unknown';
}

function extractText(message) {
  if (!message) return '';
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    ''
  );
}

// Process each listing separately and pass it through all the safety nets
async function processListing(listing, fullTextFallback, groupName, timestamp, journal = []) {
  const text = (listing.excerpt && listing.excerpt.trim().length >= settings.get('preFilter.minTextLength') ? listing.excerpt.trim() : fullTextFallback);

  if (!listing.is_job_post) {
    console.log('   🚫 Excluded: not a job post');
    logStatEvent('excluded_not_job_post', { groupName });
    logFilteredOutMessage(text, 'Excluded: not a job post (AI decision)' + (listing.reason ? ' - ' + listing.reason : ''), groupName);
    heartbeatCounters.notJobPost += 1;
    journal.push({ d: 'NotJob', reason: listing.reason || null, by: listing.answeredBy || null, excerpt: text.slice(0, 160) });
    return;
  }

  // The listing text fingerprint is recorded so the pre-AI duplicate check catches the same text if it is posted again
  markAsSeen(text);

  const evaluation = listing;

  console.log(`   ✅ Decision: ${evaluation.decision} | Reason: ${evaluation.reason}`);

  logJobPost({
    groupName,
    decision: evaluation.decision,
    reason: evaluation.reason,
    jobTitle: evaluation.job_title,
    originalText: text,
    answeredBy: evaluation.answeredBy,
  });
  logStatEvent('final_decision', { groupName, decision: evaluation.decision });
  journal.push({ d: evaluation.decision, reason: evaluation.reason || null, by: evaluation.answeredBy || null, title: evaluation.job_title || null, excerpt: text.slice(0, 160) });
  if (evaluation.decision === 'Accepted') heartbeatCounters.accepted += 1;
  else if (evaluation.decision === 'Unclear') heartbeatCounters.unclear += 1;
  else heartbeatCounters.rejected += 1;

  return evaluation;
}

// Retry of the evaluation when it fails technically (the whole chain failed): instead of sending the message straight to manual review, we retry every 10 seconds up to 6 times (a full minute).
// That minute covers the per-minute request limit window (TPM) on the Groq keys. After the last attempt the technical-failure alert is sent as before.
// The retry enters the same message path (same filters and duplicate check), so if the same text arrived in the meantime and was evaluated, the retry ignores it as a duplicate.
// The queue is in memory only: if the server restarts during that minute, the pending attempts are lost (and the message is not sent for manual review).
const TECH_RETRY_DELAY_MS = () => settings.get('ai.techRetryDelayMs');
const TECH_RETRY_MAX = () => settings.get('ai.techRetryMax');

async function processCandidateText(text, groupName, timestamp, retryAttempt = 0, rawId = null, groupJid = null) {
  if (!text || text.length < settings.get('preFilter.minTextLength')) {
    setOutcome(rawId, { outcome: 'short', by: 'filter:short', reason: 'Under 25 characters' });
    return;
  }
  
  if (isStandaloneLink(text)) {
    logStatEvent('excluded_standalone_link', { groupName });
    logFilteredOutMessage(text, 'Excluded: standalone link without text', groupName);
    setOutcome(rawId, { outcome: 'link', by: 'filter:link', reason: 'Standalone link without text' });
    return;
  }
  
  if (isStructurallyExcluded(text)) {
    console.log(`\n🚫 Structural exclusion of a message in "${groupName}" (group promotion / admin rules / job seeker / service ad / equipment rental) - not sent to the AI`);
    logStatEvent('excluded_structural', { groupName });
    logFilteredOutMessage(text, 'Excluded: structural exclusion (group promotion, admin rules, job seeker, service ad, equipment rental)', groupName);
    setOutcome(rawId, { outcome: 'prefilter', by: 'filter:structural', reason: 'Structural exclusion (group promotion, admin rules, job seeker, service ad, equipment rental)' });
    return;
  }

  // Duplicate-prevention improvement (TKT Section 20): the duplicate check through SQLite now happens here, right before the AI call,
  // instead of after the evaluation in processListing. This prevents wasting AI quota on the same ad when
  // it is posted with exactly the same text in more than one group (the most common pattern in real use - Workflow C).
  if (isDuplicate(text)) {
    console.log(`\n♻️ Duplicate ad in "${groupName}" - ignored before calling the AI (saves quota)`);
    logStatEvent('excluded_duplicate', { groupName });
    heartbeatCounters.duplicates += 1;
    setOutcome(rawId, { outcome: 'duplicate', by: 'filter:duplicate', reason: 'The same text was already recorded today' });
    return;
  }

  // Record the fingerprint of the full text (literal) before calling the AI, so any message with exactly the same text (in any group, on the same calendar day - if it returns on another day it is treated as a new ad)
  // does not reach the AI again. If the evaluation fails technically we remove the fingerprint so the message is retried (no ad is lost because of a fault).
  markAsSeen(text);

  const primaryModel = getPrimaryModelInfo();
  console.log(`\n📩 Possible ad in "${groupName}" - evaluating via ${primaryModel.label}...`);
  let result;
  try {
    result = await evaluateJobPost(text);
  } catch (err) {
    unmarkAsSeen(text);
    throw err;
  }
  const willRetry = result.technical_failure && retryAttempt < TECH_RETRY_MAX();
  if (!willRetry) {
    logStatEvent('ai_evaluated', { groupName, listingsCount: result.listings?.length || 0, answeredBy: result.answeredBy });
    heartbeatCounters.evaluated += 1;
  }

  if (result.technical_failure) {
    unmarkAsSeen(text);
    if (willRetry) {
      const nextAttempt = retryAttempt + 1;
      console.error(`   🔁 Technical evaluation failure (${result.failureReason}) - retry ${nextAttempt}/${TECH_RETRY_MAX()} in ${TECH_RETRY_DELAY_MS() / 1000} seconds`);
      logStatEvent('technical_retry', { groupName, attempt: nextAttempt });
      const endPending = inFlight.begin(); // the pending in-memory attempt counts as work in progress until it finishes
      setTimeout(() => {
        processCandidateText(text, groupName, timestamp, nextAttempt, rawId, groupJid).catch((err) => { console.error('❌ Error in the evaluation retry:', err.message); markErrorIfUndecided(rawId, err.message); }).finally(endPending);
      }, TECH_RETRY_DELAY_MS());
      return;
    }
    console.error(`   ❌ 🚨 Technical failure evaluating the message after ${TECH_RETRY_MAX()} retries: ${result.failureReason}`);
    logStatEvent('technical_failure', { groupName });
    heartbeatCounters.technicalFailures += 1;
    setOutcome(rawId, { outcome: 'technical_failure', by: 'ai:all-models-failed', reason: result.failureReason, alerted: false });
    await sendTechnicalFailureAlert({ groupName, groupLink: await groupLinks.get(groupJid), originalText: text, timestamp });
    setOutcome(rawId, { outcome: 'technical_failure', by: 'ai:all-models-failed', reason: result.failureReason, alerted: true });
    return;
  }

  if (result.listings.length > 1) {
    console.log(`   📌 The AI found ${result.listings.length} separate listings in this message - processing them`);
  }

  const journal = [];

  const evaluations = [];
  for (const listing of result.listings) {
    const evalResult = await processListing({ ...listing, answeredBy: result.answeredBy }, text, groupName, timestamp, journal);
    if (evalResult) evaluations.push(evalResult);
  }

  // Collect all the accepted/unclear listings in the message - send one notification instead of one per listing
  const matchingListings = evaluations.filter((e) => e.decision === 'Accepted' || e.decision === 'Unclear');
  // Decision log: the best result among the listings (Accepted > Unclear > Rejected > other) + each listing's decision if there is more than one
  const best = journal.find((x) => x.d === 'Accepted') || journal.find((x) => x.d === 'Unclear') || journal.find((x) => x.d === 'Rejected') || journal[0];
  const journalRec = {
    outcome: !best ? 'ai_not_job' : best.d === 'NotJob' ? 'ai_not_job' : best.d === 'duplicate' ? 'duplicate' : best.d,
    by: best && best.d === 'duplicate' ? 'filter:duplicate' : 'ai:' + ((best && best.by) || result.answeredBy || '-'),
    reason: best ? best.reason : 'No listings in the AI response',
    detail: journal.length > 1 ? journal : null,
  };
  setOutcome(rawId, { ...journalRec, alerted: false });
  if (matchingListings.length > 0) {
    await sendCombinedAlert({ groupName, groupLink: await groupLinks.get(groupJid), matchingListings, otherListings: evaluations.filter((e) => !matchingListings.includes(e)), originalText: text, timestamp });
    console.log(`   🚀 Combined Telegram notification sent successfully (${matchingListings.length} accepted/unclear)`);
    setOutcome(rawId, { ...journalRec, alerted: true });
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('./session_baileys');

  // We fetch the latest compatible WhatsApp protocol version dynamically from WhatsApp servers themselves (instead of an old fixed version bundled in the library)
  // This is the official fix for the known Baileys "405 Method Not Allowed / Connection Failure" problem when WhatsApp protocols change
  let waVersion;
  try {
    const { version, isLatest } = await fetchLatestBaileysVersion();
    waVersion = version;
    console.log(`ℹ️  WhatsApp protocol version in use: ${version.join('.')} (${isLatest ? 'latest version' : 'older than the latest but available'})`);
  } catch (err) {
    console.error('⚠️  Failed to fetch the latest WhatsApp protocol version, falling back to the built-in default version:', err.message);
  }

  const sock = makeWASocket({
    auth: state,
    version: waVersion,
    logger: baileysLogger, // singleton: not created in here so reconnects do not open new files
    connectTimeoutMs: settings.get('whatsapp.connectTimeoutMs'),
    keepAliveIntervalMs: settings.get('whatsapp.keepAliveIntervalMs'),
    syncFullHistory: true, // request the full history from WhatsApp (the effect on an already-linked session has not been measured)
    shouldSyncHistoryMessage: () => true,
  });
  activeSock = sock;

  sock.ev.on('creds.update', saveCreds);

  // A group name/metadata change: we update the name in the registry and the cache (monitoring is by JID, so reception is not affected)
  sock.ev.on('groups.update', (updates) => {
    for (const u of updates || []) {
      if (u && u.id && u.subject) registerGroup(u.id, u.subject);
    }
  });

  sock.ev.on('newsletter-settings.update', ({ id, update } = {}) => {
    if (id && update && update.name) registerGroup(id, channelNameOf(update));
  });

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('Scan the code with WhatsApp (Settings > Linked devices > Link a device):');
      qrcode.generate(qr, { small: true });
      writeQrPage(qr);
    }

    if (connection === 'open') {
      waOpenSince = Date.now();
      waState = 'open';
      logoutReminder.stop();
      reconnectAttempts = 0;
      writeQrConnectedPage();

      // The connection is back - the monitor cancels the timers and sends "connection restored" if needed (see downtimeMonitor.js)
      downtimeMonitor.onOpen();

      const primaryModel = getPrimaryModelInfo();
      console.log(`✅ Connection ready via WhatsApp (Baileys) - the primary engine is ${primaryModel.label} (${primaryModel.model})`);
      console.log('👀 Monitoring all groups and channels on the account (by JID)');
      sock.groupFetchAllParticipating().then((all) => {
        const list = Object.values(all || {});
        for (const g of list) registerGroup(g.id, g.subject, { silent: true });
        groupRegistry.flush();
        console.log(`📚 Group registry: ${list.length} groups on the account, ${groupRegistry.size()} registered`);
      }).catch((e) => console.error('Could not fetch the group list:', e.message));
      startChannelSubscriptions(sock, { seed: true }).catch((e) => console.error('Could not start the channel subscriptions:', e.message));

      if (!hasNotifiedStart) {
        hasNotifiedStart = true;
        // The startup notification is now dynamic and mentions the engine name that was chosen
        sendSystemMessage('The system started and is monitoring the job groups ✅');
      }
    }

    if (connection === 'close') {
      waOpenSince = null;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      waState = shouldReconnect ? 'closed' : 'logged_out';
      console.error('⚠️ Connection lost, code:', statusCode);
      downtimeMonitor.onClose();
      if (channelSubTimer) { clearTimeout(channelSubTimer); channelSubTimer = null; }

      if (shouldReconnect) {
        const delayMs = Math.min(settings.get('whatsapp.reconnectMaxMs'), settings.get('whatsapp.reconnectBaseMs') * Math.pow(2, reconnectAttempts));
        reconnectAttempts += 1;
        console.log(`🔄 Retrying in ${delayMs / 1000} seconds (attempt number ${reconnectAttempts})...`);
        setTimeout(startBot, delayMs);
      } else {
        console.error('🚨 Logged out from the phone - a new QR code must be scanned from scratch');
        logoutReminder.start('🚨 WhatsApp is logged out: no groups are being watched. To reconnect, run scripts\\relink-whatsapp.ps1 and scan the QR code with your phone.');
      }
    }
  });

  const processUpsertBatchCore = async (messages, type) => {

    // Duplicate-prevention improvement (TKT Section 20 - part 1): a fast in-memory check (transient, reset with every new batch)
    // using msg.key.id to prevent processing the same message twice if WhatsApp/Baileys sent it more than once in the same upsert batch
    // this is a very light check (Set.has) and happens before anything else, even before reading the group or the text
    const processedMessageIds = new Set();

    for (const msg of messages) {
      let rawId = null;
      try {
        const msgId = msg.key?.id;
        if (msgId) {
          if (processedMessageIds.has(msgId)) {
            continue; // the same message was sent more than once in the same batch - ignore the duplicate copy immediately
          }
          processedMessageIds.add(msgId);
        }

        const jid = msg.key.remoteJid;
        if (!jid || !(jid.endsWith('@g.us') || isChannelJid(jid))) continue;
        if (msg.key.fromMe) continue;

        // Monitoring by JID for all groups (24 Oct 2026): no skipping by name; if the name is unknown we use the JID instead of missing the message.
        const groupName = (await getGroupName(sock, jid)) || jid;
        groupRegistry.touch(jid);

        // A message WhatsApp could not decrypt: it is recorded instead of being skipped silently (no AI and no alert). If it later arrives decrypted, the old row is marked and it is processed normally.
        if (undecryptable.isStub(msg)) {
          if (undecryptable.record({ msg, groupName, jid, upsertType: type, sinceOpenSec: waOpenSince ? Math.round((Date.now() - waOpenSince) / 1000) : null })) console.log(`   ⚠️  Message could not be decrypted in "${groupName}" - recorded without evaluation`);
          continue;
        }
        if (msgId && msg.message) undecryptable.markRecovered(msgId);

        const text = extractText(msg.message)?.trim();
        // Ignore empty messages (such as senderKeyDistributionMessage and other protocol messages) - do not record or count them
        if (!text) continue; 
        const timestamp =
          typeof msg.messageTimestamp === 'number'
            ? msg.messageTimestamp
            : msg.messageTimestamp?.toNumber?.() || Math.floor(Date.now() / 1000);

        rawId = logRawMessage({
          groupName,
          jid,
          msgId,
          upsertType: type,
          senderId: msg.key.participant || jid,
          text,
          timestamp,
          msgType: contentType(msg.message),
        });
        logStatEvent('raw_message_received', { groupName, upsertType: type });
        heartbeatCounters.received += 1;

        await processCandidateText(text, groupName, timestamp, 0, rawId, jid);
      } catch (err) {
        console.error('❌ Error processing the message:', err.message);
        markErrorIfUndecided(rawId, err.message);
      }
    }
  };

  // The whole batch counts as work in progress from the first message to the last (even messages that have not started yet)
  const processUpsertBatch = async (messages, type) => {
    const done = inFlight.begin();
    try { await processUpsertBatchCore(messages, type); } finally { done(); }
  };

  appendOrderer.setHandler((msgs) => processUpsertBatch(msgs, 'append'));
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    // notify = live messages (processed immediately); append = catch-up after a disconnection: we collect and sort them by original message time before processing
    if (type !== 'notify' && type !== 'append') return;
    if (type === 'append') {
      console.log(`   🔄 Catching up on ${messages.length} messages after the disconnection (processed in message-time order)...`);
      appendOrderer.push(messages);
      return;
    }
    await processUpsertBatch(messages, type);
  });
}

// The watchdog depends on /health, so we run a lightweight endpoint (on localhost)
function startHealthOnly() {
  const server = createHealthServer({ getPort: () => Number(liveEnv.get('HEALTH_PORT')) || 8787, getInFlight: () => inFlight.count(), getStatus: () => ({ whatsapp: waState, openSince: waOpenSince }) });
  server.start();
  liveEnv.onChange(() => { server.refresh(); }); // a HEALTH_PORT change in .env applies live
}

startHealthOnly();
// The periodic report starts with the process, not with a successful connection, so an outage or logout shows up in it
startHeartbeat();
startBot();
