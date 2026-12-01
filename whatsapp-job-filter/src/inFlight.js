'use strict';

// Counter of work that is in the middle of processing (a batch of messages arriving from WhatsApp, an AI evaluation, a pending technical retry). It is exposed on /inflight so the watchdog
// can wait for a quiet moment before any requested restart or stop, so a matching message is not lost mid-evaluation (measured once: 20 Nov 2026).
function createInFlight() {
  let n = 0;
  return {
    // begin() returns a done function; calling it more than once has no effect
    begin() { n += 1; let closed = false; return () => { if (!closed) { closed = true; n -= 1; } }; },
    count: () => n,
  };
}

module.exports = { createInFlight };