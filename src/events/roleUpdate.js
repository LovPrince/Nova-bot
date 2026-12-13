const { AuditLogEvent, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const { checkHoneypotTrip } = require('../detection/honeypot');
const { onRoleChange } = require('../monitoring/ghostMode');
const TimeMachine = require('../intelligence/timeMachine');

module.exports = {
  name: 'roleUpdate',
  async execute(oldRole, newRole, client) {
    if (!newRole?.guild) return;
    const guild = newRole.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (gCfg?.antiNuke?.enabled === false) return;

    // Fetch audit log to identify who updated the role
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.RoleUpdate, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // First check Honeypot Trap
    const honeypotTripped = await checkHoneypotTrip(oldRole, newRole, executor, guild, client).catch(() => false);
    if (honeypotTripped) return;

    // Ghost mode notification
    await onRoleChange(oldRole, newRole, executor, guild, client).catch(() => {});

    // Check whitelist or server owner
    if (executor.id === guild.ownerId || executor.id === process.env.OWNER_ID) return;
    if (gCfg?.whitelist?.includes(executor.id)) return;

    // Critical Anti-Nuke: Did someone give Administrator or dangerous perms to @everyone?
    const isEveryone = newRole.id === guild.id;
    const oldPerms = BigInt(oldRole.permissions.bitfield);
    const newPerms = BigInt(newRole.permissions.bitfield);

    const dangerousFlags = [
      PermissionFlagsBits.Administrator,
      PermissionFlagsBits.BanMembers,
      PermissionFlagsBits.KickMembers,
      PermissionFlagsBits.ManageGuild,
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.ManageChannels,
    ];

    const addedDangerous = dangerousFlags.filter(p => !(oldPerms & p) && (newPerms & p));

    if (isEveryone && addedDangerous.length > 0) {
      console.warn(`🚨 [Anti-Nuke] Rogue admin ${executor.tag} attempted to give dangerous permissions to @everyone in ${guild.name}`);
      // Revert immediately
      await newRole.setPermissions(oldPerms, '🛡️ Anti-Nuke: Reverting dangerous permissions given to @everyone').catch(() => {});

      const member = guild.members.cache.get(executor.id) || await guild.members.fetch(executor.id).catch(() => null);
      if (member) {
        await member.roles.set([], '🛡️ Anti-Nuke: Stripping roles from rogue admin').catch(() => {});
        if (member.bannable) {
          await member.ban({ reason: '🛡️ Anti-Nuke: Attempted to grant Administrator/critical perms to @everyone' }).catch(() => {});
        }
      }

      TimeMachine.record(gId, 'everyone_elevation_attack', { executor, role: newRole.name }, client);

      const logCh = guild.channels.cache.find(c => c.name === (gCfg.alertChannel || 'security-logs') || c.name === 'mod-logs');
      if (logCh) {
        logCh.send({ embeds: [new EmbedBuilder()
          .setColor('#9B0000')
          .setTitle('🚨 CRITICAL ANTI-NUKE TRIGGERED: Permission Escalation')
          .setDescription(`**Attacker:** ${executor.tag} (${executor.id})\n**Action:** Tried to grant dangerous permissions to @everyone\n**Punishment:** Roles stripped and banned\n**Reverted:** Changes were automatically reverted`)
          .setTimestamp()
        ]}).catch(() => {});
      }
    }
  },
};
