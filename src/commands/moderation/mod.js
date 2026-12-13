/**
 * /mod — Full moderation: warn, mute, kick, ban, quarantine, purge, userinfo
 */
const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { Member, Punish, Guild } = require('../../storage/schemas');
const TimeMachine = require('../../intelligence/timeMachine');
const { fetchMember } = require('../../core/guildHelpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mod')
    .setDescription('⚔️ Moderation commands')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)

    .addSubcommand(s => s.setName('warn').setDescription('⚠️ Warn a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('warnings').setDescription('📋 View a user\'s warnings')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)))

    .addSubcommand(s => s.setName('clearwarns').setDescription('🧹 Clear all warnings for a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)))

    .addSubcommand(s => s.setName('mute').setDescription('🔇 Timeout a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addIntegerOption(o => o.setName('minutes').setDescription('Duration in minutes').setMinValue(1).setMaxValue(40320))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('unmute').setDescription('🔊 Remove timeout')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)))

    .addSubcommand(s => s.setName('kick').setDescription('👢 Kick a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('ban').setDescription('🔨 Ban a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason'))
      .addIntegerOption(o => o.setName('delete_days').setDescription('Days of messages to delete').setMinValue(0).setMaxValue(7)))

    .addSubcommand(s => s.setName('unban').setDescription('✅ Unban a user by ID')
      .addStringOption(o => o.setName('userid').setDescription('User ID').setRequired(true)))

    .addSubcommand(s => s.setName('quarantine').setDescription('🔒 Quarantine a user (removes all access)')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addIntegerOption(o => o.setName('minutes').setDescription('Duration (default 5)').setMinValue(1).setMaxValue(60))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('unquarantine').setDescription('🔓 Release from quarantine')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)))

    .addSubcommand(s => s.setName('purge').setDescription('🧹 Bulk delete messages')
      .addIntegerOption(o => o.setName('amount').setDescription('1–100 messages').setRequired(true).setMinValue(1).setMaxValue(100))
      .addUserOption(o => o.setName('user').setDescription('Only from this user (optional)')))

    .addSubcommand(s => s.setName('userinfo').setDescription('👤 Full user information')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))),

  async execute(interaction, client) {
    const isPublic = ['purge','userinfo'].includes(interaction.options.getSubcommand());
    await interaction.deferReply(isPublic ? {} : { flags: 64 });
    const sub    = interaction.options.getSubcommand();
    const target = interaction.options.getUser('user');
    const member = target ? await fetchMember(interaction.guild, target.id) : null;
    const reason = interaction.options.getString('reason') || 'No reason provided';
    const gId    = interaction.guild.id;

    // ── Warn ──────────────────────────────────────────────────
    if (sub === 'warn') {
      if (!member) return interaction.editReply('❌ User not in server.');
      await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { $inc: { warningCount: 1 } }, { upsert:true });
      await Punish.create({ userId: target.id, guildId: gId, moderatorId: interaction.user.id, action: 'warn', reason });
      const warnCount = await Punish.countDocuments({ userId: target.id, guildId: gId, action: 'warn', active: true });
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#FEE75C').setTitle('⚠️ Warning Issued')
        .addFields(
          { name: 'User',      value: target.tag,       inline:true },
          { name: 'Total',     value: `${warnCount}`,   inline:true },
          { name: 'Reason',    value: reason },
          { name: 'Moderator', value: interaction.user.tag },
        ).setTimestamp()] });
    }

    // ── Warnings ──────────────────────────────────────────────
    if (sub === 'warnings') {
      const warns = await Punish.find({ userId: target.id, guildId: gId }).sort({ createdAt: -1 }).limit(10);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2').setTitle(`📋 Punishments — ${target.tag}`)
        .setDescription(warns.length ? warns.map((w,i) => `**${i+1}.** \`${w.action}\` — ${w.reason} <t:${Math.floor(w.createdAt/1000)}:R>`).join('\n') : '✅ No punishments.')
        .setTimestamp()] });
    }

    // ── Clear warns ───────────────────────────────────────────
    if (sub === 'clearwarns') {
      await Punish.updateMany({ userId: target.id, guildId: gId }, { active: false });
      await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { warningCount: 0 });
      return interaction.editReply(`✅ Cleared all warnings for **${target.tag}**.`);
    }

    // ── Mute ──────────────────────────────────────────────────
    if (sub === 'mute') {
      if (!member?.moderatable) return interaction.editReply('❌ Cannot mute this user.');
      const mins = interaction.options.getInteger('minutes') || 10;
      await member.timeout(mins * 60 * 1000, reason);
      await Punish.create({
        userId: target.id,
        guildId: gId,
        moderatorId: interaction.user.id,
        action: mins <= 5 ? 'mute_5m' : 'mute_30m',
        reason: `${reason} (${mins}m)`,
      });
      return interaction.editReply(`✅ **${target.tag}** muted for **${mins} minutes**.`);
    }

    // ── Unmute ────────────────────────────────────────────────
    if (sub === 'unmute') {
      if (!member) return interaction.editReply('❌ User not found.');
      await member.timeout(null);
      return interaction.editReply(`✅ **${target.tag}** unmuted.`);
    }

    // ── Kick ──────────────────────────────────────────────────
    if (sub === 'kick') {
      if (!member?.kickable) return interaction.editReply('❌ Cannot kick this user.');
      await member.kick(reason);
      await Punish.create({ userId: target.id, guildId: gId, moderatorId: interaction.user.id, action: 'kick', reason });
      TimeMachine.record(gId, 'kick', { executor: interaction.user, target, extra: { reason } }, client);
      return interaction.editReply(`✅ **${target.tag}** kicked.`);
    }

    // ── Ban ───────────────────────────────────────────────────
    if (sub === 'ban') {
      if (!member?.bannable) return interaction.editReply('❌ Cannot ban this user.');
      const days = interaction.options.getInteger('delete_days') || 0;
      await member.ban({ reason, deleteMessageSeconds: days * 86400 });
      await Punish.create({ userId: target.id, guildId: gId, moderatorId: interaction.user.id, action: 'ban', reason });
      TimeMachine.record(gId, 'ban', { executor: interaction.user, target, extra: { reason } }, client);
      return interaction.editReply(`✅ **${target.tag}** banned.`);
    }

    // ── Unban ─────────────────────────────────────────────────
    if (sub === 'unban') {
      const uid = interaction.options.getString('userid');
      const unbanned = await interaction.guild.members.unban(uid, reason).catch(() => null);
      if (!unbanned) return interaction.editReply(`❌ Failed to unban \`${uid}\`. User may not be banned or ID is invalid.`);
      return interaction.editReply(`✅ User \`${uid}\` unbanned.`);
    }

    // ── Quarantine ────────────────────────────────────────────
    if (sub === 'quarantine') {
      if (!member) return interaction.editReply('❌ User not found.');
      const mins  = interaction.options.getInteger('minutes') || 5;
      const gCfg  = await Guild.findOne({ guildId: gId });
      const qRole = interaction.guild.roles.cache.find(r => r.name === 'Quarantined' || r.id === gCfg?.quarantineRoleId);
      if (!qRole) return interaction.editReply('❌ No quarantine role found. Create one named `Quarantined` first.');
      const saved = member.roles.cache.map(r => r.id).filter(id => id !== interaction.guild.id);
      await member.roles.set([qRole.id]);
      await Member.findOneAndUpdate(
        { userId: target.id, guildId: gId },
        { quarantined: true, savedRoles: saved, quarantineEnd: new Date(Date.now() + mins * 60 * 1000), quarantineExtended: false },
        { upsert: true }
      );
      setTimeout(async () => {
        const m = interaction.guild.members.cache.get(target.id);
        const d = await Member.findOne({ userId: target.id, guildId: gId });
        if (m && d) await m.roles.set(d.savedRoles).catch(() => {});
        await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { quarantined: false });
      }, mins * 60 * 1000);
      return interaction.editReply(`🔒 **${target.tag}** quarantined for **${mins} minutes**.`);
    }

    // ── Unquarantine ──────────────────────────────────────────
    if (sub === 'unquarantine') {
      if (!member) return interaction.editReply('❌ User not found.');
      const d = await Member.findOne({ userId: target.id, guildId: gId });
      if (d?.savedRoles) await member.roles.set(d.savedRoles).catch(() => {});
      await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { quarantined: false });
      return interaction.editReply(`✅ **${target.tag}** released from quarantine.`);
    }

    // ── Purge ─────────────────────────────────────────────────
    if (sub === 'purge') {
      const amount   = interaction.options.getInteger('amount');
      const filterUser = interaction.options.getUser('user');
      let messages = await interaction.channel.messages.fetch({ limit: 100 });
      if (filterUser) messages = messages.filter(m => m.author.id === filterUser.id);
      const toDelete = [...messages.values()].slice(0, amount);
      await interaction.channel.bulkDelete(toDelete, true).catch(() => {});
      const reply = await interaction.editReply(`✅ Deleted **${toDelete.length}** messages.`);
      setTimeout(() => interaction.deleteReply().catch(() => {}), 4000);
    }

    // ── User Info ─────────────────────────────────────────────
    if (sub === 'userinfo') {
      const mData = await Member.findOne({ userId: target.id, guildId: gId }) || {};
      const roles = member?.roles?.cache ? member.roles.cache.filter(r => r.id !== gId).sort((a,b) => b.position - a.position).map(r => r.toString()).slice(0,15).join(' ') || 'None' : 'None';
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor(member?.displayHexColor || '#5865F2')
        .setTitle(`👤 User Info — ${target.tag}`)
        .setThumbnail(target.displayAvatarURL({ size: 256 }))
        .addFields(
          { name: '🆔 ID',           value: target.id,                                                   inline:true },
          { name: '📅 Account',       value: `<t:${Math.floor(target.createdTimestamp/1000)}:R>`,         inline:true },
          { name: '📥 Joined',        value: member ? `<t:${Math.floor(member.joinedTimestamp/1000)}:R>` : 'Not in server', inline:true },
          { name: '🛡️ Trust',         value: `${mData.trustScore||50}/100`,                              inline:true },
          { name: '⚠️ Risk',          value: `${mData.riskScore||0}/100`,                                inline:true },
          { name: '⚠️ Warns',         value: `${mData.warningCount||0}`,                                 inline:true },
          { name: '🎭 Roles',         value: roles.slice(0, 1024) },
        ).setTimestamp()] });
    }
  },
};
