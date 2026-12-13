/**
 * ╔══════════════════════════════════════════════════════════╗
 *  LAYER 2 — Raid Engine
 *  Handles: full server lockdown, unlock, ban wave on raid
 *  Called by: predictiveRaid (certain), security cmd (manual)
 * ╚══════════════════════════════════════════════════════════╝
 */

const { PermissionFlagsBits, ChannelType, EmbedBuilder } = require('discord.js');
const { Guild, RaidLog } = require('../storage/schemas');

// Store original channel overwrites so we can restore them on unlock
// guildId → Map(channelId → [permissionOverwrites snapshot])
const lockSnapshots = new Map();

/**
 * triggerLockdown(guild, pred, client)
 *
 * • Removes Send Messages + Add Reactions from @everyone in every text channel
 * • Saves original overwrites so unlockServer() can restore them
 * • Marks guild as locked in DB
 * • Sends a raid alert embed to the alert/mod channel
 * • Logs to RaidLog (Time Machine)
 */
async function triggerLockdown(guild, pred = {}, client) {
  const gId  = guild.id;

  // Avoid double-locking
  if (client?.state?.lockdownState?.has(gId)) return;
  client?.state?.lockdownState?.add(gId);

  const snapshot = new Map();

  for (const [, ch] of guild.channels.cache) {
    if (!ch.isTextBased?.()) continue;
    if (ch.type !== ChannelType.GuildText && ch.type !== ChannelType.GuildAnnouncement) continue;

    // Save existing @everyone overwrite (may be null)
    const existing = ch.permissionOverwrites.cache.get(guild.id);
    snapshot.set(ch.id, existing
      ? { allow: existing.allow.bitfield, deny: existing.deny.bitfield }
      : null
    );

    // Lock: deny SendMessages + AddReactions for @everyone
    await ch.permissionOverwrites.edit(guild.id, {
      SendMessages:    false,
      AddReactions:    false,
      CreatePublicThreads:  false,
      CreatePrivateThreads: false,
    }).catch(() => {});
  }

  lockSnapshots.set(gId, snapshot);

  // Persist locked state to DB
  await Guild.findOneAndUpdate(
    { guildId: gId },
    { 'antiRaid.locked': true },
    { upsert: true }
  ).catch(() => {});

  // Log to Time Machine / RaidLog
  await RaidLog.create({
    guildId:  gId,
    type:     'lockdown',
    severity: 'critical',
    data:     pred,
  }).catch(() => {});

  if (client) {
    const gCfg = await Guild.findOne({ guildId: gId }).catch(() => null);
    const ch = guild.channels.cache.find(c =>
      c.name === (gCfg?.alertChannel || 'raid-alerts') ||
      c.name === 'mod-logs' ||
      c.name === 'security-logs'
    );

    if (ch) {
      const signals = pred?.signals?.join('\n') || 'Manual lockdown';
      await ch.send({ embeds: [new EmbedBuilder()
        .setColor('#9B0000')
        .setTitle('🔒 SERVER LOCKED — Raid Response')
        .setDescription('All channels have been restricted. Use `/sec lockdown unlock` to restore.')
        .addFields(
          { name: '🔮 Raid Score',  value: `${pred?.score ?? '—'}/100 — ${(pred?.prediction ?? 'manual').toUpperCase()}` },
          { name: '📡 Signals',     value: signals },
        )
        .setFooter({ text: '🛡️ GodBot Raid Engine' })
        .setTimestamp(),
      ]}).catch(() => {});
    }
  }
}

/**
 * unlockServer(guild, client)
 *
 * • Restores all channel permission overwrites saved during lockdown
 * • Clears the locked flag in DB
 * • Sends a confirmation embed
 */
async function unlockServer(guild, client) {
  const gId     = guild.id;
  const snapshot = lockSnapshots.get(gId);

  for (const [, ch] of guild.channels.cache) {
    if (!ch.isTextBased?.()) continue;
    if (ch.type !== ChannelType.GuildText && ch.type !== ChannelType.GuildAnnouncement) continue;

    if (snapshot) {
      const saved = snapshot.get(ch.id);
      if (saved === null) {
        // No overwrite existed before — delete the lockdown one
        await ch.permissionOverwrites.delete(guild.id).catch(() => {});
      } else if (saved) {
        // Restore the saved overwrite using PermissionsBitField flags
        const { PermissionsBitField } = require('discord.js');
        const allowFlags = new PermissionsBitField(BigInt(saved.allow)).toArray();
        const denyFlags  = new PermissionsBitField(BigInt(saved.deny)).toArray();
        const permsObj   = {};
        // Clear lockdown-denied flags first, then restore exact allow/deny flags
        for (const f of ['SendMessages', 'AddReactions', 'CreatePublicThreads', 'CreatePrivateThreads']) {
          permsObj[f] = null;
        }
        for (const f of allowFlags) permsObj[f] = true;
        for (const f of denyFlags)  permsObj[f] = false;
        await ch.permissionOverwrites.edit(guild.id, permsObj).catch(() => {});
      }
    } else {
      // No snapshot — just remove the deny overwrites
      await ch.permissionOverwrites.edit(guild.id, {
        SendMessages:         null,
        AddReactions:         null,
        CreatePublicThreads:  null,
        CreatePrivateThreads: null,
      }).catch(() => {});
    }
  }

  lockSnapshots.delete(gId);
  client?.state?.lockdownState?.delete(gId);

  // Update DB
  await Guild.findOneAndUpdate(
    { guildId: gId },
    { 'antiRaid.locked': false },
    { upsert: true }
  ).catch(() => {});

  // Alert
  const gCfg = await Guild.findOne({ guildId: gId }).catch(() => null);
  const ch = guild.channels.cache.find(c =>
    c.name === (gCfg?.alertChannel || 'raid-alerts') ||
    c.name === 'mod-logs' ||
    c.name === 'security-logs'
  );

  if (ch) {
    await ch.send({ embeds: [new EmbedBuilder()
      .setColor('#57F287')
      .setTitle('✅ Server Unlocked')
      .setDescription('Channel permissions have been restored. Raid lockdown lifted.')
      .setFooter({ text: '🛡️ GodBot Raid Engine' })
      .setTimestamp(),
    ]}).catch(() => {});
  }
}

module.exports = { triggerLockdown, unlockServer };