'use strict';

// Redaction of libsignal output: the library prints the whole encryption session state (privKey / rootKey / chainKey ...) via console.info/warn
// every time a session is closed or opened, and that used to be written as plain text to logs\server.out.log. Here any call of this kind is replaced by one safe line
// that keeps the event itself (the message title) without any session data; everything else (application messages and warnings such as
// "Decrypted message with closed session.") passes through unchanged.
const SESSION_MSG = /^(Closing session|Opening session|Removing old closed session|Session already closed|Session already open|Closing open session|Migrating session)/;

function isObjectArg(a) { return a !== null && (typeof a === 'object' || typeof a === 'function'); }

function install(target = console) {
  if (target.__sessionRedactInstalled) return;
  target.__sessionRedactInstalled = true;
  for (const method of ['log', 'info', 'warn']) {
    const orig = target[method].bind(target);
    target[method] = (...args) => {
      try {
        if (typeof args[0] === 'string' && SESSION_MSG.test(args[0]) && args.slice(1).some(isObjectArg)) {
          return orig(`[libsignal] ${args[0].replace(/[:\s]+$/, '')} (session details redacted)`);
        }
      } catch (_) { /* redaction must never break printing */ }
      return orig(...args);
    };
  }
}

install();
module.exports = { install };