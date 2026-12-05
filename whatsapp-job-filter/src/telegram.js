// This module sends instant Telegram notifications for each candidate job ad to every active recipient
// Only accepted notifications are broadcast to all subscribed recipients
// System/failure messages are sent only to the account owner (the first active recipient)

const { createBot } = require('./telegramClient');
const db = require('./db');

const liveEnv = require('./liveEnv');

// The token and recipients are read from the live .env (liveEnv): editing them applies without a restart.
let botToken = null;
let botClient = null;
function getBot() {
  const token = liveEnv.get('TELEGRAM_BOT_TOKEN');
  if (!botClient || token !== botToken) { botToken = token; botClient = createBot(token, { timeoutMs: () => ATTEMPT_TIMEOUT_MS() }); }
  return botClient;
}

// TELEGRAM_CHAT_ID can be one number or several separated by commas (,). TELEGRAM_DISABLED_CHAT_IDS: numbers temporarily disabled without removing them from the list.
function parseIds(value) {
  return (value || '').split(',').map((id) => id.trim()).filter(Boolean);
}
function activeChatIds() {
  const disabled = new Set(parseIds(liveEnv.get('TELEGRAM_DISABLED_CHAT_IDS')));
  return parseIds(liveEnv.get('TELEGRAM_CHAT_ID')).filter((id) => !disabled.has(id));
}

// The account owner is the first ID in the active list - and only they receive system/failure messages
const ownerChatId = () => activeChatIds()[0];

let lastRecipients = activeChatIds().join(',');
liveEnv.onChange(() => {
  const now = activeChatIds().join(',');
  if (now === lastRecipients) return;
  lastRecipients = now;
  console.log(`👥 Telegram recipients updated: ${now ? now.split(',').length : 0} recipients`);
});

// Audit log for every message successfully sent on Telegram - in the SQLite database (database.db) instead of telegram_sent.json
const insertLogStmt = db.prepare('INSERT INTO telegram_logs (decision, excerpt, source) VALUES (?, ?, ?)');

// Note: the table has no column for the full message text or the date as text - only excerpt, decision and source
// decision is not always available (e.g. system messages), so null is recorded in that case
function logSentMessage(text, source, decision = null) {
  try {
    insertLogStmt.run(decision, text || '', source);
  } catch (err) {
    console.error('⚠️  Failed to record the message in the audit log (telegram_logs):', err.message);
  }
}

function formatTimestamp(unixSeconds) {
  const date = unixSeconds ? new Date(unixSeconds * 1000) : new Date();
  return date.toLocaleString(require('./timezone').LOCALE, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

// ===================== Reliable sending (added 12 Oct 2026) =====================
// The problem: any internet outage (packet loss, DNS down or power cut) lost the message permanently because sending was a single attempt.
// The fix: (1) two more quick attempts after two and four seconds, (2) if the internet is still down the message is saved in a queue on disk
// (telegram_outbox.json) and sent as soon as the internet returns (an attempt every 5 to 60 seconds), and it stays saved even if the server
// is restarted or the power goes out. Permanent errors (400/401/403/404, such as a blocked bot or a wrong Chat ID) are logged and dropped.
// During an internet outage new messages enter the queue immediately without stalling the pipeline.
const fs = require('fs');
const path = require('path');

const RETRY_SCALE = Number(process.env.TELEGRAM_RETRY_SCALE) || 1; // for testing only
const settings = require('./settings'); // the numbers (timeouts, delays, ages) come from settings.json and update without a restart
const QUICK_RETRY_DELAYS_MS = () => settings.get('telegram.quickRetryDelaysMs').map((d) => d * RETRY_SCALE);
const ATTEMPT_TIMEOUT_MS = () => settings.get('telegram.attemptTimeoutMs') * RETRY_SCALE;
const QUEUE_BACKOFF_MS = () => settings.get('telegram.queueBackoffMs').map((d) => d * RETRY_SCALE);
const OUTBOX_PATH = process.env.TELEGRAM_OUTBOX_PATH || path.join(__dirname, '..', 'telegram_outbox.json');
const LATE_NOTE_AFTER_MS = () => settings.get('telegram.lateNoteAfterMs');
// System messages go stale if delayed too long, so they are dropped after telegram.systemMessageMaxAgeHours; other notifications (ads) wait until telegram.alertMaxAgeHours.
const maxAgeMs = (source) => settings.get(source === 'sendSystemMessage' ? 'telegram.systemMessageMaxAgeHours' : 'telegram.alertMaxAgeHours') * 60 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Send timed out (${ms}ms)`);
      err.code = 'ETIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// transient = worth retrying (network/timeout/Telegram under load). permanent = we drop it.
function isTransient(err) {
  if (!err) return false;
  if (err.code === 'EFATAL' || err.code === 'ETIMEOUT' || err.code === 'EPARSE') return true;
  if (err.code === 'ETELEGRAM') {
    const status = err.response && err.response.statusCode;
    return status === 429 || status >= 500;
  }
  return false;
}

function retryAfterMs(err) {
  const sec = err && err.response && err.response.body && err.response.body.parameters && err.response.body.parameters.retry_after;
  return sec ? Math.min(Number(sec) * 1000, settings.get('telegram.retryAfterMaxMs')) * RETRY_SCALE : null;
}

function loadOutbox() {
  try {
    if (!fs.existsSync(OUTBOX_PATH)) return [];
    const data = JSON.parse(fs.readFileSync(OUTBOX_PATH, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('⚠️  The Telegram queue file is corrupt, it was moved to .corrupt and we started with an empty queue:', err.message);
    try { fs.renameSync(OUTBOX_PATH, `${OUTBOX_PATH}.corrupt`); } catch (e) { /* ignore */ }
    return [];
  }
}

let outbox = loadOutbox();
let netDown = false;
let draining = false;
let drainTimer = null;
let backoffIndex = 0;

function saveOutbox() {
  try {
    const tmp = `${OUTBOX_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(outbox), 'utf8');
    fs.renameSync(tmp, OUTBOX_PATH);
  } catch (err) {
    console.error('⚠️  Failed to save the Telegram queue to disk:', err.message);
  }
}

