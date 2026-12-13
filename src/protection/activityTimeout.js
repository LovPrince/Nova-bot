/**
 * ╔══════════════════════════════════════════════════════════╗
 *  ⏳ ACTIVITY TIMEOUT + 🛰️ VOICE CHANNEL SPY PROTECTION
 *
 *  ACTIVITY TIMEOUT:
 *  New members who don't talk, react, or verify
 *  within X days → auto-removed. Keeps server clean.
 *
 *  VC SPY PROTECTION:
 *  Detects users who:
 *  • Join VC and stay muted for too long (possible lurk/spy)
 *  • Hop between many VCs quickly (raid planning signal)
 *  → Auto-moved to quarantine VC or disconnected
 * ╚══════════════════════════════════════════════════════════╝
 */

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { Guild, Member } = require('../storage/schemas');
const { fetchMember, findLogChannel } = require('../core/guildHelpers');

// ════════════════════════════════════════════════════════════
//  ACTIVITY TIMEOUT
// ════════════════════════════════════════════════════════════

/**
 * Called every 5 minutes. Checks all guilds for inactive new members.
 */
async function checkAll(client) {
  const guilds = await Guild.find({ 'activityTimeout.enabled': true });

  for (const gCfg of guilds) {
    const guild = client.guilds.cache.get(gCfg.guildId);
    if (!guild) continue;

    const daysLimit = gCfg.activityTimeout?.daysLimit || 3;
    const cutoff    = new Date(Date.now() - daysLimit * 86400000);

    // Find new members who joined before cutoff and have never been active
    const inactive = await Member.find({
      guildId:      gCfg.guildId,
      messageCount: 0,
      lastActivity: { $lt: cutoff },
      quarantined:  false,
    });

    for (const m of inactive) {
      const member = await fetchMember(guild, m.userId);
      if (!member) continue;

      // Skip admins and whitelisted
      if (member.permissions.has(PermissionFlagsBits.Administrator)) continue;
      if (gCfg.whitelist?.includes(m.userId)) continue;

      // Days since join
      const daysSinceJoin = (Date.now() - member.joinedTimestamp) / 86400000;
      if (daysSinceJoin < daysLimit) continue;

      await member.kick(`⏳ Activity timeout: ${daysLimit} days of inactivity`).catch(() => {});
      console.log(`⏳ [Timeout] Kicked inactive member: ${member.user.tag}`);
    }
  }

  // Also check VC Spy mute durations periodically so muted lurkers are caught even without new voice events
  if (client?.state?.vcSpy?.size) {
    const now = Date.now();
    for (const [key, spy] of client.state.vcSpy.entries()) {
      if (!spy?.muteStart) continue;
      const [gId, uId] = key.split(':');
      if (!gId || !uId) continue;
      const guild = client.guilds.cache.get(gId);
      if (!guild) continue;
      const gCfg = await Guild.findOne({ guildId: gId }).catch(() => null);
      if (gCfg?.vcSpy?.enabled === false) continue;
      const limitMins = gCfg?.vcSpy?.muteLimitMins ?? 30;
      const muteMins = (now - spy.muteStart) / 60000;
      if (muteMins >= limitMins) {
        const member = await fetchMember(guild, uId);
        if (member?.voice?.channel && (member.voice.selfMute || member.voice.mute)) {
          await member.voice.disconnect('🛡️ VC Spy Protection: muted too long').catch(() => {});
          spy.muteStart = null;
          const logCh = findLogChannel(guild, gCfg);
          if (logCh) {
            logCh.send(`🛰️ **VC Lurk Alert**: **${member.user.tag}** was muted in VC for ${Math.round(muteMins)} minutes. Disconnected.`).catch(() => {});
          }
        } else {
          spy.muteStart = null;
        }
      }
    }
  }
}

/**
 * Update last activity timestamp for a user
 */
async function updateActivity(userId, guildId) {
  await Member.findOneAndUpdate(
    { userId, guildId },
    { lastActivity: new Date(), $setOnInsert: { userId, guildId } },
    { upsert: true }
  ).catch(() => {});
}

// ════════════════════════════════════════════════════════════
//  VC SPY PROTECTION
// ════════════════════════════════════════════════════════════

/**
 * Track VC join/leave and detect spy behaviour
 */
async function handleVCState(oldState, newState, client) {
  const member = newState.member || oldState.member;
  if (!member || member.user.bot) return;

  const userId  = member.id;
  const guildId = (newState.guild || oldState.guild).id;
  const spyKey  = `${guildId}:${userId}`;

  // Load per-guild thresholds (fallback to defaults)
  const gCfg          = await Guild.findOne({ guildId }).catch(() => null);
  const MUTE_LIMIT    = gCfg?.vcSpy?.muteLimitMins ?? 30;
  const HOP_LIMIT     = gCfg?.vcSpy?.hopLimit      ?? 5;
  const HOP_WINDOW_MS = 300000;

  // Skip if vcSpy is explicitly disabled
  if (gCfg?.vcSpy?.enabled === false) return;

  // Cleanup on VC leave
  if (!newState.channelId) {
    client.state.vcSpy.delete(spyKey);
    return;
  }

  const now = Date.now();
  if (!client.state.vcSpy.has(spyKey)) {
    client.state.vcSpy.set(spyKey, { joinTime: now, hops: [], muteStart: null });
  }
  const spy = client.state.vcSpy.get(spyKey);

  // Update hop tracker
  if (newState.channelId !== oldState.channelId) {
    spy.hops  = spy.hops.filter(t => now - t < HOP_WINDOW_MS);
    spy.hops.push(now);
    if (!oldState.channelId) spy.joinTime = now;

    // Check hop limit
    if (spy.hops.length >= HOP_LIMIT) {
      // VC hopping detected — move to quarantine VC or disconnect
      const qVCId = gCfg?.quarantineVCId;
      let actionTaken = 'Disconnected';

      if (qVCId && qVCId !== newState.channelId) {
        const qVC = member.guild.channels.cache.get(qVCId);
        if (qVC && member.voice.channel) {
          await member.voice.setChannel(qVC, '🛡️ VC Spy Protection: excessive hopping').catch(() => {});
          actionTaken = `Moved to **${qVC.name}**`;
        }
      } else {
        await member.voice.disconnect('🛡️ VC Spy Protection: excessive VC hopping').catch(() => {});
      }

      // Log
      const logCh = findLogChannel(member.guild, gCfg);
      if (logCh) {
        logCh.send(`🛰️ **VC Spy Alert**: **${member.user.tag}** hopped ${spy.hops.length} VCs in 5 minutes. ${actionTaken}.`).catch(() => {});
      }

      // Update risk score
      await Member.findOneAndUpdate(
        { userId, guildId },
        { $inc: { vcHopCount: 1 } },
        { upsert: true }
      ).catch(() => {});
    }
  }

  // Track mute start & clear on unmute
  const isMuted = !!(newState.selfMute || newState.mute);
  if (isMuted) {
    if (!spy.muteStart) spy.muteStart = now;
    const muteMins = (now - spy.muteStart) / 60000;
    if (muteMins >= MUTE_LIMIT) {
      await member.voice.disconnect('🛡️ VC Spy Protection: muted too long').catch(() => {});
      spy.muteStart = null;
      const logCh = findLogChannel(member.guild, gCfg);
      if (logCh) {
        logCh.send(`🛰️ **VC Lurk Alert**: **${member.user.tag}** was muted in VC for ${Math.round(muteMins)} minutes. Disconnected.`).catch(() => {});
      }
    }
  } else {
    spy.muteStart = null;
  }
}

module.exports = { checkAll, updateActivity, handleVCState };
