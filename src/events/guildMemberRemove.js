const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const { getCachedGuildConfig } = require('../core/cache');
const TimeMachine = require('../intelligence/timeMachine');
const { onSuspiciousModAction } = require('../monitoring/ghostMode');

module.exports = {
  name: 'guildMemberRemove',
  async execute(member, client) {
    if (!member?.guild) return;
    const guild = member.guild;
    const gId = guild.id;

    const gCfg = await getCachedGuildConfig(gId);
    if (gCfg?.antiNuke?.enabled === false) return;

    // Check if the member removal was a kick via audit log
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberKick, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (!entry || Date.now() - entry.createdTimestamp > 6000) return;
    if (entry.target?.id !== member.id) return; // not kicked, just left or banned (ban handled in guildBanAdd)

    const executor = entry.executor;
    if (!executor || executor.id === client.user.id) return;

    // Check whitelist or server owner
    if (executor.id === guild.ownerId || executor.id === process.env.OWNER_ID) return;
    if (gCfg?.whitelist?.includes(executor.id)) return;

    // Track rapid kicks in 10s window
    const maxKicks = gCfg?.antiNuke?.limits?.bans || 3;
    const count = client.security.trackNuke(gId, executor.id, 'kick', 10);

    // Notify ghost mode if active
    await onSuspiciousModAction(guild, executor, 'kick', count, client).catch(() => {});

    TimeMachine.record(gId, 'member_kick', { executor, target: member.user, count }, client);

    if (count >= maxKicks) {
      console.warn(`🚨 [Anti-Nuke] Mass kick threshold reached by ${executor.tag} in ${guild.name} (${count}/${maxKicks})`);
      const execMember = guild.members.cache.get(executor.id) || await guild.members.fetch(executor.id).catch(() => null);

      if (execMember?.bannable) {
        await execMember.ban({ reason: `🛡️ Anti-Nuke: Mass kick raid detected (${count} in 10s)` }).catch(() => {});
      }

      // Log alert
      const logCh = guild.channels.cache.find(c => c.name === (gCfg.alertChannel || 'security-logs') || c.name === 'mod-logs');
      if (logCh) {
        logCh.send({ embeds: [new EmbedBuilder()
          .setColor('#9B0000')
          .setTitle('🚨 ANTI-NUKE TRIGGERED: Mass Kicks')
          .setDescription(`**Attacker:** ${executor.tag} (${executor.id})\n**Action:** Mass Kicking Members (${count} in 10s)\n**Punishment:** Banned from server`)
          .setTimestamp()
        ]}).catch(() => {});
      }
    }
  },
};
