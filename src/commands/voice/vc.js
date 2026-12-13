/**
 * /vc — Voice Channel Controls, Music & Voice Moderation Suite
 */
const {
  SlashCommandBuilder, EmbedBuilder,
  PermissionFlagsBits, ChannelType, AttachmentBuilder,
} = require('discord.js');
const vm    = require('../../systems/voiceManager');
const vcMod = require('../../systems/vcModManager');
const { _buildQueuePage } = require('./musicCmds');
const { fetchMember, checkModHierarchy } = require('../../core/guildHelpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vc')
    .setDescription('🎵 Voice channel music, recording & voice moderation')

    .addSubcommand(s => s.setName('join').setDescription('📥 Join your voice channel'))
    .addSubcommand(s => s.setName('leave').setDescription('📤 Leave the voice channel'))

    .addSubcommand(s => s.setName('play')
      .setDescription('🎵 Play a song or playlist (YouTube / Spotify / SoundCloud)')
      .addStringOption(o => o.setName('query').setDescription('Song name or URL').setRequired(true).setAutocomplete(true)))

    .addSubcommand(s => s.setName('pause').setDescription('⏸️ Pause the current song'))
    .addSubcommand(s => s.setName('resume').setDescription('▶️ Resume the current song'))
    .addSubcommand(s => s.setName('skip').setDescription('⏭️ Skip to the next song'))
    .addSubcommand(s => s.setName('stop').setDescription('⏹️ Stop music and clear the queue'))
    .addSubcommand(s => s.setName('queue').setDescription('📋 View the current music queue'))
    .addSubcommand(s => s.setName('loop')
      .setDescription('🔁 Cycle or set loop mode (off / track / queue)')
      .addStringOption(o => o.setName('mode').setDescription('Loop mode')
        .addChoices(
          { name: 'Off', value: 'off' },
          { name: 'Track', value: 'track' },
          { name: 'Queue', value: 'queue' },
        )))
    .addSubcommand(s => s.setName('nowplaying').setDescription('🎧 Show the live Now Playing controller'))

    .addSubcommandGroup(g => g.setName('record').setDescription('🎙️ Voice recording (exports playable MP3)')
      .addSubcommand(s => s.setName('start').setDescription('🔴 Start recording the VC'))
      .addSubcommand(s => s.setName('stop').setDescription('⏹️ Stop recording and download MP3'))
    )

    // ── Voice Moderation ──
    .addSubcommand(s => s.setName('mute')
      .setDescription('🔇 Server mute a member in voice channel')
      .addUserOption(o => o.setName('user').setDescription('Member to mute').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason for server mute')))

    .addSubcommand(s => s.setName('unmute')
      .setDescription('🔊 Server unmute a member in voice channel')
      .addUserOption(o => o.setName('user').setDescription('Member to unmute').setRequired(true)))

    .addSubcommand(s => s.setName('deafen')
      .setDescription('🔕 Server deafen a member in voice channel')
      .addUserOption(o => o.setName('user').setDescription('Member to deafen').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason for deafening')))

    .addSubcommand(s => s.setName('undeafen')
      .setDescription('🔔 Server undeafen a member in voice channel')
      .addUserOption(o => o.setName('user').setDescription('Member to undeafen').setRequired(true)))

    .addSubcommand(s => s.setName('drag')
      .setDescription('🔀 Drag a member to a VC (leave channel blank to pull into YOUR VC)')
      .addUserOption(o => o.setName('user').setDescription('Member to drag').setRequired(true))
      .addChannelOption(o => o.setName('channel').setDescription('Destination VC (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('dragall')
      .setDescription('🌪️ Drag ALL members from a voice channel to another channel')
      .addChannelOption(o => o.setName('to').setDescription('Destination voice channel').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addChannelOption(o => o.setName('from').setDescription('Source voice channel (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('kick')
      .setDescription('👢 Disconnect a member from voice channel')
      .addUserOption(o => o.setName('user').setDescription('Member to disconnect').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason for disconnect')))

    .addSubcommand(s => s.setName('muteall')
      .setDescription('🔇 Server-mute everyone in a voice channel')
      .addChannelOption(o => o.setName('channel').setDescription('Voice channel (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('unmuteall')
      .setDescription('🔊 Server-unmute everyone in a voice channel')
      .addChannelOption(o => o.setName('channel').setDescription('Voice channel (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))

    .addSubcommand(s => s.setName('kickall')
      .setDescription('👢 Disconnect everyone from a voice channel')
      .addChannelOption(o => o.setName('channel').setDescription('Voice channel (default: your current VC)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused();
    if (!focused || focused.length < 2 || /^https?:\/\//i.test(focused)) {
      return interaction.respond([]);
    }
    const results = await vm.searchSuggestions(focused, 6);
    await interaction.respond(
      results.map(r => ({
        name: `${r.title.slice(0, 82)} [${r.duration}]`.slice(0, 100),
        value: r.url,
      }))
    ).catch(() => {});
  },

  async execute(interaction, client) {
    const sub       = interaction.options.getSubcommand();
    const grp       = interaction.options.getSubcommandGroup(false);
    const guild     = interaction.guild;
    const guildId   = guild.id;
    const member    = interaction.member;
    const vcChannel = member.voice?.channel;

    const isModCmd = ['mute', 'unmute', 'deafen', 'undeafen', 'drag', 'dragall', 'kick', 'muteall', 'unmuteall', 'kickall'].includes(sub);
    await interaction.deferReply(isModCmd ? { flags: 64 } : {});

    const requireVC = () => {
      if (!vcChannel) {
        interaction.editReply('❌ You need to be in a voice channel first!');
        return false;
      }
      return true;
    };

    // ── JOIN ──
    if (sub === 'join') {
      if (!requireVC()) return;
      const botPerms = vcChannel.permissionsFor(guild.members.me);
      if (!botPerms?.has(PermissionFlagsBits.Connect)) {
        return interaction.editReply('❌ I don’t have **Connect** permission for this channel!');
      }
      const connection = await vm.joinVC(vcChannel, client, interaction.channel);
      if (!connection) return interaction.editReply(`❌ ${vm.getJoinError(guildId)}`);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setDescription(`📥 Joined **${vcChannel.name}**!`)
        .setFooter({ text: 'Use /play or /music play to queue songs' })] });
    }

    // ── LEAVE ──
    if (sub === 'leave') {
      if (!vm.isInVC(guildId)) return interaction.editReply('❌ I\'m not in a voice channel!');
      vm.leaveVC(guildId);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#ED4245')
        .setDescription('📤 Left the voice channel. Goodbye! 👋')] });
    }

    // ── PLAY ──
    if (sub === 'play') {
      if (!requireVC()) return;
      const existingQ = vm.getQueue(guildId);
      if (existingQ && vm.isInVC(guildId) && existingQ.channelId !== vcChannel.id) {
        return interaction.editReply(`❌ Join <#${existingQ.channelId}> to play music right now!`);
      }
      if (!vm.isInVC(guildId)) {
        const botPerms = vcChannel.permissionsFor(guild.members.me);
        if (!botPerms?.has(PermissionFlagsBits.Connect) || !botPerms?.has(PermissionFlagsBits.Speak)) {
          return interaction.editReply('❌ I need **Connect** and **Speak** permissions in your VC!');
        }
        const conn = await vm.joinVC(vcChannel, client, interaction.channel);
        if (!conn) return interaction.editReply(`❌ ${vm.getJoinError(guildId)}`);
      }

      const query  = interaction.options.getString('query');
      const result = await vm.playTrack(guildId, query, interaction.user.tag);
      if (result.error) return interaction.editReply(`❌ ${result.error}`);

      if (result.addedCount > 1) {
        return interaction.editReply({ embeds: [new EmbedBuilder()
          .setColor('#57F287')
          .setTitle(`📚 Queued ${result.addedCount} Tracks`)
          .setDescription(`Added **${result.addedCount}** tracks${result.playlistTitle ? ` from **${result.playlistTitle}**` : ''}.\nFirst: **${result.track.title}**`)
          .setThumbnail(result.track.thumbnail || null)] });
      }

      if (result.playing) {
        const msg = await interaction.editReply(vm.buildControllerPayload(guildId));
        if (msg?.id) vm.setControllerMessage(guildId, interaction.channelId, msg.id);
        return;
      }

      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle(`📋 Added to Queue — Position #${result.position}`)
        .setThumbnail(result.track.thumbnail || null)
        .addFields(
          { name: '🎵 Track',     value: `[${result.track.title}](${result.track.url})`, inline: false },
          { name: '⏱️ Duration',  value: result.track.duration, inline: true },
          { name: '👤 Requested', value: result.track.requester, inline: true },
        )] });
    }

    if (sub === 'pause') {
      if (!(await vm.canControlMusic(member, guildId))) return interaction.editReply('❌ Join my VC first.');
      return interaction.editReply(vm.pauseTrack(guildId) ? '⏸️ Music **paused**.' : '❌ Nothing is playing!');
    }

    if (sub === 'resume') {
      if (!(await vm.canControlMusic(member, guildId))) return interaction.editReply('❌ Join my VC first.');
      return interaction.editReply(vm.resumeTrack(guildId) ? '▶️ Music **resumed**!' : '❌ Nothing is paused!');
    }

    if (sub === 'skip') {
      if (!(await vm.canControlMusic(member, guildId))) return interaction.editReply('❌ Join my VC first.');
      return interaction.editReply(vm.skipTrack(guildId) ? '⏭️ **Skipped!**' : '❌ Nothing to skip!');
    }

    if (sub === 'stop') {
      if (!(await vm.canControlMusic(member, guildId))) return interaction.editReply('❌ Join my VC first.');
      return interaction.editReply(vm.stopMusic(guildId) ? '⏹️ Music **stopped** and queue **cleared**.' : '❌ Nothing is playing!');
    }

    if (sub === 'loop') {
      if (!(await vm.canControlMusic(member, guildId))) return interaction.editReply('❌ Join my VC first.');
      const mode  = interaction.options.getString('mode');
      const state = vm.toggleLoop(guildId, mode);
      if (state === null) return interaction.editReply('❌ Not in a voice channel!');
      const labels = { off: '➡️ Loop **disabled**.', track: '🔂 Loop **Track** enabled.', queue: '🔁 Loop **Queue** enabled.' };
      return interaction.editReply(labels[state]);
    }

    if (sub === 'queue') {
      const q = vm.getQueue(guildId);
      if (!q || !q.tracks.length) return interaction.editReply('📋 The queue is **empty**.');
      return interaction.editReply(_buildQueuePage(q, 1));
    }

    if (sub === 'nowplaying') {
      const q = vm.getQueue(guildId);
      if (!q || !q.tracks.length) return interaction.editReply('❌ Nothing is playing right now!');
      const msg = await interaction.editReply(vm.buildControllerPayload(guildId));
      if (msg?.id) vm.setControllerMessage(guildId, interaction.channelId, msg.id);
      return;
    }

    // ── RECORD ──
    if (grp === 'record') {
      if (sub === 'start') {
        if (!requireVC()) return;
        if (!vm.isInVC(guildId)) {
          const conn = await vm.joinVC(vcChannel, client, interaction.channel);
          if (!conn) return interaction.editReply(`❌ ${vm.getJoinError(guildId)}`);
        }
        const result = vm.startRecording(guildId, vcChannel);
        if (result.error) return interaction.editReply(`❌ ${result.error}`);
        return interaction.editReply({ embeds: [new EmbedBuilder()
          .setColor('#ED4245')
          .setTitle('🔴 Recording Started')
          .setDescription(`Recording **${vcChannel.name}**\nUse \`/vc record stop\` to stop and download the MP3.`)
          .setTimestamp()] });
      }

      if (sub === 'stop') {
        const result = await vm.stopRecording(guildId);
        if (result.error) return interaction.editReply(`❌ ${result.error}`);
        const files = result.audioBuffer
          ? [new AttachmentBuilder(result.audioBuffer, { name: `vc-recording-${Date.now()}.mp3` })]
          : [];
        return interaction.editReply({
          embeds: [new EmbedBuilder()
            .setColor('#57F287')
            .setTitle('⏹️ Recording Stopped')
            .addFields(
              { name: '⏱️ Duration', value: `${result.duration}s`, inline: true },
              { name: '🎙️ Speakers', value: `${result.speakerCount} people`, inline: true },
            )
            .setDescription(files.length ? '✅ Mixed MP3 audio attached below!' : '⚠️ No audible speech was captured during this recording.')
            .setTimestamp()],
          files,
        });
      }
    }

    // ── VOICE MODERATION ──
    if (sub === 'mute') {
      if (!member.permissions.has(PermissionFlagsBits.MuteMembers)) {
        return interaction.editReply('❌ You need **Mute Members** permission.');
      }
      const targetUser   = interaction.options.getUser('user');
      const targetMember = await fetchMember(guild, targetUser.id);
      if (!targetMember) return interaction.editReply('❌ User is not in this server.');
      const reason = interaction.options.getString('reason') || `Server muted by ${interaction.user.tag}`;
      const res = await vcMod.applyVcMute(guild, member, targetMember, { sticky: true, reason }, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#ED4245')
        .setTitle('🔇 Member Server Muted')
        .setDescription(`**${targetUser.tag}** has been server-muted in **${res.channelName}** (sticky enabled).`)
        .addFields({ name: 'Reason', value: reason })
        .setTimestamp()] });
    }

    if (sub === 'unmute') {
      if (!member.permissions.has(PermissionFlagsBits.MuteMembers)) {
        return interaction.editReply('❌ You need **Mute Members** permission.');
      }
      const targetUser   = interaction.options.getUser('user');
      const targetMember = await fetchMember(guild, targetUser.id);
      if (!targetMember) return interaction.editReply('❌ User is not in this server.');
      const res = await vcMod.removeVcMute(guild, member, targetMember, null, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setTitle('🔊 Member Server Unmuted')
        .setDescription(`**${targetUser.tag}** has been server-unmuted.`)
        .setTimestamp()] });
    }

    if (sub === 'deafen' || sub === 'undeafen') {
      if (!member.permissions.has(PermissionFlagsBits.DeafenMembers)) {
        return interaction.editReply('❌ You need **Deafen Members** permission.');
      }
      if (!guild.members.me?.permissions.has(PermissionFlagsBits.DeafenMembers)) {
        return interaction.editReply('❌ I am missing the **Deafen Members** permission.');
      }
      const targetUser   = interaction.options.getUser('user');
      const targetMember = await fetchMember(guild, targetUser.id);
      if (!targetMember?.voice?.channel) return interaction.editReply(`❌ **${targetUser.tag}** is not in any voice channel.`);
      const hier = checkModHierarchy(member, targetMember, guild);
      if (!hier.ok) return interaction.editReply(`❌ ${hier.reason}`);
      const deaf   = sub === 'deafen';
      const reason = interaction.options.getString('reason') || `Server ${deaf ? 'deafened' : 'undeafened'} by ${interaction.user.tag}`;
      try {
        await targetMember.voice.setDeaf(deaf, reason);
        return interaction.editReply({ embeds: [new EmbedBuilder()
          .setColor(deaf ? '#ED4245' : '#57F287')
          .setTitle(deaf ? '🔕 Member Server Deafened' : '🔔 Member Server Undeafened')
          .setDescription(`**${targetUser.tag}** was server-${deaf ? 'deafened' : 'undeafened'} in **${targetMember.voice.channel.name}**.`)
          .setTimestamp()] });
      } catch (err) {
        return interaction.editReply(`❌ Failed: \`${err.message}\``);
      }
    }

    if (sub === 'drag') {
      if (!member.permissions.has(PermissionFlagsBits.MoveMembers)) {
        return interaction.editReply('❌ You need **Move Members** permission.');
      }
      const targetUser   = interaction.options.getUser('user');
      const targetMember = await fetchMember(guild, targetUser.id);
      const destChannel  = interaction.options.getChannel('channel') || vcChannel;
      if (!targetMember) return interaction.editReply('❌ User is not in this server.');
      if (!destChannel) return interaction.editReply('❌ Specify a destination `channel` or join a VC first!');
      const res = await vcMod.dragMember(guild, member, targetMember, destChannel, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setTitle('🔀 Member Dragged')
        .setDescription(`Moved **${targetUser.tag}** from **${res.fromName}** ➡️ **${res.toName}**!`)
        .setTimestamp()] });
    }

    if (sub === 'dragall') {
      if (!member.permissions.has(PermissionFlagsBits.MoveMembers)) {
        return interaction.editReply('❌ You need **Move Members** permission.');
      }
      const destChannel = interaction.options.getChannel('to');
      const fromChannel = interaction.options.getChannel('from') || vcChannel;
      if (!fromChannel) return interaction.editReply('❌ Specify a source VC or join one yourself!');
      const res = await vcMod.massDrag(guild, member, fromChannel, destChannel, {}, client);
      if (res.error) return interaction.editReply(res.error);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle('🌪️ Mass VC Drag Completed')
        .setDescription(`Moved **${res.moved}** member${res.moved !== 1 ? 's' : ''} from **${fromChannel.name}** ➡️ **${destChannel.name}**!${res.failed > 0 ? `\n*(${res.failed} failed due to permissions)*` : ''}`)
        .setTimestamp()] });
    }

    if (sub === 'kick') {
      if (!member.permissions.has(PermissionFlagsBits.MoveMembers)) {
        return interaction.editReply('❌ You need **Move Members** permission.');
      }
      const targetUser   = interaction.options.getUser('user');
      const targetMember = await fetchMember(guild, targetUser.id);
      if (!targetMember?.voice?.channel) return interaction.editReply(`❌ **${targetUser.tag}** is not in any voice channel.`);
      const hier = checkModHierarchy(member, targetMember, guild);
      if (!hier.ok) return interaction.editReply(`❌ ${hier.reason}`);
      const reason = interaction.options.getString('reason') || `Disconnected by ${interaction.user.tag}`;
      try {
        const vcName = targetMember.voice.channel.name;
        await targetMember.voice.disconnect(reason);
        return interaction.editReply({ embeds: [new EmbedBuilder()
          .setColor('#ED4245')
          .setTitle('👢 Member Disconnected')
          .setDescription(`Disconnected **${targetUser.tag}** from **${vcName}**.`)
          .addFields({ name: 'Reason', value: reason })
          .setTimestamp()] });
      } catch (err) {
        return interaction.editReply(`❌ Failed: \`${err.message}\``);
      }
    }

    if (sub === 'muteall') {
      if (!member.permissions.has(PermissionFlagsBits.MuteMembers)) {
        return interaction.editReply('❌ You need **Mute Members** permission.');
      }
      const targetVC = interaction.options.getChannel('channel') || vcChannel;
      if (!targetVC) return interaction.editReply('❌ Join a VC or specify one!');
      const members = targetVC.members.filter(m => !m.user.bot && m.id !== interaction.user.id);
      if (members.size === 0) return interaction.editReply(`❌ No other members found in **${targetVC.name}**.`);
      let count = 0;
      for (const [, m] of members) {
        const r = await vcMod.applyVcMute(guild, member, m, { sticky: false, reason: `VC MuteAll by ${interaction.user.tag}` }, client);
        if (r.success) count++;
      }
      return interaction.editReply(`🔇 Server-muted **${count}** member${count !== 1 ? 's' : ''} in **${targetVC.name}**.`);
    }

    if (sub === 'unmuteall') {
      if (!member.permissions.has(PermissionFlagsBits.MuteMembers)) {
        return interaction.editReply('❌ You need **Mute Members** permission.');
      }
      const targetVC = interaction.options.getChannel('channel') || vcChannel;
      if (!targetVC) return interaction.editReply('❌ Join a VC or specify one!');
      const members = targetVC.members.filter(m => !m.user.bot && m.voice.serverMute);
      if (members.size === 0) return interaction.editReply(`✅ No server-muted members in **${targetVC.name}**.`);
      let count = 0;
      for (const [, m] of members) {
        const r = await vcMod.removeVcMute(guild, member, m, `VC UnmuteAll by ${interaction.user.tag}`, client);
        if (r.success) count++;
      }
      return interaction.editReply(`🔊 Server-unmuted **${count}** member${count !== 1 ? 's' : ''} in **${targetVC.name}**.`);
    }

    if (sub === 'kickall') {
      if (!member.permissions.has(PermissionFlagsBits.MoveMembers)) {
        return interaction.editReply('❌ You need **Move Members** permission.');
      }
      const targetVC = interaction.options.getChannel('channel') || vcChannel;
      if (!targetVC) return interaction.editReply('❌ Join a VC or specify one!');
      const members = targetVC.members.filter(m => !m.user.bot && m.id !== interaction.user.id);
      if (members.size === 0) return interaction.editReply(`❌ No other members found in **${targetVC.name}**.`);
      let count = 0;
      for (const [, m] of members) {
        try {
          await m.voice.disconnect(`VC KickAll by ${interaction.user.tag}`);
          count++;
        } catch {}
      }
      return interaction.editReply(`👢 Disconnected **${count}** member${count !== 1 ? 's' : ''} from **${targetVC.name}**.`);
    }
  },

  // ── Music Controller Buttons (called from interactionCreate) ─
  async handleButton(interaction, client) {
    const guildId = interaction.guild.id;
    const action  = interaction.customId.slice(3); // after 'vc_'

    const allowed = await vm.canControlMusic(interaction.member, guildId);
    if (!allowed) {
      return interaction.reply({ content: '❌ Join the bot\'s voice channel (with DJ role if configured) to control playback.', flags: 64 });
    }

    const q = vm.getQueue(guildId);
    if (!q && action !== 'queue') {
      return interaction.reply({ content: '❌ Nothing is playing right now.', flags: 64 });
    }

    if (action === 'queue') {
      if (!q || !q.tracks.length) {
        return interaction.reply({ content: '📋 The queue is empty!', flags: 64 });
      }
      return interaction.reply({ ..._buildQueuePage(q, 1), flags: 64 });
    }

    await interaction.deferUpdate();

    if (action === 'pause') {
      if (q.paused) vm.resumeTrack(guildId);
      else vm.pauseTrack(guildId);
    } else if (action === 'skip') {
      vm.skipTrack(guildId);
    } else if (action === 'prev') {
      const prev = await vm.previousTrack(guildId);
      if (!prev) await interaction.followUp({ content: '❌ No previous track in history.', flags: 64 }).catch(() => {});
    } else if (action === 'stop') {
      vm.stopMusic(guildId);
    } else if (action === 'loop') {
      const state = vm.toggleLoop(guildId);
      await interaction.followUp({ content: `🔁 Loop mode: **${state?.toUpperCase()}**`, flags: 64 }).catch(() => {});
    } else if (action === 'shuffle') {
      const ok = vm.shuffleQueue(guildId);
      await interaction.followUp({ content: ok ? '🔀 Queue shuffled!' : '❌ Need 2+ upcoming tracks.', flags: 64 }).catch(() => {});
    } else if (action === 'voldown') {
      vm.setVolume(guildId, (q.volume ?? 80) - 10);
    } else if (action === 'volup') {
      vm.setVolume(guildId, (q.volume ?? 80) + 10);
    } else if (action === 'autoplay') {
      const state = vm.toggleAutoplay(guildId);
      await interaction.followUp({ content: `✨ Autoplay **${state ? 'enabled' : 'disabled'}**!`, flags: 64 }).catch(() => {});
    }
  },
};
