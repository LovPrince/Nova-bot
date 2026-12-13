/**
 * guildMemberAdd — Full AI Risk Processing on Every Join
 */
const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const { onMemberJoin }           = require('../detection/predictiveRaid');
const { getRisk, riskLabel }     = require('../identity/trustRisk');
const { detectAlt }              = require('../identity/fingerprint');
const { handleThreatJoin }       = require('../identity/threatDatabase');
const { cacheInvites, detectUsedInvite, recordJoin, markSuspiciousJoin } = require('../detection/inviteTracker');
const { Guild, Member }          = require('../storage/schemas');
const TimeMachine                = require('../intelligence/timeMachine');
const { sendCaptcha }            = require('../systems/captcha');

module.exports = {
  async execute(member, client) {
    const { guild, user } = member;
    const gId = guild.id;

    // Cache invites BEFORE checking (fetch diff)
    // Note: Must be cached in inviteDelete/guildMemberAdd. Here we detect diff.
    const inviteInfo = await detectUsedInvite(guild);
    // Re-cache for next join
    await cacheInvites(guild);

    // Ensure DB record
    const dbMember = await Member.findOneAndUpdate(
      { userId: user.id, guildId: gId },
      { $inc: { rejoinCount: 1 }, lastSeen: new Date(), lastJoinTime: new Date(), $setOnInsert: { userId: user.id, guildId: gId } },
      { upsert: true, new: true }
    );

    const gCfg = await Guild.findOne({ guildId: gId });

    // ── 1. Quarantine bypass check ────────────────────────────
    if (dbMember.quarantined && dbMember.quarantineEnd && new Date() < dbMember.quarantineEnd) {
      const extended = !dbMember.quarantineExtended;
      if (extended) {
        await Member.findOneAndUpdate(
          { userId: user.id, guildId: gId },
          { quarantineEnd: new Date(Date.now() + 10 * 60 * 1000), quarantineExtended: true }
        );
      }
      const qRole = guild.roles.cache.find(r => r.name === 'Quarantined' || r.id === gCfg?.quarantineRoleId);
      if (qRole) await member.roles.set([qRole.id]).catch(() => {});
      _log(guild, gCfg, new EmbedBuilder()
        .setColor('#FF7043').setTitle('⚠️ Quarantine Bypass')
        .setDescription(`**${user.tag}** rejoined during quarantine. ${extended ? 'Extended to 10 min.' : ''}`)
        .setTimestamp());
      return;
    }

    // ── 2. Global threat DB check ─────────────────────────────
    const threatResult = await handleThreatJoin(member, client);
    if (threatResult?.action === 'ban') {
      TimeMachine.record(gId, 'threat_db_ban', { executor: user, extra: threatResult.threat }, client);
      return;
    }

    // ── 3. Bot addition check ─────────────────────────────────
    if (user.bot) {
      const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 1 }).catch(() => null);
      const exec = logs?.entries.first();
      if (exec?.executor && exec?.target?.id === user.id && Date.now() - exec.createdTimestamp < 5000) {
        const adderId = exec.executor.id;
        const isSafe = adderId === guild.ownerId || adderId === process.env.OWNER_ID || adderId === client.user.id || gCfg?.whitelist?.includes(adderId);
        if (!isSafe) {
          await member.ban({ reason: '🛡️ Unauthorized bot addition' }).catch(() => {});
          const adder = guild.members.cache.get(adderId) || await guild.members.fetch(adderId).catch(() => null);
          if (adder?.bannable) await adder.ban({ reason: '🛡️ Added unauthorized bot' }).catch(() => {});
          TimeMachine.record(gId, 'unauthorized_bot', { executor: exec.executor, target: user }, client);
        }
      }
      return;
    }

    // ── 4. Predictive raid analysis ───────────────────────────
    const raidPred = await onMemberJoin(member, client);

    // ── 5. AI Risk profile ────────────────────────────────────
    const risk    = await getRisk(member, gId, client.state);
    const display = riskLabel(risk.threatLevel);

    // Update DB risk score
    await Member.findOneAndUpdate(
      { userId: user.id, guildId: gId },
      { riskScore: risk.score, threatLevel: risk.threatLevel }
    ).catch(() => {});

    // Auto-action for high/critical risk
    if (risk.score >= 60 && !gCfg?.whitelist?.includes(user.id)) {
      await client.security.process('high_risk_join', { guild, member, executor: user });
      if (risk.score >= 80) {
        // Critical: quarantine
        const qRole = guild.roles.cache.find(r => r.name === 'Quarantined' || r.id === gCfg?.quarantineRoleId);
        if (qRole) {
          const saved = member.roles.cache.map(r => r.id).filter(id => id !== guild.id);
          await member.roles.set([qRole.id]).catch(() => {});
          await Member.findOneAndUpdate(
            { userId: user.id, guildId: gId },
            { quarantined: true, savedRoles: saved, quarantineEnd: new Date(Date.now() + 10 * 60 * 1000) }
          );
        }
      }

      // Log risk alert
      _log(guild, gCfg, new EmbedBuilder()
        .setColor(display.color)
        .setTitle(`${display.emoji} AI Risk Alert — ${display.label} (${risk.score}/100)`)
        .addFields(
          { name: '👤 User',    value: `${user.tag}\n${user.id}` },
          { name: '⚠️ Flags',   value: risk.flags.join('\n') || 'None' },
          { name: '🤖 Action',  value: risk.score >= 80 ? 'Quarantined 10min' : 'Monitoring elevated' },
        ).setThumbnail(user.displayAvatarURL())
        .setTimestamp());

      TimeMachine.record(gId, 'high_risk_join', { executor: user, extra: risk }, client);
    }

    // ── 6. Alt detection ──────────────────────────────────────
    const altCheck = await detectAlt(member, guild);
    if (altCheck.isAlt) {
      _log(guild, gCfg, new EmbedBuilder()
        .setColor('#FEE75C')
        .setTitle(`🧬 Possible Alt Account Detected`)
        .addFields(
          { name: '👤 New Account',   value: `${user.tag} (${user.id})` },
          { name: '🔗 Possible Alt Of', value: `<@${altCheck.possibleOriginal}>` },
          { name: '📊 Confidence',    value: `${altCheck.confidence}%` },
        ).setTimestamp());
    }

    // ── 7. Record invite + track ──────────────────────────────
    if (inviteInfo) {
      await recordJoin(guild, member, inviteInfo, client);
    }

    // ── 8. Stats ──────────────────────────────────────────────
    await Guild.findOneAndUpdate({ guildId: gId }, { $inc: { 'stats.totalJoins': 1 } }, { upsert: true });

    // ── 9. Captcha Verification ───────────────────────────────
    await sendCaptcha(member, client).catch(() => {});
  },
};

function _log(guild, gCfg, embed) {
  const ch = guild.channels.cache.find(c =>
    c.name === (gCfg?.logChannel || 'security-logs') ||
    c.name === 'mod-logs'
  );
  if (ch) ch.send({ embeds: [embed] }).catch(() => {});
}
