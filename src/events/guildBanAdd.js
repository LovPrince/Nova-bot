const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const TimeMachine = require('../intelligence/timeMachine');
const { onSuspiciousModAction } = require('../monitoring/ghostMode');

module.exports = {
  name: 'guildBanAdd',
  async execute(ban, client) {
    if (!ban?.guild) return;
    const guild = ban.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (gCfg?.antiNuke?.enabled === false) return;

    // Fetch audit log to identify who executed the ban
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanAdd, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // Check whitelist or server owner
    if (executor.id === guild.ownerId || executor.id === process.env.OWNER_ID) return;
    if (gCfg?.whitelist?.includes(executor.id)) return;

    // Track rapid bans in 10s window
    const maxBans = gCfg?.antiNuke?.limits?.bans || 3;
    const count = client.security.trackNuke(gId, executor.id, 'ban', 10);

    // Notify ghost mode if active
    await onSuspiciousModAction(guild, executor, 'ban', count, client).catch(() => {});

    TimeMachine.record(gId, 'member_ban', { executor, target: ban.user, count }, client);

    if (count >= maxBans) {
      console.warn(`🚨 [Anti-Nuke] Mass ban threshold reached by ${executor.tag} in ${guild.name} (${count}/${maxBans})`);
      const member = guild.members.cache.get(executor.id) || await guild.members.fetch(executor.id).catch(() => null);

      if (member?.bannable) {
        await member.ban({ reason: `🛡️ Anti-Nuke: Mass ban raid detected (${count} in 10s)` }).catch(() => {});
      }

      // Log alert
      const logCh = guild.channels.cache.find(c => c.name === (gCfg.alertChannel || 'security-logs') || c.name === 'mod-logs');
      if (logCh) {
        logCh.send({ embeds: [new EmbedBuilder()
          .setColor('#9B0000')
          .setTitle('🚨 ANTI-NUKE TRIGGERED: Mass Bans')
          .setDescription(`**Attacker:** ${executor.tag} (${executor.id})\n**Action:** Mass Banning Members (${count} in 10s)\n**Punishment:** Banned from server`)
          .setTimestamp()
        ]}).catch(() => {});
      }
    }
  },
};
