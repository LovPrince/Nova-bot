/**
 * /join  •  !join  (aliases: !j, !summon)
 * Quick "come to my voice channel" with a precise reason when it fails.
 */
const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const vm = require('../../systems/voiceManager');
const theme = require('../../ui/theme');

async function doJoin(guild, member, textChannel, client) {
  const vc = member?.voice?.channel;
  if (!vc) return { error: '❌ Join a voice channel first, then run this again.' };

  const q = vm.getQueue(guild.id);
  if (vm.isInVC(guild.id)) {
    if (q?.channelId === vc.id) return { embed: theme.info(`I'm already in <#${vc.id}> 🎧`, '📥 Already connected') };
    return { error: `❌ I'm busy in <#${q?.channelId}>. Join that channel or use \`/vc leave\` first.` };
  }

  const conn = await vm.joinVC(vc, client, textChannel);
  if (!conn) return { error: `❌ ${vm.getJoinError(guild.id)}` };

  return {
    embed: new EmbedBuilder()
      .setColor(theme.COLORS.primary)
      .setTitle('🎀 Joined Voice ⋆｡°✩')
      .setDescription(`Connected to <#${vc.id}> 💜\n${theme.LINE}\nDrop \`/play\` or \`!play <song>\` to start the vibe 🎧`),
  };
}

module.exports = {
  data: new SlashCommandBuilder().setName('join').setDescription('📥 Make the bot join your voice channel'),

  async execute(interaction, client) {
    await interaction.deferReply();
    const res = await doJoin(interaction.guild, interaction.member, interaction.channel, client);
    return interaction.editReply(res.error ? { content: res.error } : { embeds: [res.embed] });
  },

  async prefixExecute(message, args, client) {
    const res = await doJoin(message.guild, message.member, message.channel, client);
    return message.reply(res.error ? { content: res.error } : { embeds: [res.embed] });
  },
};
