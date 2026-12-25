// test-update-deps.js - the version choice and the bookkeeping of scripts/update-deps.js (no network, no installs).
'use strict';
const assert = require('assert');
const { parseVersion, compareVersions, pickVersion, rewriteAllowScripts, planSignature, isDue, cutoffDate } = require('./update-deps');

const DAY = 86400000;
const NOW = Date.parse('2026-12-23T10:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();

// only plain x.y.z is stable: every tagged version is skipped
assert.deepStrictEqual(parseVersion('13.2.0'), [13, 2, 0]);
for (const tagged of ['14.0.0-rc.1', '7.2.4-beta', '1.0.0-alpha.3', '2.0.0-next.1', '3.0.0-canary.5', '1.2', 'latest']) assert.strictEqual(parseVersion(tagged), null, tagged);
assert.ok(compareVersions([13, 10, 0], [13, 9, 9]) > 0 && compareVersions([2, 0, 0], [10, 0, 0]) < 0 === true);

// the newest stable release that is at least 3 days old and newer than the installed one
const time = { created: ago(900), '13.2.0': ago(30), '13.3.0': ago(10), '13.4.0': ago(1), '14.0.0-rc.1': ago(20), '13.2.1-beta.1': ago(8) };
assert.strictEqual(pickVersion('13.2.0', time, NOW, 3), '13.3.0', 'a 1-day-old release waits; a pre-release is never taken');
assert.strictEqual(pickVersion('13.3.0', time, NOW, 3), null, 'nothing newer that is old enough');
assert.strictEqual(pickVersion('13.2.0', { ...time, '14.0.0': ago(5) }, NOW, 3), '14.0.0', 'a new major version is taken too');
assert.strictEqual(pickVersion('13.2.0', { '13.2.0': ago(30), '13.1.0': ago(60) }, NOW, 3), null, 'never goes back');
assert.strictEqual(pickVersion('13.2.0', {}, NOW, 3), null);
assert.strictEqual(pickVersion(null, { '1.0.0': ago(9) }, NOW, 3), '1.0.0', 'a package that is not installed yet gets the newest');

// allowScripts follows the updated package to its new version and keeps every other key and value
const allow = { 'better-sqlite3@13.2.0': false, '@whiskeysockets/baileys@7.0.2': true, 'protobufjs@7.6.6': true };
assert.deepStrictEqual(
  rewriteAllowScripts(allow, [{ name: 'better-sqlite3', from: '13.2.0', to: '13.3.0' }]),
  { 'better-sqlite3@13.3.0': false, '@whiskeysockets/baileys@7.0.2': true, 'protobufjs@7.6.6': true });
assert.deepStrictEqual(rewriteAllowScripts(allow, [{ name: 'pino', from: '1.0.0', to: '2.0.0' }]), allow);
assert.strictEqual(rewriteAllowScripts(undefined, []), undefined);

// the same plan always has the same signature, whatever the order
const a = { name: 'pino', from: '10.3.1', to: '10.4.0' };
const b = { name: 'dotenv', from: '18.0.9', to: '18.0.10' };
assert.strictEqual(planSignature([a, b]), planSignature([b, a]));
assert.notStrictEqual(planSignature([a]), planSignature([a, b]));

// a check is due when the last success is 6 days old
assert.ok(isDue({}, NOW));
assert.ok(!isDue({ lastSuccess: ago(2) }, NOW));
assert.ok(isDue({ lastSuccess: ago(6.5) }, NOW));
// npm --before gets the date that is 3 days back
assert.strictEqual(cutoffDate(NOW, 3), '2026-12-20T10:00:00Z');
assert.strictEqual(cutoffDate(Date.parse('2026-12-25T12:06:00Z'), 3), '2026-12-22T12:06:00Z');
console.log('ok');
