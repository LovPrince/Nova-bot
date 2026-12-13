/**
 * Advanced Voice Moderation Commands
 * /vcmute — Quick & advanced server mute/unmute/toggle with timed duration & sticky mode
 * /vcdrag — Quick pull-to-me or move user / mass-move entire VC (with role/bot filters)
 * /vcmod  — Full VC moderation suite (panel, swap, split, dragrole, summon, mutes, etc.)
 */
const {
  SlashCommandBuilder, EmbedBuilder,
  PermissionFlagsBits, ChannelType,
} = require('discord.js');
const vcMod = require('../../systems/vcModManager');
const { VcMute } = require('../../storage/schemas');
const { fetchMember, parseDurationMs, checkModHierarchy } = require('../../core/guildHelpers');

const vcmuteCmd = {
  data: new SlashCommandBuilder()
    .setName('vcmute')
    .setDescription('🔇 Server-mute, unmute, or timed-mute members in voice (supports sticky mode)')
    .setDefaultMemberPermissions(PermissionFlagsBits.MuteMembers)
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('action').setDescription('Action to take (default: toggle)')
      .addChoices(
        { name: 'Toggle (mute if unmuted, unmute if muted)', value: 'toggle' },
        { name: 'Server Mute',   value: 'mute'   },
        { name: 'Server Unmute', value: 'unmute' },
      ))
    .addStringOption(o => o.setName('duration').setDescription('Auto-unmute duration e.g. 5m, 1h, 30s (optional)'))
    .addBooleanOption(o => o.setName('sticky').setDescription('Re-apply mute if user leaves & rejoins VC (default: true)'))
    .addStringOption(o => o.setName('reason').setDescription('Reason for server mute/unmute')),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const targetUser   = interaction.options.getUser('user');
    const targetMember = await fetchMember(interaction.guild, targetUser.id);
    if (!targetMember) return interaction.editReply('❌ User not found in this server.');

    const actionOpt = interaction.options.getString('action') || 'toggle';
    const durStr    = interaction.options.getString('duration');
    const sticky    = interaction.options.getBoolean('sticky') ?? true;
    const reason    = interaction.options.getString('reason') || `Voice action by ${interaction.user.tag}`;

    let shouldUnmute = false;
    if (actionOpt === 'unmute') {
      shouldUnmute = true;
    } else if (actionOpt === 'toggle') {
      const hasSticky = await VcMute.findOne({ guildId: interaction.guild.id, userId: targetUser.id, active: true }).catch(() => null);
      shouldUnmute = !!(targetMember.voice?.serverMute || hasSticky);
    }

    if (shouldUnmute) {
      const res = await vcMod.removeVcMute(interaction.guild, interaction.member, targetMember, reason, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setTitle('🔊 Member Server Unmuted')
        .setDescription(`**${targetUser.tag}** has been server-unmuted${res.inVC ? ` in **${targetMember.voice.channel.name}**` : ' (sticky mute cleared)'}.`)
        .addFields({ name: 'Reason', value: reason })
        .setTimestamp()] });
    }

    let durationMs = null;
    if (durStr) {
      durationMs = parseDurationMs(durStr, 'm');
      if (!durationMs || durationMs < 5000) {
        return interaction.editReply('❌ Invalid duration. Examples: `30s`, `10m`, `2h`.');
      }
    }

    const res = await vcMod.applyVcMute(interaction.guild, interaction.member, targetMember, {
      durationMs,
      sticky,
      reason,
    }, client);

    if (res.error) return interaction.editReply(res.error);

    return interaction.editReply({ embeds: [new EmbedBuilder()
      .setColor('#ED4245')
      .setTitle('🔇 Member Server Muted')
      .setDescription(`**${targetUser.tag}** was server-muted in **${res.channelName}**.`)
      .addFields(
        { name: '🔒 Sticky',   value: res.sticky ? 'Yes (persists on rejoin)' : 'No', inline: true },
        { name: '⏰ Duration', value: res.expiresAt ? `<t:${Math.floor(res.expiresAt.getTime() / 1000)}:R>` : 'Permanent until unmuted', inline: true },
        { name: '📝 Reason',   value: reason },
      )
      .setTimestamp()] });
  },

  async prefixExecute(message, args, client) {
    if (!message.member?.permissions?.has(PermissionFlagsBits.MuteMembers)) {
      return message.reply('❌ You need **Mute Members** permission.');
    }
    const targetUser = message.mentions.users.first() || (args[0] ? await client.users.fetch(args[0]).catch(() => null) : null);
    if (!targetUser) return message.reply('❌ Usage: `!vcmute @user [duration] [reason]`');
    const targetMember = await fetchMember(message.guild, targetUser.id);
    if (!targetMember) return message.reply('❌ User not in server.');

    if (targetMember.voice?.serverMute) {
      const res = await vcMod.removeVcMute(message.guild, message.member, targetMember, `Prefix unmute by ${message.author.tag}`, client);
      return message.reply(res.error || `🔊 Server-unmuted **${targetUser.tag}**.`);
    }

    let durationMs = null;
    let reasonStart = 1;
    if (args[1] && /^\d+[smhd]$/i.test(args[1])) {
      durationMs = parseDurationMs(args[1], 'm');
      reasonStart = 2;
    }
    const reason = args.slice(reasonStart).join(' ') || `Prefix mute by ${message.author.tag}`;
    const res = await vcMod.applyVcMute(message.guild, message.member, targetMember, { durationMs, sticky: true, reason }, client);
    return message.reply(res.error || `🔇 Server-muted **${targetUser.tag}**${res.expiresAt ? ` (expires <t:${Math.floor(res.expiresAt.getTime() / 1000)}:R>)` : ''}.`);
  },
};

