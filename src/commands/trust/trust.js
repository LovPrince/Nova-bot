/**
 * /trust — Full AI profile, whitelist, shadow ban, risk score
 */
const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { getTrust, getRisk, trustLabel, riskLabel } = require('../../identity/trustRisk');
const { shadowBan, shadowUnban, isShadowBanned }    = require('../../protection/shadowBan');
const { Member, Guild }                              = require('../../storage/schemas');
const { fetchMember }                                = require('../../core/guildHelpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('trust')
    .setDescription('🧠 AI Trust & Risk intelligence')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)

    .addSubcommand(s => s.setName('profile').setDescription('📊 View full AI profile for a user')
      .addUserOption(o => o.setName('user').setDescription('Target user').setRequired(true)))

    .addSubcommand(s => s.setName('score').setDescription('Quick trust + risk scores')
      .addUserOption(o => o.setName('user').setDescription('Target user').setRequired(true)))

    .addSubcommand(s => s.setName('shadowban').setDescription('👻 Shadow ban — user sees messages, others don\'t')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('shadowunban').setDescription('Remove shadow ban')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)))

    .addSubcommand(s => s.setName('whitelist').setDescription('Add user to security whitelist')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addBooleanOption(o => o.setName('add').setDescription('Add (true) or Remove (false)').setRequired(true)))

    .addSubcommand(s => s.setName('extraowner').setDescription('👑 Set Extra Owner status')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('type').setDescription('Type').setRequired(true)
        .addChoices({ name: 'Trusted', value: 'trusted' }, { name: 'Normal', value: 'normal' }, { name: 'Remove', value: 'remove' })))

    .addSubcommand(s => s.setName('leaderboard').setDescription('⚠️ Top risk members in this server')),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const sub    = interaction.options.getSubcommand();
    const target = interaction.options.getUser('user');
    const member = target ? await fetchMember(interaction.guild, target.id) : null;
    const gId    = interaction.guild.id;

    // ── Profile ───────────────────────────────────────────────
    if (sub === 'profile') {
      const trust = await getTrust(target.id, gId, client.state);
      const risk  = member ? await getRisk(member, gId, client.state) : { score: 0, flags: [], threatLevel: 'safe' };
      const tL    = trustLabel(trust);
      const rL    = riskLabel(risk.threatLevel);
      const mData = await Member.findOne({ userId: target.id, guildId: gId }) || {};
      const isSB  = isShadowBanned(gId, target.id);

      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor(tL.color)
        .setTitle(`🧠 AI Profile — ${target.tag}`)
        .setThumbnail(target.displayAvatarURL({ size: 128 }))
        .addFields(
          { name: `${tL.emoji} Trust Score`,       value: `**${Math.round(trust)}/100** — ${tL.label}`,   inline:true },
          { name: `${rL.emoji} Risk Score`,        value: `**${risk.score}/100** — ${rL.label}`,          inline:true },
          { name: '👻 Shadow Banned',               value: isSB ? '**YES**' : 'No',                        inline:true },
          { name: '🔒 Quarantined',                 value: mData.quarantined ? '**YES**' : 'No',           inline:true },
          { name: '🛡️ Whitelisted',                 value: mData.whitelisted ? '✅ Yes' : 'No',            inline:true },
          { name: '👑 Extra Owner',                 value: mData.extraOwner || '—',                        inline:true },
          { name: '📊 Trust Inputs',
            value: [
              `Active Days: **${mData.activeDays||0}**`,
              `Messages: **${mData.messageCount||0}**`,
              `Voice Min: **${mData.voiceMinutes||0}**`,
              `Warns: **${mData.warningCount||0}**`,
              `Spam Flags: **${mData.spamFlags||0}**`,
              `Phish Flags: **${mData.suspiciousLinks||0}**`,
            ].join(' | ')
          },
          { name: '⚠️ Risk Flags', value: risk.flags.length ? risk.flags.join('\n') : '✅ None detected' },
        )
        .setFooter({ text: `🤖 AI Engine | ${interaction.user.tag}` })
        .setTimestamp()] });
    }

    // ── Score ─────────────────────────────────────────────────
    if (sub === 'score') {
      const trust = await getTrust(target.id, gId, client.state);
      const risk  = member ? await getRisk(member, gId, client.state) : { score: 0, threatLevel: 'safe' };
      return interaction.editReply(`🧠 **${target.tag}** — Trust: \`${Math.round(trust)}/100\` | Risk: \`${risk.score}/100 (${risk.threatLevel.toUpperCase()})\``);
    }

    // ── Shadow Ban ────────────────────────────────────────────
    if (sub === 'shadowban') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator))
        return interaction.editReply('❌ Admin only.');
      if (!member) return interaction.editReply('❌ User is not in this server.');
      const reason = interaction.options.getString('reason') || 'No reason';
      await shadowBan(member, interaction.guild, interaction.user, reason);
      return interaction.editReply(`👻 **${target.tag}** shadow banned. They think they're chatting normally — no one else sees their messages.`);
    }

    // ── Shadow Unban ──────────────────────────────────────────
    if (sub === 'shadowunban') {
      await shadowUnban(target.id, interaction.guild, interaction.user);
      return interaction.editReply(`✅ Shadow ban removed from **${target.tag}**.`);
    }

    // ── Whitelist ─────────────────────────────────────────────
    if (sub === 'whitelist') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator))
        return interaction.editReply('❌ Admin only.');
      const { invalidateGuildConfig } = require('../../core/cache');
      const add = interaction.options.getBoolean('add');
      if (add) {
        await Guild.findOneAndUpdate({ guildId: gId }, { $addToSet: { whitelist: target.id } }, { upsert:true });
        await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { whitelisted: true }, { upsert:true });
        invalidateGuildConfig(gId);
        return interaction.editReply(`✅ **${target.tag}** whitelisted — immune to all anti-nuke actions.`);
      } else {
        await Guild.findOneAndUpdate({ guildId: gId }, { $pull: { whitelist: target.id } });
        await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { whitelisted: false });
        invalidateGuildConfig(gId);
        return interaction.editReply(`✅ **${target.tag}** removed from whitelist.`);
      }
    }

    // ── Extra Owner ───────────────────────────────────────────
    if (sub === 'extraowner') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator))
        return interaction.editReply('❌ Admin only.');
      const { invalidateGuildConfig } = require('../../core/cache');
      const type = interaction.options.getString('type');
      if (type === 'remove') {
        await Guild.findOneAndUpdate({ guildId: gId }, { $pull: { 'extraOwners.trusted': target.id, 'extraOwners.normal': target.id } });
        await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { extraOwner: null });
        invalidateGuildConfig(gId);
        return interaction.editReply(`✅ Extra Owner removed from **${target.tag}**.`);
      }
      await Guild.findOneAndUpdate({ guildId: gId }, {
        $addToSet: { [`extraOwners.${type}`]: target.id },
        $pull:     { [`extraOwners.${type === 'trusted' ? 'normal' : 'trusted'}`]: target.id },
      }, { upsert:true });
      await Member.findOneAndUpdate({ userId: target.id, guildId: gId }, { extraOwner: type }, { upsert:true });
      invalidateGuildConfig(gId);
      return interaction.editReply(`✅ **${target.tag}** → **${type === 'trusted' ? '👑 Trusted' : '🔑 Normal'} Extra Owner**.`);
    }

    // ── Leaderboard ───────────────────────────────────────────
    if (sub === 'leaderboard') {
      const top = await Member.find({ guildId: gId, riskScore: { $gt: 0 } })
        .sort({ riskScore: -1 }).limit(10);
      const lines = top.map((m, i) => `\`${i+1}.\` <@${m.userId}> — Risk: **${m.riskScore}** | Trust: **${m.trustScore || 0}** | ${(m.threatLevel || 'unknown').toUpperCase()}`);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#ED4245').setTitle('⚠️ Top Risk Members')
        .setDescription(lines.join('\n') || 'No high-risk members.')
        .setTimestamp()] });
    }
  },
};
