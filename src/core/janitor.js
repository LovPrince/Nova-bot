/**
 * Janitor — keeps the in-memory detection maps from growing forever.
 * The spam / raid / nuke trackers only pruned a user's list when that same user
 * acted again, so every user who ever spoke stayed in RAM until restart.
 */
const MAX_AGE_MS = 60 * 60 * 1000;      // keep one hour of history
const MAX_TIMELINE = 500;               // events kept per guild in the Time Machine

const stamp = (v) => (typeof v === 'number' ? v : v?.ts ?? v?.timestamp ?? v?.time ?? null);

function sweepArrayMap(map, cutoff) {
  for (const [key, list] of map) {
    if (!Array.isArray(list)) continue;
    const fresh = list.filter(v => { const t = stamp(v); return t === null || t >= cutoff; });
    if (fresh.length === 0) map.delete(key);
    else if (fresh.length !== list.length) map.set(key, fresh);
  }
}

function sweep(client) {
  const s = client.state;
  if (!s) return;
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const name of ['spamMap', 'channelMsgMap', 'raidJoins', 'nukeTracker', 'inviteSpike']) {
    if (s[name]) sweepArrayMap(s[name], cutoff);
  }
  if (s.timeMachine) {
    for (const [gid, events] of s.timeMachine) {
      if (Array.isArray(events) && events.length > MAX_TIMELINE) s.timeMachine.set(gid, events.slice(-MAX_TIMELINE));
    }
  }
  // Drop state for guilds the bot has left
  for (const name of ['raidJoins', 'timeMachine', 'predictRaid', 'backupStore']) {
    const m = s[name];
    if (!m) continue;
    for (const gid of m.keys()) if (!client.guilds.cache.has(gid)) m.delete(gid);
  }
}

function start(client, everyMs = 5 * 60 * 1000) {
  const t = setInterval(() => { try { sweep(client); } catch (e) { console.error('[Janitor]', e.message); } }, everyMs);
  t.unref();
  return t;
}

module.exports = { start, sweep };
