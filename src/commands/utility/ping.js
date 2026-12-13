/**
 * /ping — latency & health card
 */
const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const mongoose = require('mongoose');
const theme = require('../../ui/theme');

const grade = (ms) => ms < 120 ? ['💜 Sparkling Fast', theme.COLORS.primary]
                    : ms < 250 ? ['🌸 Smooth & Cozy', theme.COLORS.brand]
                    : ms < 450 ? ['🩰 Slightly Sleepy', theme.COLORS.warning]
                    :            ['💔 Feeling Laggy', theme.COLORS.danger];

module.exports = {
  data: new SlashCommandBuilder().setName('ping').setDescription('🏓 Check the bot\'s latency and health'),

  async execute(interaction, client) {
    const sent = await interaction.deferReply({ fetchReply: true });
    const api  = sent.createdTimestamp - interaction.createdTimestamp;
    const ws   = Math.max(0, client.ws.ping);

    let db = null;
    if (mongoose.connection.readyState === 1) {
      try { const t = Date.now(); await mongoose.connection.db.admin().ping(); db = Date.now() - t; } catch {}
    }
    const [rating, color] = grade(Math.max(api, ws));

    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(`${theme.ICONS.bow} Pong, cutie!`)
      .setDescription(`${rating}\n${theme.bar(Math.max(0, 500 - api), 500)}\n${theme.SUBLINE}`)
      .addFields(
        { name: '⚡ API',       value: `\`${api}ms\``, inline: true },
        { name: '💓 Gateway',   value: `\`${ws}ms\``,  inline: true },
        { name: '🗄️ Database',  value: db !== null ? `\`${db}ms\`` : '`offline`', inline: true },
        { name: '⏰ Uptime',    value: `\`${theme.duration(client.uptime)}\``, inline: true },
        { name: '🏰 Servers',   value: `\`${client.guilds.cache.size}\``, inline: true },
        { name: '🧠 Memory',    value: `\`${(process.memoryUsage().rss / 1048576).toFixed(0)} MB\``, inline: true },
      );
    return interaction.editReply({ embeds: [embed] });
  },
};
