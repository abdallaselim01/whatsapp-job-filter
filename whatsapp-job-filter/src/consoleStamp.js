// Timestamp (machine local time) on the first line of every console.log/error/warn, so server.out.log has a time for every event.
// Installed before consoleRedact so that redaction of session dumps sees the original args.
const pad = (n) => String(n).padStart(2, '0');

function now() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function stampArgs(args) {
  if (typeof args[0] === 'string') {
    const lead = /^\n*/.exec(args[0])[0];
    return [`${lead}[${now()}] ${args[0].slice(lead.length)}`, ...args.slice(1)];
  }
  return [`[${now()}]`, ...args];
}

for (const method of ['log', 'error', 'warn']) {
  const original = console[method].bind(console);
  console[method] = (...args) => original(...stampArgs(args));
}

module.exports = { stampArgs };