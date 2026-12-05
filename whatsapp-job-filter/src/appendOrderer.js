// appendOrderer.js: buffers catch-up (append) messages that WhatsApp delivers in scrambled batches,
// then, once the batches stop (quietMs) or the maximum wait (maxMs) is reached, sorts them by original message time and processes them once.
// Live (notify) messages never pass through here. Ordering is by message time only, with no judgment on the text.
function tsOf(msg) {
  const t = msg && msg.messageTimestamp;
  if (typeof t === 'number') return t;
  if (t && typeof t.toNumber === 'function') return t.toNumber();
  return Number(t) || 0;
}

// quietMs/maxMs: a number or a function returning a number (read at use time, so editing settings.json applies immediately)
const val = (x) => (typeof x === 'function' ? x() : x);

function createAppendOrderer({ quietMs, maxMs, process: processFn }) {
  let buffer = [];
  let quietTimer = null;
  let maxTimer = null;
  let chain = Promise.resolve();
  let handler = processFn;

  function flush() {
    clearTimeout(quietTimer); clearTimeout(maxTimer); quietTimer = null; maxTimer = null;
    if (!buffer.length) return chain;
    const batch = buffer; buffer = [];
    const sorted = batch.map((m, i) => ({ m, i })).sort((a, b) => tsOf(a.m) - tsOf(b.m) || a.i - b.i).map((x) => x.m);
    chain = chain.then(() => handler(sorted)).catch((e) => console.error('❌ Error processing catch-up batch:', e && e.message));
    return chain;
  }

  function push(messages) {
    if (!messages || !messages.length) return;
    buffer.push(...messages);
    clearTimeout(quietTimer);
    quietTimer = setTimeout(flush, val(quietMs));
    if (!maxTimer) maxTimer = setTimeout(flush, val(maxMs));
  }

  return { push, flush, setHandler: (fn) => { handler = fn; }, size: () => buffer.length };
}

module.exports = { createAppendOrderer };
