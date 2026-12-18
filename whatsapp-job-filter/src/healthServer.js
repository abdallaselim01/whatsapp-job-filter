// Health endpoint (/health) on localhost; the port (HEALTH_PORT in .env) changes live without a restart: the new server opens first, and if the port is busy the old one keeps running.
// The watchdog, deploy.ps1 and stop-server.ps1 read the same port from .env.
// /inflight returns {"inFlight":N} (work in the middle of processing), and the watchdog waits for zero before any requested restart/stop.
const http = require('http');

function createHealthServer({ getPort, getInFlight = () => 0, getStatus = () => ({}), host = '127.0.0.1', log = console.log, logError = console.error }) {
  let srv = null;
  let current = null;
  // The server answers this computer only, but a web page can still send it a request: one that points its own hostname at 127.0.0.1
  // (DNS rebinding) carries that hostname in Host, and a browser names its Origin. The watchdog and the scripts send neither.
  const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
  const handler = (req, res) => {
    const host = req.headers.host;
    if ((host !== undefined && !LOOPBACK_HOST.test(host)) || req.headers.origin !== undefined) {
      res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('forbidden'); return;
    }
    const route = (req.url || '').split('?')[0];
    if (route === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
    // /health = the process is alive (the watchdog restarts on it) | /status = the state of the WhatsApp connection itself
    if (route === '/status') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(getStatus())); return; }
    if (route === '/inflight') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ inFlight: getInFlight() })); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  };

  function bind(port) {
    return new Promise((resolve) => {
      const next = http.createServer(handler);
      next.once('error', (e) => { logError(`health server error (port ${port}): ${e.message}`); resolve(false); });
      next.listen(port, host, () => {
        next.on('error', (e) => logError(`health server error (port ${port}): ${e.message}`));
        const old = srv;
        srv = next;
        current = port;
        log(`🩺 health endpoint on port ${port} (/health and /inflight)`);
        if (old) { old.close(); if (old.closeIdleConnections) old.closeIdleConnections(); }
        resolve(true);
      });
    });
  }

  return {
    start: () => bind(getPort()),
    refresh: () => { const p = getPort(); return p === current ? Promise.resolve(true) : bind(p); },
    port: () => current,
    close: () => new Promise((resolve) => { if (!srv) return resolve(); if (srv.closeAllConnections) srv.closeAllConnections(); srv.close(() => resolve()); }),
  };
}

module.exports = { createHealthServer };