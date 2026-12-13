const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const TimeMachine = require('../intelligence/timeMachine');

module.exports = {
  name: 'channelDelete',
  async execute(channel, client) {
    if (!channel?.guild) return;
    const guild = channel.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (gCfg?.antiNuke?.enabled === false) return;

    // Fetch audit log to identify who deleted the channel
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.ChannelDelete, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // Check whitelist or server owner
    if (executor.id === guild.ownerId || executor.id === process.env.OWNER_ID) return;
    if (gCfg?.whitelist?.includes(executor.id)) return;

    // Track rapid deletions in 10s window
    const maxDeletes = gCfg?.antiNuke?.limits?.channelDelete || 3;
    const count = client.security.trackNuke(gId, executor.id, 'channelDelete', 10);

    TimeMachine.record(gId, 'channel_delete', { executor, channel: { id: channel.id, name: channel.name }, count }, client);

    if (count >= maxDeletes) {
      console.warn(`🚨 [Anti-Nuke] Channel delete threshold reached by ${executor.tag} in ${guild.name} (${count}/${maxDeletes})`);
      const member = guild.members.cache.get(executor.id) || await guild.members.fetch(executor.id).catch(() => null);

      if (member?.bannable) {
        await member.ban({ reason: `🛡️ Anti-Nuke: Mass channel deletion (${count} in 10s)` }).catch(() => {});
      }

      // Log alert
      const logCh = guild.channels.cache.find(c => c.name === (gCfg.alertChannel || 'security-logs') || c.name === 'mod-logs');
      if (logCh) {
        logCh.send({ embeds: [new EmbedBuilder()
          .setColor('#9B0000')
          .setTitle('🚨 ANTI-NUKE TRIGGERED: Channel Deletion')
          .setDescription(`**Attacker:** ${executor.tag} (${executor.id})\n**Action:** Mass Channel Deletions (${count} in 10s)\n**Punishment:** Banned from server`)
          .setTimestamp()
        ]}).catch(() => {});
      }
    }
  },
};
