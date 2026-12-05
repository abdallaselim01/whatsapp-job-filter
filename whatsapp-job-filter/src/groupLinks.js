// Group/channel link (added 14 Nov 2026): the group name in a Telegram alert becomes a link that opens the group on WhatsApp.
// The link is fetched live from WhatsApp for every accepted ad, with no storage and no retry. If it fails (timeout or WhatsApp refusal) the name is sent as plain text.
// The link itself is never printed to the log.
const settings = require('./settings');

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// fetchLink(jid) returns the link (an https string) or throws
function createGroupLinks({ registry, fetchLink }) {
  async function get(jid) {
    const g = jid && registry.get(jid);
    if (!g) return null;
    try {
      const link = await withTimeout(Promise.resolve().then(() => fetchLink(jid)), settings.get('groupLinks.fetchTimeoutMs'));
      if (typeof link !== 'string' || !link.startsWith('https://')) throw new Error('invalid link');
      console.log(`🔗 link "${g.name}": fetched`);
      return link;
    } catch (err) {
      console.log(`🔗 link "${g.name}": not fetched (${String((err && err.message) || err).slice(0, 80)})`);
      return null;
    }
  }

  return { get };
}

module.exports = { createGroupLinks };