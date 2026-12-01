// Group registry by JID (the group's stable identifier) - added 24 Oct 2026.
// The name is for display and tracking only; monitoring is by JID, so renaming a group stops nothing. File: group_registry.json
const fs = require('fs');

// flushEveryMs: a number or a function returning a number (read on every cycle, so editing settings.json applies without a restart). There is no default here: settings.json is the only source.
function createGroupRegistry({ file, now = () => new Date().toISOString(), flushEveryMs } = {}) {
  const flushDelay = () => Number(typeof flushEveryMs === 'function' ? flushEveryMs() : flushEveryMs);
  if (!(flushDelay() > 0)) throw new Error('createGroupRegistry: flushEveryMs must be set (a positive number)');
  let data = { version: 1, groups: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.groups && typeof parsed.groups === 'object') data = parsed;
  } catch (e) { /* missing or corrupt file: start empty (never stop the system) */ }
  let dirty = false;

  function flush() {
    if (!dirty) return true;
    try {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      dirty = false;
      return true;
    } catch (e) {
      console.error('Could not save the group registry:', e.message);
      return false;
    }
  }

  // registers/updates the group. Returns { name, isNew, renamedFrom, unresolved }
  function observe(jid, subject) {
    if (!jid) return null;
    const clean = typeof subject === 'string' ? subject.trim() : '';
    let g = data.groups[jid];
    if (!g) {
      if (!clean) return { name: jid, isNew: false, renamedFrom: null, unresolved: true };
      g = { name: clean, firstSeen: now(), lastMessageAt: null, nameHistory: [] };
      data.groups[jid] = g;
      dirty = true; flush();
      return { name: clean, isNew: true, renamedFrom: null, unresolved: false };
    }
    if (clean && clean !== g.name) {
      const from = g.name;
      g.nameHistory = [...(g.nameHistory || []), { name: from, until: now() }].slice(-10);
      g.name = clean;
      dirty = true; flush();
      return { name: clean, isNew: false, renamedFrom: from, unresolved: false };
    }
    return { name: g.name, isNew: false, renamedFrom: null, unresolved: false };
  }

  function touch(jid) {
    const g = data.groups[jid];
    if (!g) return;
    g.lastMessageAt = now();
    dirty = true;
  }

  const get = (jid) => data.groups[jid] || null;
  const size = () => Object.keys(data.groups).length;
  const all = () => Object.entries(data.groups).map(([jid, g]) => ({ jid, ...g }));

  const schedule = () => {
    const timer = setTimeout(() => { flush(); schedule(); }, flushDelay());
    if (timer.unref) timer.unref();
  };
  schedule();

  return { observe, touch, get, size, all, flush };
}

module.exports = { createGroupRegistry };