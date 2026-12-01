// Heartbeat schedule: the hours come from settings.json (heartbeat.hours) and apply without a restart.
// msUntilNext = time until the nearest upcoming hour; previousBoundary = start of the report window (the boundary before the one nearest to the current time, so if the timer drifts by a minute the window is never empty).
function sortedHours(hours) {
  return [...new Set(hours)].sort((a, b) => a - b);
}

function boundariesAround(now, hours) {
  const out = [];
  for (const dayOffset of [-1, 0, 1]) {
    for (const h of sortedHours(hours)) {
      const d = new Date(now);
      d.setDate(d.getDate() + dayOffset);
      d.setHours(h, 0, 0, 0);
      out.push(d.getTime());
    }
  }
  return out.sort((a, b) => a - b);
}

function msUntilNext(now, hours) {
  const t = now.getTime();
  const next = boundariesAround(now, hours).find((b) => b > t);
  return next - t;
}

function previousBoundary(now, hours) {
  const t = now.getTime();
  const all = boundariesAround(now, hours);
  let nearest = 0;
  for (let i = 1; i < all.length; i++) if (Math.abs(all[i] - t) < Math.abs(all[nearest] - t)) nearest = i;
  return new Date(all[nearest - 1]);
}

module.exports = { msUntilNext, previousBoundary };