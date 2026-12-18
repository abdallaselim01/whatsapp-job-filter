'use strict';

// Redaction of libsignal output: the library prints the whole encryption session state (privKey / rootKey / chainKey ...) via console.info/warn
// every time a session is closed or opened, and that used to be written as plain text to logs\server.out.log. Here any call of this kind is replaced by one safe line
// that keeps the event itself (the message title) without any session data; everything else (application messages and warnings such as
// "Decrypted message with closed session.") passes through unchanged.
const SESSION_MSG = /^(Closing session|Opening session|Removing old closed session|Session already closed|Session already open|Closing open session|Migrating session)/;

// Telegram bot token, Google API key, Groq API key: masked wherever they appear in a text that is printed.
const SECRET_PATTERNS = [
  [/bot\d{6,}:[A-Za-z0-9_-]{20,}/g, 'bot<redacted>'],
  [/AIza[0-9A-Za-z_-]{30,}/g, '<redacted-google-key>'],
  [/\bAQ\.[0-9A-Za-z_-]{30,}/g, '<redacted-google-key>'],
  [/\bgsk_[A-Za-z0-9]{30,}/g, '<redacted-groq-key>'],
];
function redactSecrets(text) { for (const [re, to] of SECRET_PATTERNS) text = text.replace(re, to); return text; }

function isObjectArg(a) { return a !== null && (typeof a === 'object' || typeof a === 'function'); }

function install(target = console) {
  if (target.__sessionRedactInstalled) return;
  target.__sessionRedactInstalled = true;
  for (const method of ['log', 'info', 'warn', 'error']) {
    const orig = target[method].bind(target);
    target[method] = (...args) => {
      try {
        if (typeof args[0] === 'string' && SESSION_MSG.test(args[0]) && args.slice(1).some(isObjectArg)) {
          return orig(`[libsignal] ${args[0].replace(/[:\s]+$/, '')} (session details redacted)`);
        }
      } catch (_) { /* redaction must never break printing */ }
      return orig(...args.map((a) => (typeof a === 'string' ? redactSecrets(a) : a)));
    };
  }
}

install();
module.exports = { install, redactSecrets };