function scheduleDrain(delayMs) {
  if (drainTimer || draining) return;
  drainTimer = setTimeout(drainOutbox, delayMs);
}

function enqueue(chatId, text, source, decision, entities = null) {
  outbox.push({ chatId, text, source, decision, entities, createdAt: Date.now() });
  saveOutbox();
  scheduleDrain(QUEUE_BACKOFF_MS()[0]);
}

function withLateNote(item) {
  if (Date.now() - item.createdAt < LATE_NOTE_AFTER_MS()) return { text: item.text, entities: item.entities };
  const prefix = `⏰ Delivered late (original prepared ${formatTimestamp(item.createdAt / 1000)}) due to an internet outage\n\n`;
  // The prefix shifts the link's position in the text, so we shift the entities by the same length
  return { text: prefix + item.text, entities: item.entities ? item.entities.map((e) => ({ ...e, offset: e.offset + prefix.length })) : null };
}

async function drainOutbox() {
  drainTimer = null;
  if (draining) return;
  draining = true;
  try {
    while (outbox.length > 0) {
      const item = outbox[0];
      if (Date.now() - item.createdAt > maxAgeMs(item.source)) {
        console.error(`⚠️  Old Telegram message was removed from the queue without being sent (${item.source})`);
        outbox.shift();
        saveOutbox();
        continue;
      }
      try {
        const out = withLateNote(item);
        await withTimeout(getBot().sendMessage(item.chatId, out.text, out.entities ? { entities: out.entities } : {}), ATTEMPT_TIMEOUT_MS());
        logSentMessage(item.text, item.source, item.decision);
        outbox.shift();
        saveOutbox();
        netDown = false;
        backoffIndex = 0;
        console.log(`📤 Sent a message from the Telegram queue (${item.source}) - remaining ${outbox.length}`);
      } catch (err) {
        if (isTransient(err)) {
          netDown = true;
          const backoff = QUEUE_BACKOFF_MS();
      const wait = retryAfterMs(err) || backoff[Math.min(backoffIndex++, backoff.length - 1)];
          scheduleDrain(wait);
          return;
        }
        if (item.entities) { item.entities = null; saveOutbox(); continue; } // the link is the likely cause: send the message without it instead of losing it
        console.error(`⚠️  Telegram message was dropped from the queue because of a permanent error (${item.source}):`, err.message);
        outbox.shift();
        saveOutbox();
      }
    }
    netDown = false;
    backoffIndex = 0;
  } finally {
    draining = false;
  }
}

// Instead of a direct bot.sendMessage: it never throws, and returns true if the message was sent immediately
async function sendReliably(chatId, text, source, decision = null, entities = null) {
  if (!chatId) return false;
  if (netDown) {
    enqueue(chatId, text, source, decision, entities);
    return false;
  }
  let lastErr;
  const quickDelays = QUICK_RETRY_DELAYS_MS();
  for (let attempt = 0; attempt <= quickDelays.length; attempt++) {
    try {
      await withTimeout(getBot().sendMessage(chatId, text, entities ? { entities } : {}), ATTEMPT_TIMEOUT_MS());
      logSentMessage(text, source, decision);
      netDown = false;
      if (outbox.length > 0) {
        // the internet is back: drain the queue immediately without waiting for the timer
        if (drainTimer) { clearTimeout(drainTimer); drainTimer = null; }
        drainOutbox();
      }
      return true;
    } catch (err) {
      lastErr = err;
      if (!isTransient(err)) { if (entities) { entities = null; attempt--; continue; } break; } // permanent rejection with a link: retry without the link
      if (attempt < quickDelays.length) await sleep(retryAfterMs(err) || quickDelays[attempt]);
    }
  }
  if (isTransient(lastErr)) {
    console.error(`⚠️  Telegram is unavailable (${lastErr.message}) - the message was saved in the queue and will be sent as soon as the internet returns (${source})`);
    netDown = true;
    enqueue(chatId, text, source, decision, entities);
  } else {
    console.error(`⚠️  Error sending a message to Chat ID ${chatId}:`, lastErr && lastErr.message);
  }
  return false;
}