const vcdragCmd = {
  data: new SlashCommandBuilder()
    .setName('vcdrag')
    .setDescription('🔀 Pull a member to your VC, move to another VC, or mass-drag everyone')
    .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers)
    .addUserOption(o => o.setName('user').setDescription('Specific member to drag (leave blank to drag everyone)'))
    .addChannelOption(o => o.setName('channel').setDescription('Destination VC (leave blank to pull into YOUR current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
    .addChannelOption(o => o.setName('from').setDescription('Source VC when mass-dragging (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
    .addRoleOption(o => o.setName('role').setDescription('Only drag members with this role (for mass drag)'))
    .addBooleanOption(o => o.setName('exclude_bots').setDescription('Skip bots during mass drag (default: false)')),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const targetUser  = interaction.options.getUser('user');
    const userVC      = interaction.member.voice?.channel;
    const destChannel = interaction.options.getChannel('channel') || userVC;
    const fromChannel = interaction.options.getChannel('from') || userVC;
    const roleFilter  = interaction.options.getRole('role');
    const excludeBots = interaction.options.getBoolean('exclude_bots') || false;

    if (!destChannel) {
      return interaction.editReply('❌ Specify a destination `channel` or join a voice channel first!');
    }

    // Single user drag
    if (targetUser) {
      const targetMember = await fetchMember(interaction.guild, targetUser.id);
      if (!targetMember) return interaction.editReply('❌ User not found in this server.');
      const res = await vcMod.dragMember(interaction.guild, interaction.member, targetMember, destChannel, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setTitle('🔀 Member Dragged')
        .setDescription(`Moved **${targetUser.tag}** from **${res.fromName}** ➡️ **${res.toName}**!`)
        .setTimestamp()] });
    }

    // Mass drag
    if (!fromChannel) {
      return interaction.editReply('❌ Join a voice channel or provide a `from` channel when mass-dragging!');
    }
    const res = await vcMod.massDrag(interaction.guild, interaction.member, fromChannel, destChannel, { roleFilter, excludeBots }, client);
    if (res.error) return interaction.editReply(res.error);
    return interaction.editReply({ embeds: [new EmbedBuilder()
      .setColor('#5865F2')
      .setTitle('🌪️ Mass VC Drag Complete')
      .setDescription(`Moved **${res.moved}** member${res.moved !== 1 ? 's' : ''} from **${fromChannel.name}** ➡️ **${destChannel.name}**!${res.failed > 0 ? `\n*(${res.failed} failed due to permissions)*` : ''}`)
      .setTimestamp()] });
  },

  async prefixExecute(message, args, client) {
    if (!message.member?.permissions?.has(PermissionFlagsBits.MoveMembers)) {
      return message.reply('❌ You need **Move Members** permission.');
    }
    const targetUser = message.mentions.users.first() || (args[0] ? await client.users.fetch(args[0]).catch(() => null) : null);
    const destChannel = message.mentions.channels.first() || message.member?.voice?.channel;
    if (!targetUser || !destChannel) {
      return message.reply('❌ Usage: `!vcdrag @user [#voice-channel]` (join a VC or mention destination VC).');
    }
    const targetMember = await fetchMember(message.guild, targetUser.id);
    if (!targetMember) return message.reply('❌ User not in server.');
    const res = await vcMod.dragMember(message.guild, message.member, targetMember, destChannel, client);
    return message.reply(res.error || `🔀 Dragged **${targetUser.tag}** from **${res.fromName}** ➡️ **${res.toName}**!`);
  },
};

