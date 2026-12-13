/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🔐 INVITE TRACKER INTELLIGENCE
 *
 *  Tracks who invited every member.
 *  Builds an "inviter profile":
 *  • How many users they invited
 *  • How many of those users were suspicious
 *  • How many got punished
 *
 *  Auto-action if inviter invites too many bad actors:
 *  • Warn → Remove invite perms → Kick
 * ╚══════════════════════════════════════════════════════════╝
 */

const { PermissionFlagsBits } = require('discord.js');
const { Member, Guild } = require('../storage/schemas');
const { fetchMember, findLogChannel } = require('../core/guildHelpers');

// Cache of invite uses before join
const inviteCache = new Map(); // guildId → Map(code → uses)

/**
 * Cache current invite uses (call before member joins)
 */
async function cacheInvites(guild) {
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    for (const [, inv] of invites) {
      map.set(inv.code, { uses: inv.uses, inviterId: inv.inviter?.id, inviterTag: inv.inviter?.tag });
    }
    inviteCache.set(guild.id, map);
  } catch {}
}

/**
 * Detect which invite was used by comparing before/after
 */
async function detectUsedInvite(guild) {
  const before = inviteCache.get(guild.id) || new Map();
  try {
    const after = await guild.invites.fetch();
    for (const [, inv] of after) {
      const prev = before.get(inv.code);
      if (prev && prev.uses < inv.uses) {
        return {
          code:       inv.code,
          inviterId:  inv.inviter?.id,
          inviterTag: inv.inviter?.tag,
          totalUses:  inv.uses,
        };
      }
    }
  } catch {}
  return null;
}

/**
 * Record a member join with invite data
 */
async function recordJoin(guild, member, inviteInfo, client) {
  if (!inviteInfo?.inviterId) return;

  const gId = guild.id;
  const gCfg = await Guild.findOne({ guildId: gId });
  if (!gCfg?.inviteTracking) return;

  // Record who invited this member
  await Member.findOneAndUpdate(
    { userId: member.id, guildId: gId },
    { invitedBy: inviteInfo.inviterId },
    { upsert: true }
  );

  // Update invite tracker state
  if (!client.state.inviteTracker.has(gId)) {
    client.state.inviteTracker.set(gId, new Map());
  }
  const tracker = client.state.inviteTracker.get(gId);

  if (!tracker.has(inviteInfo.code)) {
    tracker.set(inviteInfo.code, {
      inviterId:   inviteInfo.inviterId,
      inviterTag:  inviteInfo.inviterTag,
      joinedUsers: [],
      suspiciousJoins: 0,
    });
  }

  tracker.get(inviteInfo.code).joinedUsers.push(member.id);

  // Track spike
  if (!client.state.inviteSpike.has(gId)) {
    client.state.inviteSpike.set(gId, []);
  }
  const spikes = client.state.inviteSpike.get(gId).filter(t => Date.now() - t < 30000);
  spikes.push(Date.now());
  client.state.inviteSpike.set(gId, spikes);
}

/**
 * Mark a join as suspicious and check if inviter should be punished
 */
async function markSuspiciousJoin(guild, memberId, client) {
  const gId   = guild.id;
  const mData = await Member.findOne({ userId: memberId, guildId: gId });
  if (!mData?.invitedBy) return;

  const inviterId = mData.invitedBy;
  const gCfg   = await Guild.findOne({ guildId: gId });
  const limit  = gCfg?.inviterPunishThreshold || 3;

  // Count suspicious joins from this inviter
  const suspCount = await Member.countDocuments({
    guildId:   gId,
    invitedBy: inviterId,
    riskScore: { $gte: 60 },
  });

  if (suspCount >= limit) {
    const inviterMember = await fetchMember(guild, inviterId);
    if (!inviterMember) return;
    if (gCfg?.whitelist?.includes(inviterId)) return;

    const logCh = findLogChannel(guild, gCfg);
    if (suspCount === limit) {
      // First strike: revoke CreateInstantInvite overwrites where possible and alert mods
      for (const [, ch] of guild.channels.cache) {
        if (ch.permissionOverwrites && ch.permissionsFor(inviterMember)?.has(PermissionFlagsBits.CreateInstantInvite)) {
          await ch.permissionOverwrites.edit(inviterMember, { CreateInstantInvite: false }, { reason: '🛡️ Invited suspicious users' }).catch(() => {});
        }
      }
      if (logCh) logCh.send(`⚠️ **Invite Alert**: **${inviterMember.user.tag}** invited ${suspCount} suspicious users. Invite permissions restricted.`).catch(() => {});
    } else if (suspCount >= limit + 2) {
      // Second strike: kick
      await inviterMember.kick(`🛡️ Invited ${suspCount} suspicious users`).catch(() => {});
      if (logCh) logCh.send(`👢 **Invite Enforcement**: **${inviterMember.user.tag}** kicked after inviting ${suspCount} suspicious users.`).catch(() => {});
    }
  }
}

module.exports = { cacheInvites, detectUsedInvite, recordJoin, markSuspiciousJoin };
