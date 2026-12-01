// Test of inFlight.js: the counter of work in the middle of processing.
const fs = require('fs');
const path = require('path');
const { createInFlight } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'inFlight.js'));
let failed = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };

const f = createInFlight();
ok(f.count() === 0, '1) the start is zero');
const a = f.begin(); const b = f.begin();
ok(f.count() === 2, '2) begin twice = 2');
a();
ok(f.count() === 1, '3) done decrements by one');
a(); a();
ok(f.count() === 1, '4) a repeated done has no effect (no negative count)');
b();
ok(f.count() === 0, '5) back to zero');

(async () => {
  const g = createInFlight();
  const run = async () => { const done = g.begin(); try { await new Promise((r) => setTimeout(r, 20)); throw new Error('x'); } finally { done(); } };
  const p = run().catch(() => {});
  ok(g.count() === 1, '6) during execution the counter is 1');
  await p;
  ok(g.count() === 0, '7) after an error inside the handler: the counter went back to zero (try/finally)');
  const src = fs.readFileSync(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'index.js'), 'utf8');
  ok(/const processUpsertBatch = async \(messages, type\) => \{\s*const done = inFlight\.begin\(\);\s*try \{ await processUpsertBatchCore\(messages, type\); \} finally \{ done\(\); \}/.test(src), '8) index.js: every message batch is counted (begin/finally)');
  ok(/const endPending = inFlight\.begin\(\);[\s\S]*?\.finally\(endPending\)/.test(src), '9) index.js: the pending technical retry is counted until it finishes');
  ok(/getInFlight: \(\) => inFlight\.count\(\)/.test(src), '10) index.js: /inflight is wired to the counter');
  process.exit(failed ? 1 : 0);
})();