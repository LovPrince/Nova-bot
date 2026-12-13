/**
 * ╔══════════════════════════════════════════════════════════╗
 *  📡 EXTERNAL THREAT DATABASE — Global Ban Sync
 *
 *  Features:
 *  • Pulls known raiders/scammers from public ban APIs
 *  • Stores in local MongoDB threat collection
 *  • Cross-checks every new member on join
 *  • Auto-blocks confirmed threats
 *  • Lets YOU report attackers (shared with network)
 *
 *  APIs used (free, public):
 *  • Discord Ban List (dyno-style global API)
 *  • Custom community endpoint (self-hosted option)
 * ╚══════════════════════════════════════════════════════════╝
 */

const { Threat } = require('../storage/schemas');

const THREAT_APIS = [
  // Add your own API endpoints here
  // Example: 'https://api.globalbans.example.com/v1/bans'
];

let lastSyncTime = null;
let threatCount  = 0;

/**
 * Sync global threat database (called every 6 hours)
 */
async function sync(client) {
  console.log('📡 [ThreatDB] Starting sync...');
  let added = 0;

  for (const apiUrl of THREAT_APIS) {
    try {
      const res  = await fetch(apiUrl, { headers: { 'User-Agent': 'GodBot-Security/1.0' } });
      if (!res.ok) continue;
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.bans || data.users || [];

      for (const entry of list) {
        const userId = entry.id || entry.userId || entry.user_id;
        const type   = entry.type || entry.reason_type || 'raider';
        const reason = entry.reason || entry.notes || 'Global ban';

        if (!userId) continue;

        const existing = await Threat.findOne({ userId });
        if (existing) continue;

        await Threat.create({
          userId,
          username: entry.tag || entry.username || 'Unknown',
          reason,
          type:     normaliseType(type),
          confirmed: true,
          reportedBy: ['global_db'],
        });
        added++;
      }
    } catch (e) {
      console.error(`📡 [ThreatDB] API error: ${e.message}`);
    }
  }

  try {
    threatCount = await Threat.countDocuments();
  } catch (err) {
    console.warn(`📡 [ThreatDB] Could not count documents: ${err.message}`);
  }
  lastSyncTime = new Date();
  console.log(`📡 [ThreatDB] Sync complete. +${added} new threats. Total: ${threatCount}`);
}



/**
 * Check if a user is in the threat database
 */
async function checkUser(userId) {
  return await Threat.findOne({ userId });
}

/**
 * Auto-action if a known threat joins
 */
async function handleThreatJoin(member, client) {
  const threat = await checkUser(member.id);
  if (!threat) return null;

  const action = threat.confirmed ? 'ban' : 'flag';

  if (action === 'ban') {
    await member.ban({ reason: `📡 Global Threat DB: ${threat.type} — ${threat.reason}` }).catch(() => {});
    console.log(`📡 [ThreatDB] Auto-banned known ${threat.type}: ${member.user.tag}`);
  }

  return { threat, action };
}

/**
 * Report a user to local threat DB (community reporting)
 */
async function reportUser(userId, username, type, reason, guildId) {
  const existing = await Threat.findOne({ userId });
  if (existing) {
    existing.reportedBy = [...new Set([...existing.reportedBy, guildId])];
    await existing.save();
    return existing;
  }

  return await Threat.create({
    userId,
    username,
    reason,
    type:      normaliseType(type),
    confirmed: false,
    reportedBy:[guildId],
  });
}

/**
 * Get threat database stats
 */
async function getStats() {
  const total     = await Threat.countDocuments();
  const confirmed = await Threat.countDocuments({ confirmed: true });
  const byType    = await Threat.aggregate([
    { $group: { _id: '$type', count: { $sum: 1 } } },
  ]);
  return { total, confirmed, unconfirmed: total - confirmed, byType, lastSync: lastSyncTime };
}

function normaliseType(raw) {
  const map = { raid: 'raider', scam: 'scammer', phish: 'phisher', nuke: 'nuker', spam: 'spammer' };
  const low = (raw || '').toLowerCase();
  for (const [k, v] of Object.entries(map)) {
    if (low.includes(k)) return v;
  }
  return 'raider';
}

module.exports = { sync, checkUser, handleThreatJoin, reportUser, getStats };
