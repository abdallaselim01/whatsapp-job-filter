// Test of healthServer.js: the port changes live, the old one is closed, and if the new one is busy the old one keeps running. Random ports on localhost only.
const net = require('net');
const http = require('http');
const path = require('path');
const { createHealthServer } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'healthServer.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const get = (port, url = '/health') => new Promise((res) => { const r = http.get({ host: '127.0.0.1', port, path: url, agent: false, timeout: 1500 }, (x) => { let b = ''; x.on('data', (d) => (b += d)); x.on('end', () => res({ code: x.statusCode, body: b })); }); r.on('error', () => res(null)); r.on('timeout', () => { r.destroy(); res(null); }); });

(async () => {
  const [a, b] = [await freePort(), await freePort()];
  let want = a; const logs = [];
  const h = createHealthServer({ getPort: () => want, log: (m) => logs.push(m), logError: (m) => logs.push('ERR ' + m) });
  await h.start();
  let r = await get(a);
  ok(r && r.code === 200 && r.body === 'ok', '1) replies ok on the first port');
  r = await get(a, '/x');
  ok(r && r.code === 404, '2) any path other than /health and /inflight returns 404');

  want = b; await h.refresh();
  const [ra, rb] = [await get(a), await get(b)];
  ok(rb && rb.body === 'ok' && ra === null, '3) after changing the port: the new one works and the old one is closed (without a restart)');

  const blocker = net.createServer().listen(0, '127.0.0.1');
  await new Promise((res) => blocker.once('listening', res));
  const busy = blocker.address().port;
  want = busy; const okBusy = await h.refresh();
  r = await get(b);
  ok(okBusy === false && r && r.body === 'ok' && h.port() === b, '4) the new port is busy: the old one keeps running and an error is logged');
  ok(logs.some((l) => l.startsWith('ERR')), '5) the error was logged');
  blocker.close();

  want = a; await h.refresh(); await h.refresh();
  r = await get(a);
  ok(r && r.body === 'ok' && h.port() === a, '6) going back to the first port works, and calling refresh again has no effect');
  await h.close();
  ok((await get(a)) === null, '7) close shuts the server');
  let n = 3; const h2 = createHealthServer({ getPort: () => a, getInFlight: () => n, log: () => {}, logError: () => {} });
  await h2.start();
  r = await get(a, '/inflight');
  ok(r && r.code === 200 && JSON.parse(r.body).inFlight === 3, '8) /inflight returns the current count (3)');
  n = 0; r = await get(a, '/inflight');
  ok(r && JSON.parse(r.body).inFlight === 0, '9) and the count updates live (0)');
  r = await get(a, '/health');
  ok(r && r.body === 'ok', '10) /health works next to /inflight');
  await h2.close();
  const h3 = createHealthServer({ getPort: () => a, log: () => {}, logError: () => {} });
  await h3.start(); r = await get(a, '/inflight');
  ok(r && JSON.parse(r.body).inFlight === 0, '11) without getInFlight: the default is 0');
  await h3.close();
  process.exit(failed ? 1 : 0);
})();