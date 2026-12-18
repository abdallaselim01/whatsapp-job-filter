// Secret shapes are masked in console output, and the health server refuses a foreign Host or an Origin.
const path = require('path');
const http = require('http');
const { install, redactSecrets } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'consoleRedact.js'));
const { createHealthServer } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'healthServer.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };

const KEY = 'AIza' + 'x'.repeat(35), GROQ = 'gsk_' + 'y'.repeat(40), TOKEN = 'bot123456789:' + 'A'.repeat(30);
const out = redactSecrets('url https://api.telegram.org/' + TOKEN + '/send key ' + KEY + ' ' + GROQ + ' done');
ok(!out.includes(KEY) && !out.includes(GROQ) && !out.includes('A'.repeat(30)) && out.endsWith('done'), '1) the three secret shapes are masked, other text stays');

const seen = []; const fake = { log() {}, info() {}, warn() {}, error: (...a) => seen.push(a) };
install(fake); fake.error('failed with ' + KEY, { a: 1 });
ok(seen.length === 1 && !String(seen[0][0]).includes(KEY) && seen[0][1].a === 1, '2) console.error is covered and non-text arguments pass through');

const req = (port, headers) => new Promise((res) => { const r = http.request({ host: '127.0.0.1', port, path: '/health', headers, agent: false, timeout: 1500 }, (x) => { x.resume(); x.on('end', () => res(x.statusCode)); }); r.on('error', () => res(null)); r.end(); });
(async () => {
  const net = require('net'); const port = await new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const h = createHealthServer({ getPort: () => port, log: () => {}, logError: () => {} }); await h.start();
  ok((await req(port, {})) === 200, '3) a normal local request is answered');
  ok((await req(port, { Host: 'localhost:' + port })) === 200, '4) localhost as the Host is answered');
  ok((await req(port, { Host: 'evil.example' })) === 403, '5) a foreign Host is refused (DNS rebinding)');
  ok((await req(port, { Origin: 'https://evil.example' })) === 403, '6) a request that names an Origin is refused');
  await h.close();
  if (failed) { console.log(failed + ' failed'); process.exit(1); }
  console.log('all passed');
})();
