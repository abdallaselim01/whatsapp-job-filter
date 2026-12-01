// Test: the ad fingerprint is fully literal (one different character = a different ad). Uses a fake in-memory database.
const path = require('path');
const store = new Set();
const fakeDb = { prepare(sql) {
  if (/SELECT 1/.test(sql)) return { get: (h) => (store.has(h) ? { 1: 1 } : undefined) };
  if (/INSERT/.test(sql)) return { run: (h) => { store.add(h); } };
  if (/DELETE/.test(sql)) return { run: (h) => { store.delete(h); } };
  return { get() {}, run() {} };
} };
const dbPath = require.resolve(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'db.js'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const { isDuplicate, markAsSeen, unmarkAsSeen } = require(path.join(__dirname, '..', 'whatsapp-job-filter', 'src', 'dedupe.js'));
let failed = 0; const ok = (c, n) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) failed++; };
const base = 'مطلوب مبرمج للعمل عن بعد - الراتب 5000 - للتواصل 0123456789';
markAsSeen(base);
ok(isDuplicate(base), '1) exactly the same text = duplicate');
ok(!isDuplicate(base + ' '), '2) an extra trailing space = different');
ok(!isDuplicate(base.replace('مبرمج', 'مبرمجه')), '3) one extra letter in a word = different');
ok(!isDuplicate(base.replace('0123456789', '0123456780')), '4) a phone number differing in the last digit = different');
ok(!isDuplicate(base.replace('-', '–')), '5) a different punctuation mark = different');
ok(!isDuplicate(base.replace('مطلوب', 'مطلوب!')), '6) an extra exclamation mark = different');
ok(!isDuplicate('مطلوب مبرمج للعمل عن بعد - الراتب 5000 - للتواصل 0123456789'.replace('مبرمج', 'مبرّمج')), '7) different diacritics = different');
markAsSeen('أحمد'); ok(!isDuplicate('احمد'), '9) alef hamza (أ / ا) = different');
markAsSeen('Developer Needed'); ok(!isDuplicate('developer needed'), '11) Developer Needed differs from developer needed');
unmarkAsSeen(base); ok(!isDuplicate(base), '12) unmarkAsSeen still works (for evaluations that fail technically)');
process.stdout.write(failed ? `\n${failed} tests failed\n` : '\nAll tests passed\n'); process.exit(failed ? 1 : 0);