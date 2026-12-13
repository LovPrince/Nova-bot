const { AuditLogEvent } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const { onChannelPermChange } = require('../monitoring/ghostMode');

module.exports = {
  name: 'channelUpdate',
  async execute(oldChannel, newChannel, client) {
    if (!newChannel?.guild) return;
    const guild = newChannel.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (!gCfg) return;

    // Fetch audit log to identify who modified the channel
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.ChannelUpdate, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // Ghost mode notification
    await onChannelPermChange(newChannel, executor, guild, client).catch(() => {});
  },
};
