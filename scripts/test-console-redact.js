// Test of consoleRedact. Run: set SRC_DIR=...\src && node scripts\test-console-redact.js
const path = require('path');
const srcDir = process.env.SRC_DIR || path.join(__dirname, '..', 'whatsapp-job-filter', 'src');
const out = [];
for (const m of ['log', 'info', 'warn']) console[m] = (...a) => out.push({ m, a });   // intercept before the module wraps the functions
const mod = require(path.join(srcDir, 'consoleRedact.js'));
let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; process.stdout.write('PASS ' + n + '\n'); } else { fail++; process.stdout.write('FAIL ' + n + ' ' + (x || '') + '\n'); } };
const session = { registrationId: 1, currentRatchet: { rootKey: Buffer.from('SECRETROOT'), ephemeralKeyPair: { privKey: Buffer.from('SECRETPRIV'), pubKey: Buffer.from('p') } }, _chains: { k: { chainKey: { key: Buffer.from('SECRETCHAIN') }, messageKeys: {} } }, indexInfo: { baseKey: Buffer.from('b'), remoteIdentityKey: Buffer.from('r') } };
console.info('Closing session:', session);
console.info('Opening session:', session);
console.warn('Session already closed', session);
console.info('Removing old closed session:', session);
console.info('Closing open session in favor of incoming prekey bundle', session);
const dump = JSON.stringify(out);
check('every session call became one line per call (5 calls)', out.length === 5 && out.every(o => o.a.length === 1 && typeof o.a[0] === 'string'), dump);
check('no secret value and no key name in the output', !/SECRET|privKey|rootKey|chainKey|baseKey|remoteIdentityKey/.test(dump), dump);
check('the event title is preserved (e.g. Closing session)', out[0].a[0].startsWith('[libsignal] Closing session') && out[4].a[0].includes('Closing open session in favor of incoming prekey bundle'), out[0].a[0]);
check('warn stayed warn', out[2].m === 'warn' && out[0].m === 'info');
out.length = 0;
console.warn('Decrypted message with closed session.');
console.info('Migrating session to:', 'v1');
console.log('📋 regular application message', { a: 1 });
console.info('Closing session:');                 // without an object = passes through unchanged
console.info('some other info', session);          // not a session pattern = passes through unchanged
check('application messages and other warnings pass through unchanged', out.length === 5 && out[0].a[0] === 'Decrypted message with closed session.' && out[1].a[1] === 'v1' && out[2].a[1].a === 1 && out[3].a.length === 1 && out[4].a[1] === session);
const before = console.info; mod.install(); check('install twice = no double wrapping', console.info === before);
process.stdout.write(`\n${pass} PASS / ${fail} FAIL\n`); process.exit(fail ? 1 : 0);