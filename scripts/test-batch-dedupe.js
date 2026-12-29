'use strict';
const assert = require('assert');
const path = require('path');
const src = path.join(__dirname, '..', 'whatsapp-job-filter', 'src');
const { createBatchDedupe } = require(path.join(src, 'batchDedupe.js'));

const isStub = (m) => m.stub === true;
const stub = { key: { id: 'A' }, stub: true };
const clear = { key: { id: 'A' }, message: { conversation: 'x' } };
const run = (batch) => { const dup = createBatchDedupe(isStub); return batch.filter((m) => !dup(m)); };

assert.deepStrictEqual(run([stub, clear]), [stub, clear], 'recovered copy in the same batch is processed');
assert.deepStrictEqual(run([clear, stub]), [clear], 'late stub after the clear copy is dropped');
assert.deepStrictEqual(run([clear, clear]), [clear], 'real duplicates are still dropped');
assert.deepStrictEqual(run([stub, clear, clear]), [stub, clear]);
console.log('OK batch dedupe');
