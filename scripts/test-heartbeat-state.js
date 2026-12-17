// The periodic report must run even when WhatsApp never connects, and must say the real state.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'index.js'), 'utf8');
assert.strictEqual(src.match(/^\s*startHeartbeat\(\);/gm).length, 1, 'one call');
assert.ok(/^startHeartbeat\(\);\r?\nstartBot\(\);/m.test(src), 'started at boot');
assert.ok(src.includes("waState === 'logged_out'"), 'report shows the real state');
console.log('ok');
