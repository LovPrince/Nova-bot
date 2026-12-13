/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🧠 SMART TRUST + RISK SCORE AI ENGINE
 *
 *  TRUST SCORE (0–100):
 *  + activeDays × 2
 *  + messageCount × 0.1
 *  + voiceMinutes × 0.5
 *  + serverStayDays × 1
 *  + helpfulActions × 5
 *  - warningCount × 5
 *  - spamFlags × 10
 *  - suspiciousLinks × 20
 *  - reportedCount × 8
 *  Clamped: 0–100
 *
 *  RISK SCORE (0–100):
 *  + accountAge < 7d           → +30
 *  + no avatar                 → +15
 *  + first msg was link        → +25
 *  + rejoin count ≥ 2         → +20
 *  + VC hopping                → +10
 *  + joined in raid wave       → +15
 *  + night-time join           → +10
 *  + in global threat DB       → +40
 * ╚══════════════════════════════════════════════════════════╝
 */

const { Member, Threat } = require('../storage/schemas');

// ── Trust Score Calculator ────────────────────────────────────
function calcTrust(d = {}) {
  const score =
    (d.activeDays      || 0) * 2    +
    (d.messageCount    || 0) * 0.1  +
    (d.voiceMinutes    || 0) * 0.5  +
    (d.serverStayDays  || 0) * 1    +
    (d.helpfulActions  || 0) * 5    -
    (d.warningCount    || 0) * 5    -
    (d.spamFlags       || 0) * 10   -
    (d.suspiciousLinks || 0) * 20   -
    (d.reportedCount   || 0) * 8;

  return Math.max(0, Math.min(100, Math.round(score)));
}

// ── Risk Score Calculator ─────────────────────────────────────
async function calcRisk(member, aiState, guildId) {
  let risk  = 0;
  const flags = [];
  const db  = await Member.findOne({ userId: member.id, guildId }) || {};

  // Account age
  const ageDays = (Date.now() - member.user.createdTimestamp) / 86400000;
  if (ageDays < 7)  { risk += 30; flags.push(`🆕 Account ${ageDays.toFixed(1)}d old`); }
  else if (ageDays < 30) { risk += 10; flags.push(`⚡ Account ${ageDays.toFixed(1)}d old`); }

  // No avatar
  if (!member.user.avatar) { risk += 15; flags.push('👻 No profile picture'); }

  // First message was a link
  if (db.firstMsgWasLink) { risk += 25; flags.push('🔗 First message was a link'); }

  // Frequent rejoins
  if ((db.rejoinCount || 0) >= 2) {
    risk += 20; flags.push(`🔁 Rejoined ${db.rejoinCount}x`);
  }

  // VC hopping
  const hops = (aiState.vcSpy.get(member.id)?.hops || [])
    .filter(t => Date.now() - t < 300000);
  if (hops.length >= 3) { risk += 10; flags.push(`🎙️ VC hopping: ${hops.length}x/5min`); }

  // Raid wave
  const raidJoins = (aiState.raidJoins.get(member.guild.id) || [])
    .filter(t => Date.now() - t < 10000);
  if (raidJoins.length >= 5) { risk += 15; flags.push(`👥 Joined in raid wave (${raidJoins.length})`); }

  // Night-time (00:00–05:00 UTC)
  const hour = new Date().getUTCHours();
  if (hour < 5) { risk += 10; flags.push(`🌙 Night-time join (${hour}:00 UTC)`); }

  // Global threat DB
  const threat = await Threat.findOne({ userId: member.id });
  if (threat?.confirmed) { risk += 40; flags.push(`☠️ Known ${threat.type} (global DB)`); }
  else if (threat)       { risk += 20; flags.push(`⚠️ Reported in global DB`); }

  return {
    score: Math.min(100, Math.round(risk)),
    flags,
    threatLevel: risk >= 80 ? 'critical' : risk >= 60 ? 'high' : risk >= 35 ? 'medium' : risk >= 15 ? 'low' : 'safe',
  };
}

// ── Fetch & Update ─────────────────────────────────────────────
async function getTrust(userId, guildId, aiState) {
  const key = `${userId}:${guildId}`;
  if (aiState.trustCache.has(key)) return aiState.trustCache.get(key);
  const d = await Member.findOne({ userId, guildId }) || {};
  const s = calcTrust(d);
  aiState.trustCache.set(key, s);
  setTimeout(() => aiState.trustCache.delete(key), 300000);
  return s;
}

async function getRisk(member, guildId, aiState) {
  const key = `${member.id}:${guildId}`;
  if (aiState.riskCache.has(key)) {
    return { score: aiState.riskCache.get(key).score, ...aiState.riskCache.get(key) };
  }
  const r = await calcRisk(member, aiState, guildId);
  aiState.riskCache.set(key, r);
  setTimeout(() => aiState.riskCache.delete(key), 120000); // 2 min cache
  return r;
}

async function updateTrust(userId, guildId, aiState) {
  const d = await Member.findOneAndUpdate(
    { userId, guildId }, { $setOnInsert: { userId, guildId } }, { upsert: true, new: true }
  );
  const score = calcTrust(d);
  d.trustScore = score;
  await d.save();
  aiState.trustCache.set(`${userId}:${guildId}`, score);
  return score;
}

// ── Labels ─────────────────────────────────────────────────────
function trustLabel(s) {
  if (s >= 80) return { emoji: '✅', label: 'Trusted',     color: '#57F287' };
  if (s >= 50) return { emoji: '🟡', label: 'Normal',      color: '#FEE75C' };
  if (s >= 20) return { emoji: '🟠', label: 'Suspicious',  color: '#FF7043' };
  return             { emoji: '🔴', label: 'Dangerous',   color: '#ED4245' };
}

function riskLabel(level) {
  return {
    safe:     { emoji: '✅', color: '#57F287', label: 'SAFE'     },
    low:      { emoji: '🟡', color: '#FEE75C', label: 'LOW'      },
    medium:   { emoji: '🟠', color: '#FF7043', label: 'MEDIUM'   },
    high:     { emoji: '🔴', color: '#ED4245', label: 'HIGH'     },
    critical: { emoji: '💀', color: '#9B0000', label: 'CRITICAL' },
  }[level] || { emoji: '❓', color: '#99AAB5', label: 'UNKNOWN' };
}

module.exports = { calcTrust, calcRisk, getTrust, getRisk, updateTrust, trustLabel, riskLabel };
