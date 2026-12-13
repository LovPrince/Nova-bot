/**
 * Recovery Scheduler — Ensures timed actions survive bot restarts
 * Handles: VC server mutes, TempRoles, Giveaways, Polls, Quarantine releases
 */
const { TempPerm, Giveaway, Poll, Member } = require('../storage/schemas');
const { checkExpiredVcMutes } = require('./vcModManager');
const { endGiveaway, endPoll } = require('../commands/automation/automation');
const { fetchMember } = require('../core/guildHelpers');

async function runRecoveryTick(client) {
  const now = new Date();

  // 1. Expired VC server mutes
  await checkExpiredVcMutes(client).catch(() => {});

  // 2. Expired temporary roles
  const expiredRoles = await TempPerm.find({ expired: false, expiresAt: { $lte: now } }).catch(() => []);
  for (const doc of expiredRoles) {
    await TempPerm.findByIdAndUpdate(doc._id, { expired: true }).catch(() => {});
    const guild = client.guilds.cache.get(doc.guildId);
    if (!guild) continue;
    const member = await fetchMember(guild, doc.userId);
    if (member) {
      await member.roles.remove(doc.roleId, '⏰ Temp role expired').catch(() => {});
    }
  }

  // 3. Expired giveaways
  const expiredGiveaways = await Giveaway.find({ ended: false, endsAt: { $lte: now } }).catch(() => []);
  for (const g of expiredGiveaways) {
    const guild = client.guilds.cache.get(g.guildId);
    if (guild) {
      await endGiveaway(g._id.toString(), guild, client).catch(() => {});
    }
  }

  // 4. Expired polls
  const expiredPolls = await Poll.find({ ended: false, endsAt: { $ne: null, $lte: now } }).catch(() => []);
  for (const p of expiredPolls) {
    const guild = client.guilds.cache.get(p.guildId);
    if (guild) {
      await endPoll(p._id.toString(), guild).catch(() => {});
    }
  }

  // 5. Expired quarantines
  const expiredQuarantines = await Member.find({ quarantined: true, quarantineEnd: { $ne: null, $lte: now } }).catch(() => []);
  for (const mDoc of expiredQuarantines) {
    await Member.findByIdAndUpdate(mDoc._id, { quarantined: false }).catch(() => {});
    const guild = client.guilds.cache.get(mDoc.guildId);
    if (!guild) continue;
    const member = await fetchMember(guild, mDoc.userId);
    if (member && Array.isArray(mDoc.savedRoles)) {
      await member.roles.set(mDoc.savedRoles, '🔓 Quarantine expired').catch(() => {});
    }
  }
}

function startRecoveryScheduler(client) {
  runRecoveryTick(client).catch(() => {});
  return setInterval(() => runRecoveryTick(client).catch(() => {}), 30_000);
}

module.exports = { runRecoveryTick, startRecoveryScheduler };
