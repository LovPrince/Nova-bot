/**
 * Info commands: /serverinfo  /botinfo  /avatar
 */
const { SlashCommandBuilder, EmbedBuilder, ChannelType, GuildVerificationLevel } = require('discord.js');
const mongoose = require('mongoose');
const theme = require('../../ui/theme');

const VERIFY = {
  [GuildVerificationLevel.None]: 'None', [GuildVerificationLevel.Low]: 'Low',
  [GuildVerificationLevel.Medium]: 'Medium', [GuildVerificationLevel.High]: 'High',
  [GuildVerificationLevel.VeryHigh]: 'Highest',
};

const serverinfo = {
  data: new SlashCommandBuilder().setName('serverinfo').setDescription('🏰 Show details about this server'),
  async execute(interaction) {
    const g = await interaction.guild.fetch();
    const owner = await g.fetchOwner().catch(() => null);
    const ch = g.channels.cache;
    const count = (t) => ch.filter(c => c.type === t).size;
    const members = g.memberCount;
    const bots = g.members.cache.filter(m => m.user.bot).size;

    const embed = new EmbedBuilder()
      .setColor(theme.COLORS.brand)
      .setAuthor({ name: g.name, iconURL: g.iconURL() || undefined })
      .setThumbnail(g.iconURL({ size: 256 }))
      .addFields(
        { name: '👑 Owner',     value: owner ? `${owner.user}` : '`unknown`', inline: true },
        { name: '🆔 ID',        value: `\`${g.id}\``, inline: true },
        { name: '📅 Created',   value: `${theme.ts(g.createdAt, 'D')}\n${theme.ts(g.createdAt)}`, inline: true },
        { name: '👥 Members',   value: `**${members}** total${bots ? `\n🤖 ${bots} bots cached` : ''}`, inline: true },
        { name: '💬 Channels',  value: `💬 ${count(ChannelType.GuildText)} • 🔊 ${count(ChannelType.GuildVoice)}\n📁 ${count(ChannelType.GuildCategory)} • 📣 ${count(ChannelType.GuildAnnouncement)}`, inline: true },
        { name: '🎭 Roles',     value: `**${g.roles.cache.size - 1}**`, inline: true },
        { name: '🛡️ Verification', value: VERIFY[g.verificationLevel] ?? '—', inline: true },
        { name: '💎 Boosts',    value: `Tier **${g.premiumTier}** • ${g.premiumSubscriptionCount || 0} boosts`, inline: true },
        { name: '😀 Emojis',    value: `${g.emojis.cache.size}`, inline: true },
      );
    if (g.bannerURL()) embed.setImage(g.bannerURL({ size: 1024 }));
    return interaction.reply({ embeds: [embed] });
  },
};

const botinfo = {
  data: new SlashCommandBuilder().setName('botinfo').setDescription('🤖 About Guardian Angel — stats & status'),
  async execute(interaction, client) {
    const mem = process.memoryUsage();
    const users = client.guilds.cache.reduce((n, g) => n + g.memberCount, 0);
    const embed = new EmbedBuilder()
      .setColor(theme.COLORS.brand)
      .setAuthor({ name: `${theme.ICONS.crown} ${theme.BRAND} v${theme.VERSION} • Royal Edition`, iconURL: client.user.displayAvatarURL() })
      .setDescription(`${theme.ICONS.bow} Your loyal royal-purple AI butler, security & music companion ${theme.ICONS.star}\n${theme.LINE}`)
      .setThumbnail(client.user.displayAvatarURL({ size: 256 }))
      .addFields(
        { name: '🏰 Servers',   value: `\`${client.guilds.cache.size}\``, inline: true },
        { name: '👥 Users',     value: `\`${users.toLocaleString()}\``, inline: true },
        { name: '⌨️ Commands',  value: `\`${client.commands.size}\``, inline: true },
        { name: '⏰ Uptime',    value: `\`${theme.duration(client.uptime)}\``, inline: true },
        { name: '💓 Ping',      value: `\`${Math.max(0, client.ws.ping)}ms\``, inline: true },
        { name: '🗄️ Database',  value: mongoose.connection.readyState === 1 ? '`🟢 connected`' : '`🔴 offline`', inline: true },
        { name: '🧠 Memory',    value: `\`${(mem.heapUsed / 1048576).toFixed(1)} / ${(mem.rss / 1048576).toFixed(0)} MB\``, inline: true },
        { name: '🟢 Node.js',   value: `\`${process.version}\``, inline: true },
        { name: '📚 discord.js', value: `\`v${require('discord.js').version}\``, inline: true },
      );
    return interaction.reply({ embeds: [embed] });
  },
};

const avatar = {
  data: new SlashCommandBuilder()
    .setName('avatar').setDescription('🖼️ Show a member\'s avatar in full size')
    .addUserOption(o => o.setName('user').setDescription('Whose avatar? (default: you)')),
  async execute(interaction) {
    const user   = interaction.options.getUser('user') || interaction.user;
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    const global = user.displayAvatarURL({ size: 1024 });
    const server = member?.avatar ? member.displayAvatarURL({ size: 1024 }) : null;
    const embed = new EmbedBuilder()
      .setColor(member?.displayHexColor && member.displayHexColor !== '#000000' ? member.displayHexColor : theme.COLORS.primary)
      .setAuthor({ name: user.tag })
      .setTitle('🖼️ Avatar')
      .setDescription(`[PNG](${user.displayAvatarURL({ extension: 'png', size: 1024 })}) • [JPG](${user.displayAvatarURL({ extension: 'jpg', size: 1024 })}) • [WEBP](${user.displayAvatarURL({ extension: 'webp', size: 1024 })})` +
                      (server ? `\n✨ Showing **server avatar** — [global](${global})` : ''))
      .setImage(server || global);
    return interaction.reply({ embeds: [embed] });
  },
};

module.exports = { serverinfo, botinfo, avatar };
