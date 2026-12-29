'use strict';
// Per-batch duplicate filter by message id. A CIPHERTEXT stub does not claim its id: the decrypted copy of the
// same message can sit in the same batch (appendOrderer merges upserts) and must still be processed.
function createBatchDedupe(isStub) {
  const seen = new Set();
  return function isDuplicate(msg) {
    const id = msg && msg.key && msg.key.id;
    if (!id) return false;
    if (seen.has(id)) return true;
    if (!isStub(msg)) seen.add(id);
    return false;
  };
}

module.exports = { createBatchDedupe };
