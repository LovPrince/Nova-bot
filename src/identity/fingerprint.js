/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🧬 BEHAVIOUR FINGERPRINT SYSTEM
 *
 *  Creates a unique behaviour ID for every user:
 *  • Typing speed pattern
 *  • Message cadence (time between messages)
 *  • Active hours (0–23)
 *  • Preferred channels
 *  • Message length distribution
 *  • Emoji/mention usage frequency
 *
 *  Alt Detection:
 *  • Compare fingerprint of new accounts to banned users
 *  • If similarity > 80% → flag as possible alt
 *  • Alert mods with confidence score
 * ╚══════════════════════════════════════════════════════════╝
 */

const { Member } = require('../storage/schemas');

// Runtime fingerprint buffers
const typingTimestamps = new Map(); // userId → [ts]
const msgTimestamps    = new Map(); // userId → [ts]
const channelVisits    = new Map(); // userId:guildId → Map(channelId → count)

// Banned user fingerprints for alt comparison
const bannedFingerprints = new Map(); // userId → fingerprint

/**
 * Record a message event and update fingerprint
 */
async function recordMessage(message) {
  const { author, guild, channel, content } = message;
  const uid = author.id;
  const gid = guild.id;
  const now = Date.now();
  const hour = new Date().getHours();

  // Message cadence
  if (!msgTimestamps.has(uid)) msgTimestamps.set(uid, []);
  const stamps = msgTimestamps.get(uid);
  stamps.push(now);
  if (stamps.length > 50) stamps.shift(); // keep last 50

  // Channel frequency
  const cvKey = `${uid}:${gid}`;
  if (!channelVisits.has(cvKey)) channelVisits.set(cvKey, new Map());
  const visits = channelVisits.get(cvKey);
  visits.set(channel.id, (visits.get(channel.id) || 0) + 1);

  // Update DB fingerprint every 10 messages
  const mData = await Member.findOne({ userId: uid, guildId: gid });
  if (!mData) return;

  const count = mData.messageCount || 0;
  if (count % 10 !== 0) return;

  // Calculate avg typing speed (chars/sec between messages)
  let avgSpeed = 0;
  if (stamps.length >= 2) {
    const intervals = [];
    for (let i = 1; i < stamps.length; i++) intervals.push(stamps[i] - stamps[i - 1]);
    const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    avgSpeed = content.length / (avgMs / 1000);
  }

  // Top 3 preferred channels
  const sorted = [...visits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]);

  // Active hours distribution
  const existHours = mData.fingerprint?.activHours || [];
  if (!existHours.includes(hour)) existHours.push(hour);

  // Build pattern hash (simplified)
  const patternHash = hashPattern({
    avgSpeed: Math.round(avgSpeed * 10) / 10,
    activeHours: existHours.sort(),
    prefChannels: sorted,
    avgMsgLen: content.length,
  });

  await Member.findOneAndUpdate(
    { userId: uid, guildId: gid },
    {
      'fingerprint.avgTypingSpeed': Math.round(avgSpeed * 10) / 10,
      'fingerprint.activHours':     existHours,
      'fingerprint.prefChannels':   sorted,
      'fingerprint.msgPattern':     patternHash,
      'fingerprint.lastUpdated':    new Date(),
    }
  ).catch(() => {});
}

/**
 * Compare a new member's account age/creation pattern to banned users
 * Returns { isAlt, confidence, possibleOriginal }
 */
async function detectAlt(member, guild) {
  const uid     = member.id;
  const gid     = guild.id;
  const acctAge = (Date.now() - member.user.createdTimestamp) / 86400000; // days

  // Only check accounts under 30 days old
  if (acctAge > 30) return { isAlt: false };

  // If new user has no fingerprint data recorded yet, alt comparison is not possible
  const newData = await Member.findOne({ userId: uid, guildId: gid });
  if (!newData?.fingerprint?.msgPattern) return { isAlt: false };

  // Get banned users in this guild
  const banned = await guild.bans.fetch().catch(() => new Map());
  const results = [];

  for (const [bannedId] of banned) {
    const bannedData = await Member.findOne({ userId: bannedId, guildId: gid });
    if (!bannedData?.fingerprint?.msgPattern) continue;

    const sim = fingerprintSimilarity(bannedData.fingerprint, newData.fingerprint);
    if (sim > 75) {
      results.push({ bannedId, similarity: sim });
    }
  }

  if (results.length === 0) return { isAlt: false };
  results.sort((a, b) => b.similarity - a.similarity);
  const top = results[0];

  return {
    isAlt:            true,
    confidence:       top.similarity,
    possibleOriginal: top.bannedId,
  };
}

/**
 * Calculate % similarity between two fingerprints
 */
function fingerprintSimilarity(fp1, fp2) {
  let score = 0;
  let checks = 0;

  // Compare active hours overlap
  if (fp1.activHours?.length && fp2.activHours?.length) {
    const overlap = fp1.activHours.filter(h => fp2.activHours.includes(h)).length;
    const maxLen  = Math.max(fp1.activHours.length, fp2.activHours.length);
    score += (overlap / maxLen) * 40;
    checks++;
  }

  // Compare typing speed (within 20% = match)
  if (fp1.avgTypingSpeed && fp2.avgTypingSpeed) {
    const diff = Math.abs(fp1.avgTypingSpeed - fp2.avgTypingSpeed);
    const pct  = diff / Math.max(fp1.avgTypingSpeed, fp2.avgTypingSpeed);
    if (pct < 0.2) score += 30;
    else if (pct < 0.4) score += 15;
    checks++;
  }

  // Compare preferred channels (same server = same channels possibly)
  if (fp1.prefChannels?.length && fp2.prefChannels?.length) {
    const overlap = fp1.prefChannels.filter(c => fp2.prefChannels.includes(c)).length;
    score += (overlap / 3) * 30;
    checks++;
  }

  return checks > 0 ? Math.min(100, Math.round(score)) : 0;
}

/**
 * Simple hash of behaviour pattern for quick comparison
 */
function hashPattern(data) {
  return Buffer.from(JSON.stringify(data)).toString('base64').slice(0, 32);
}

/**
 * Store banned user fingerprint for future alt detection
 */
async function storeBannedFingerprint(userId, guildId) {
  const data = await Member.findOne({ userId, guildId });
  if (data?.fingerprint?.msgPattern) {
    bannedFingerprints.set(userId, data.fingerprint);
  }
}

module.exports = {
  recordMessage, detectAlt, storeBannedFingerprint, fingerprintSimilarity,
};
