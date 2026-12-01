// Log rotation leaves an old archive that grows without limit: we keep the newest `keep` rotated copies (named <file>.YYYYMMDD-HHMM[SS]) and the older ones go to the Recycle Bin (never a permanent delete).
// The server runs in a scheduled-task session (non-interactive): if the Recycle Bin does not work there, the file is moved to _old_rotations next to the log instead of staying or being deleted.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const settings = require('./settings');

function oldRotations(file, keep) {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + '.';
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names
    .filter((n) => n.startsWith(prefix) && /^\d{8}-\d{4,6}$/.test(n.slice(prefix.length)))
    .sort()
    .reverse()
    .slice(keep)
    .map((n) => path.join(dir, n));
}

function sendToRecycleBin(paths) {
  return new Promise((resolve) => {
    // Paths are passed in an environment variable: after -Command there is no $args, so the old approach never moved any file to the Recycle Bin
    const script = "Add-Type -AssemblyName Microsoft.VisualBasic; foreach ($p in @($env:RECYCLE_PATHS | ConvertFrom-Json)) { if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } }";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: settings.get('logs.recycleTimeoutMs'), env: { ...process.env, RECYCLE_PATHS: JSON.stringify(paths) } }, () => resolve());
  });
}

// Files to dispose of: the Recycle Bin, and if that did not work (non-interactive session) they are moved to _old_rotations next to the file. No permanent delete.
async function disposeFiles(paths, recycle = sendToRecycleBin) {
  await recycle(paths);
  let moved = 0;
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    try {
      const dest = path.join(path.dirname(p), '_old_rotations');
      fs.mkdirSync(dest, { recursive: true });
      fs.renameSync(p, path.join(dest, path.basename(p)));
      moved++;
    } catch (_) { /* cleanup must never stop anything */ }
  }
  return { recycled: paths.length - moved, moved };
}

async function pruneRotations(file, keep, recycle = sendToRecycleBin) {
  const old = oldRotations(file, keep);
  if (old.length === 0) return { recycled: 0, moved: 0 };
  const result = await disposeFiles(old, recycle);
  console.log(`🧹 old log (${path.basename(file)}): ${result.recycled} to the Recycle Bin, ${result.moved} moved to _old_rotations`);
  return result;
}

module.exports = { pruneRotations, oldRotations, disposeFiles };