// If there are messages stored from before a restart/power cut, we continue sending them after startup
if (outbox.length > 0) {
  console.log(`📤 There are ${outbox.length} stored Telegram messages from before - they will be sent`);
  scheduleDrain(settings.get('telegram.startupDrainDelayMs') * RETRY_SCALE);
}
// Sends the message to all registered Chat IDs immediately in parallel, and records every successful send in the audit log (sending goes through sendReliably: retry + queue on disk).
async function broadcastToAll(message, source, decision = null, entities = null) {
  await Promise.all(activeChatIds().map((id) => sendReliably(id, message, source, decision, entities)));
}
// The group name in the "📍 Group:" line becomes a link (text_link) when the link is available. We use entities instead of parse_mode so the ad text needs no escaping.
// The offset is in UTF-16 units (the same indexing as JavaScript strings). If the name is not in its expected place we return null and the message is sent normally.
function groupLinkEntities(message, groupName, groupLink) {
  if (!groupLink || !groupName) return null;
  const label = '📍 Group: ';
  const at = message.indexOf(label);
  if (at < 0) return null;
  const offset = at + label.length;
  if (message.slice(offset, offset + groupName.length) !== groupName) return null;
  return [{ type: 'text_link', offset, length: groupName.length, url: groupLink }];
}


async function sendSystemMessage(text) {
  const fullMessage = `⚙️ ${text}`;
  await sendReliably(ownerChatId(), fullMessage, 'sendSystemMessage');
}

// Sent when the evaluation fails technically after all retries are exhausted - to the owner only
async function sendTechnicalFailureAlert({ groupName, groupLink = null, originalText, timestamp }) {
  const message =
    `🔴 Alert: a possible ad could not be evaluated\n` +
    `━━━━━━━━━━━━━━━\n` +
    `📍 Group: ${groupName}\n` +
    `🕐 Time: ${formatTimestamp(timestamp)}\n` +
    `⚠️ A technical error prevented this message from being evaluated after several attempts.\n` +
    `You need to review it yourself manually:\n` +
    `━━━━━━━━━━━━━━━\n\n` +
    `📄 Message text:\n${originalText.slice(0, settings.get('telegram.failureAlertTextMaxChars'))}${originalText.length > settings.get('telegram.failureAlertTextMaxChars') ? '...' : ''}`;

  await sendReliably(ownerChatId(), message, 'sendTechnicalFailureAlert', 'technical_failure', groupLinkEntities(message, groupName, groupLink));
}

// One combined notification for all the listings that produced an opportunity + the full original text of the message
async function sendCombinedAlert({ groupName, groupLink = null, matchingListings, otherListings = [], originalText, timestamp }) {
  const hasAccepted = matchingListings.some((l) => l.decision === 'Accepted');
  const headerIcon = hasAccepted ? '🟢' : '🟡';
  const headerText = hasAccepted ? 'New matching job opportunity/opportunities' : 'Decision(s) that need your review';
  const combinedDecision = hasAccepted ? 'Accepted' : 'Rejected_or_Unclear';

  const summaryLines = matchingListings
    .map((l) => {
      const icon = l.decision === 'Accepted' ? '✅' : '🟡';
      const title = l.job_title ? l.job_title : 'No specific title';
      return `${icon} ${title}: ${l.reason}`;
    })
    .join('\n');

  // The other listings in the same message that were decided (rejected): shown so it does not look as if the rejected ad is the one that passed
  const othersLines = otherListings
    .filter((l) => l && l.decision === 'Rejected')
    .map((l) => `🔴 ${l.job_title ? l.job_title : 'No specific title'}: ${l.reason}`)
    .join('\n');
  const othersBlock = othersLines ? `ℹ️ Other listings in the same message were decided (rejected):\n${othersLines}\n\n` : '';

  // The provider/model that actually did the evaluation (observability) - the same value for all listings inside the same message
  const answeredBy = matchingListings[0]?.answeredBy;

  const message =
    `${headerIcon} ${headerText}\n` +
    `━━━━━━━━━━━━━━━\n` +
    `📍 Group: ${groupName}\n` +
    `🕐 Time: ${formatTimestamp(timestamp)}\n` +
    `━━━━━━━━━━━━━━━\n\n` +
    `${summaryLines}\n\n` +
    othersBlock +
    `━━━━━━━━━━━━━━━\n` +
    `📄 Full original message text:\n${originalText}` +
    (answeredBy ? `\n\n🤖 Evaluated by: ${answeredBy}` : '');

  if (hasAccepted) {
    await broadcastToAll(message, 'sendCombinedAlert', combinedDecision, groupLinkEntities(message, groupName, groupLink));
  } else {
    await sendReliably(ownerChatId(), message, 'sendCombinedAlert', combinedDecision, groupLinkEntities(message, groupName, groupLink));
  }
}

module.exports = { sendSystemMessage, sendTechnicalFailureAlert, sendCombinedAlert };