const vcmodCmd = {
  data: new SlashCommandBuilder()
    .setName('vcmod')
    .setDescription('🎙️ Advanced Voice Moderation Suite — Panel, Sticky Mute, Swap, Split, Summon')
    .setDefaultMemberPermissions(PermissionFlagsBits.MuteMembers)

    .addSubcommand(s => s.setName('panel')
      .setDescription('🎛️ Open the interactive VC Moderation Control Panel')
      .addChannelOption(o => o.setName('channel').setDescription('VC to inspect (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('mute')
      .setDescription('🔇 Server-mute a member (supports duration & sticky mode)')
      .addUserOption(o => o.setName('user').setDescription('Member to mute').setRequired(true))
      .addStringOption(o => o.setName('duration').setDescription('Duration e.g. 10m, 1h (optional)'))
      .addBooleanOption(o => o.setName('sticky').setDescription('Re-apply if they rejoin VC (default: true)'))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('unmute')
      .setDescription('🔊 Server-unmute a member and clear sticky mute')
      .addUserOption(o => o.setName('user').setDescription('Member to unmute').setRequired(true)))

    .addSubcommand(s => s.setName('mutes')
      .setDescription('📋 View active sticky / timed VC server mutes'))

    .addSubcommand(s => s.setName('drag')
      .setDescription('🔀 Drag a member to a VC (or pull them to your VC)')
      .addUserOption(o => o.setName('user').setDescription('Member to drag').setRequired(true))
      .addChannelOption(o => o.setName('channel').setDescription('Destination VC (default: your VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('dragrole')
      .setDescription('🎭 Pull all members with a specific role into a VC')
      .addRoleOption(o => o.setName('role').setDescription('Role to pull').setRequired(true))
      .addChannelOption(o => o.setName('channel').setDescription('Destination VC (default: your VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('swap')
      .setDescription('🔄 Swap all members between two voice channels')
      .addChannelOption(o => o.setName('channel_a').setDescription('First VC').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addChannelOption(o => o.setName('channel_b').setDescription('Second VC').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('split')
      .setDescription('✂️ Randomly split a VC into two balanced teams across two VCs')
      .addChannelOption(o => o.setName('channel_a').setDescription('Team A VC').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addChannelOption(o => o.setName('channel_b').setDescription('Team B VC').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addChannelOption(o => o.setName('from').setDescription('Source VC (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('summon')
      .setDescription('📣 Pull all members from all other VCs into one VC')
      .addChannelOption(o => o.setName('channel').setDescription('Destination VC (default: your VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('muteall')
      .setDescription('🔇 Server-mute everyone in a VC (except you & optional excluded role)')
      .addChannelOption(o => o.setName('channel').setDescription('Target VC (default: your VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addRoleOption(o => o.setName('exclude_role').setDescription('Role to exempt from mute-all')))

    .addSubcommand(s => s.setName('unmuteall')
      .setDescription('🔊 Server-unmute everyone in a VC')
      .addChannelOption(o => o.setName('channel').setDescription('Target VC (default: your VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('deafen')
      .setDescription('🔕 Server-deafen a member in VC')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('undeafen')
      .setDescription('🔔 Server-undeafen a member in VC')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)))

    .addSubcommand(s => s.setName('kick')
      .setDescription('👢 Disconnect a member from VC')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason'))),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const sub    = interaction.options.getSubcommand();
    const guild  = interaction.guild;
    const myVC   = interaction.member.voice?.channel;

    if (sub === 'panel') {
      const targetVC = interaction.options.getChannel('channel') || myVC;
      if (!targetVC) return interaction.editReply('❌ Join a voice channel or specify a `channel` to open the VC Panel!');
      return interaction.editReply(vcMod.buildVcPanelPayload(guild, interaction.member, targetVC));
    }

    if (sub === 'mutes') {
      const active = await VcMute.find({ guildId: guild.id, active: true }).sort({ createdAt: -1 }).limit(20);
      if (!active.length) return interaction.editReply('✅ No active sticky or timed VC mutes.');
      const lines = active.map((d, i) => {
        const exp = d.expiresAt ? `<t:${Math.floor(new Date(d.expiresAt).getTime() / 1000)}:R>` : 'Permanent';
        return `\`${i + 1}.\` <@${d.userId}> — ${d.sticky ? '🔒 Sticky' : '🔓 Non-sticky'} • Expires: ${exp} • *${d.reason}*`;
      });
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#ED4245')
        .setTitle('🔇 Active VC Server Mutes')
        .setDescription(lines.join('\n'))
        .setTimestamp()] });
    }

    if (sub === 'mute') {
      const user = interaction.options.getUser('user');
      const target = await fetchMember(guild, user.id);
      if (!target) return interaction.editReply('❌ User not found in server.');
      const durStr = interaction.options.getString('duration');
      const durationMs = durStr ? parseDurationMs(durStr, 'm') : null;
      if (durStr && (!durationMs || durationMs < 5000)) return interaction.editReply('❌ Invalid duration (use e.g. `5m`, `1h`).');
      const sticky = interaction.options.getBoolean('sticky') ?? true;
      const reason = interaction.options.getString('reason') || `Server muted by ${interaction.user.tag}`;
      const res = await vcMod.applyVcMute(guild, interaction.member, target, { durationMs, sticky, reason }, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply(`🔇 Server-muted **${user.tag}** in **${res.channelName}**${res.expiresAt ? ` (expires <t:${Math.floor(res.expiresAt.getTime() / 1000)}:R>)` : ''}.`);
    }

    if (sub === 'unmute') {
      const user = interaction.options.getUser('user');
      const target = await fetchMember(guild, user.id);
      if (!target) return interaction.editReply('❌ User not found in server.');
      const res = await vcMod.removeVcMute(guild, interaction.member, target, null, client);
      return interaction.editReply(res.error || `🔊 Server-unmuted **${user.tag}**.`);
    }

    if (sub === 'deafen' || sub === 'undeafen') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.DeafenMembers)) {
        return interaction.editReply('❌ You need **Deafen Members** permission.');
      }
      const user = interaction.options.getUser('user');
      const target = await fetchMember(guild, user.id);
      if (!target?.voice?.channel) return interaction.editReply('❌ User is not in a voice channel.');
      const hier = checkModHierarchy(interaction.member, target, guild);
      if (!hier.ok) return interaction.editReply(`❌ ${hier.reason}`);
      const deaf = sub === 'deafen';
      await target.voice.setDeaf(deaf, interaction.options.getString('reason') || `By ${interaction.user.tag}`);
      return interaction.editReply(`${deaf ? '🔕 Server-deafened' : '🔔 Server-undeafened'} **${user.tag}**.`);
    }

    if (sub === 'muteall') {
      const targetVC = interaction.options.getChannel('channel') || myVC;
      if (!targetVC) return interaction.editReply('❌ Join a VC or specify a channel.');
      const exemptRole = interaction.options.getRole('exclude_role');
      const members = targetVC.members.filter(m => !m.user.bot && m.id !== interaction.user.id && (!exemptRole || !m.roles.cache.has(exemptRole.id)));
      let count = 0;
      for (const [, m] of members) {
        const r = await vcMod.applyVcMute(guild, interaction.member, m, { sticky: false, reason: `VC MuteAll by ${interaction.user.tag}` }, client);
        if (r.success) count++;
      }
      return interaction.editReply(`🔇 Server-muted **${count}** member${count !== 1 ? 's' : ''} in **${targetVC.name}**.`);
    }

    if (sub === 'unmuteall') {
      const targetVC = interaction.options.getChannel('channel') || myVC;
      if (!targetVC) return interaction.editReply('❌ Join a VC or specify a channel.');
      const members = targetVC.members.filter(m => !m.user.bot && m.voice.serverMute);
      let count = 0;
      for (const [, m] of members) {
        const r = await vcMod.removeVcMute(guild, interaction.member, m, `VC UnmuteAll by ${interaction.user.tag}`, client);
        if (r.success) count++;
      }
      return interaction.editReply(`🔊 Server-unmuted **${count}** member${count !== 1 ? 's' : ''} in **${targetVC.name}**.`);
    }

    // Move-based subcommands
    if (!interaction.member.permissions.has(PermissionFlagsBits.MoveMembers)) {
      return interaction.editReply('❌ You need **Move Members** permission for this action.');
    }

    if (sub === 'drag') {
      const user = interaction.options.getUser('user');
      const dest = interaction.options.getChannel('channel') || myVC;
      if (!dest) return interaction.editReply('❌ Join a VC or specify a destination `channel`.');
      const target = await fetchMember(guild, user.id);
      if (!target) return interaction.editReply('❌ User not found in server.');
      const res = await vcMod.dragMember(guild, interaction.member, target, dest, client);
      return interaction.editReply(res.error || `🔀 Dragged **${user.tag}** from **${res.fromName}** ➡️ **${res.toName}**!`);
    }

    if (sub === 'dragrole') {
      const role = interaction.options.getRole('role');
      const dest = interaction.options.getChannel('channel') || myVC;
      if (!dest) return interaction.editReply('❌ Join a VC or specify a destination `channel`.');
      const res = await vcMod.dragByRole(guild, interaction.member, role, dest, client);
      return interaction.editReply(res.error || `🎭 Dragged **${res.moved}** member${res.moved !== 1 ? 's' : ''} with <@&${role.id}> ➡️ **${dest.name}**!`);
    }

    if (sub === 'swap') {
      const chA = interaction.options.getChannel('channel_a');
      const chB = interaction.options.getChannel('channel_b');
      const res = await vcMod.swapChannels(guild, interaction.member, chA, chB, client);
      return interaction.editReply(res.error || `🔄 Swapped **${chA.name}** (${res.countA}) ⇄ **${chB.name}** (${res.countB})!`);
    }

    if (sub === 'split') {
      const chA = interaction.options.getChannel('channel_a');
      const chB = interaction.options.getChannel('channel_b');
      const from = interaction.options.getChannel('from') || myVC;
      if (!from) return interaction.editReply('❌ Join a VC or specify a `from` channel.');
      const res = await vcMod.splitChannel(guild, interaction.member, from, chA, chB, true, client);
      return interaction.editReply(res.error || `✂️ Split **${from.name}** into **${chA.name}** (${res.movedA}) and **${chB.name}** (${res.movedB})!`);
    }

    if (sub === 'summon') {
      const dest = interaction.options.getChannel('channel') || myVC;
      if (!dest) return interaction.editReply('❌ Join a VC or specify a destination `channel`.');
      const res = await vcMod.summonAll(guild, interaction.member, dest, true, client);
      return interaction.editReply(res.error || `📣 Summoned **${res.moved}** member${res.moved !== 1 ? 's' : ''} into **${dest.name}**!`);
    }

    if (sub === 'kick') {
      const user = interaction.options.getUser('user');
      const target = await fetchMember(guild, user.id);
      if (!target?.voice?.channel) return interaction.editReply('❌ User is not in a voice channel.');
      const hier = checkModHierarchy(interaction.member, target, guild);
      if (!hier.ok) return interaction.editReply(`❌ ${hier.reason}`);
      const reason = interaction.options.getString('reason') || `Disconnected by ${interaction.user.tag}`;
      await target.voice.disconnect(reason);
      return interaction.editReply(`👢 Disconnected **${user.tag}** from VC.`);
    }
  },
};

module.exports = { vcmuteCmd, vcdragCmd, vcmodCmd };
