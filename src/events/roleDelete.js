const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const TimeMachine = require('../intelligence/timeMachine');

module.exports = {
  name: 'roleDelete',
  async execute(role, client) {
    if (!role?.guild) return;
    const guild = role.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (gCfg?.antiNuke?.enabled === false) return;

    // Fetch audit log to identify who deleted the role
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.RoleDelete, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // Check whitelist or server owner
    if (executor.id === guild.ownerId || executor.id === process.env.OWNER_ID) return;
    if (gCfg?.whitelist?.includes(executor.id)) return;

    // Track rapid role deletions in 10s window
    const maxDeletes = gCfg?.antiNuke?.limits?.roleDelete || 3;
    const count = client.security.trackNuke(gId, executor.id, 'roleDelete', 10);

    TimeMachine.record(gId, 'role_delete', { executor, role: { id: role.id, name: role.name }, count }, client);

    if (count >= maxDeletes) {
      console.warn(`🚨 [Anti-Nuke] Role delete threshold reached by ${executor.tag} in ${guild.name} (${count}/${maxDeletes})`);
      const member = guild.members.cache.get(executor.id) || await guild.members.fetch(executor.id).catch(() => null);

      if (member?.bannable) {
        await member.ban({ reason: `🛡️ Anti-Nuke: Mass role deletion (${count} in 10s)` }).catch(() => {});
      }

      // Log alert
      const logCh = guild.channels.cache.find(c => c.name === (gCfg.alertChannel || 'security-logs') || c.name === 'mod-logs');
      if (logCh) {
        logCh.send({ embeds: [new EmbedBuilder()
          .setColor('#9B0000')
          .setTitle('🚨 ANTI-NUKE TRIGGERED: Role Deletion')
          .setDescription(`**Attacker:** ${executor.tag} (${executor.id})\n**Action:** Mass Role Deletions (${count} in 10s)\n**Punishment:** Banned from server`)
          .setTimestamp()
        ]}).catch(() => {});
      }
    }
  },
};
