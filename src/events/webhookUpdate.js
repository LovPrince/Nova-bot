const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const TimeMachine = require('../intelligence/timeMachine');

module.exports = {
  name: 'webhookUpdate',
  async execute(channel, client) {
    if (!channel?.guild) return;
    const guild = channel.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (gCfg?.antiNuke?.enabled === false) return;

    // Fetch audit log to identify who created/modified the webhook
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.WebhookCreate, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // Check whitelist or server owner
    if (executor.id === guild.ownerId || executor.id === process.env.OWNER_ID) return;
    if (gCfg?.whitelist?.includes(executor.id)) return;

    // Track rapid webhook creations in 10s window (max 2 per 10s)
    const count = client.security.trackNuke(gId, executor.id, 'webhookCreate', 10);
    TimeMachine.record(gId, 'webhook_create', { executor, channel: { id: channel.id, name: channel.name }, count }, client);

    if (count >= 2) {
      console.warn(`🚨 [Anti-Nuke] Mass webhook creation threshold reached by ${executor.tag} in ${guild.name} (${count}/2)`);
      
      // Delete any newly created webhooks in this channel
      const webhooks = await channel.fetchWebhooks().catch(() => null);
      if (webhooks) {
        for (const [, wh] of webhooks) {
          if (wh.owner?.id === executor.id) {
            await wh.delete('🛡️ Anti-Nuke: Rogue webhook deletion').catch(() => {});
          }
        }
      }

      const member = guild.members.cache.get(executor.id) || await guild.members.fetch(executor.id).catch(() => null);
      if (member?.bannable) {
        await member.ban({ reason: `🛡️ Anti-Nuke: Mass webhook creation spam (${count} in 10s)` }).catch(() => {});
      }

      // Log alert
      const logCh = guild.channels.cache.find(c => c.name === (gCfg.alertChannel || 'security-logs') || c.name === 'mod-logs');
      if (logCh) {
        logCh.send({ embeds: [new EmbedBuilder()
          .setColor('#9B0000')
          .setTitle('🚨 ANTI-NUKE TRIGGERED: Webhook Spam Attack')
          .setDescription(`**Attacker:** ${executor.tag} (${executor.id})\n**Action:** Spam Webhook Creation (${count} in 10s)\n**Punishment:** Banned and rogue webhooks deleted`)
          .setTimestamp()
        ]}).catch(() => {});
      }
    }
  },
};
