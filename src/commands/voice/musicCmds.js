/**
 * /music & /play — Hydra / Hade-Style Advanced Music System
 *
 * Includes:
 * - Live YouTube autocomplete on query
 * - YouTube videos & playlists, Spotify tracks/playlists/albums, SoundCloud, direct streams
 * - Hydra-style live Now Playing dashboard + dedicated Music Request Channel (/music setup)
 * - FFmpeg audio filters, seek, previous history, loop modes, shuffle, autoplay, 24/7, lyrics, DJ role
 * - Full prefix command support (!play, !p, !skip, !stop, !pause, !resume, !queue, !np, !vol, !prev, !dc)
 */
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  PermissionFlagsBits,
  ChannelType,
} = require('discord.js');
const vm = require('../../systems/voiceManager');
const { Guild } = require('../../storage/schemas');
const { invalidateGuildConfig } = require('../../core/cache');
const { parseDurationMs, formatSeconds } = require('../../core/guildHelpers');
const theme = require('../../ui/theme');

// Cache search results briefly for /music search select menu
const searchCache = new Map(); // interactionId -> { tracks[], userId }

function _ensureSameVC(member, guildId) {
  const vc = member.voice?.channel;
  if (!vc) return { ok: false, error: '❌ You need to be in a voice channel first!' };
  const q = vm.getQueue(guildId);
  if (q && vm.isInVC(guildId) && q.channelId !== vc.id) {
    return { ok: false, error: `❌ Join <#${q.channelId}> to use music commands right now!` };
  }
  return { ok: true, vc };
}

function _buildQueuePage(q, page = 1) {
  const perPage = 10;
  const upcoming = q.tracks.slice(1);
  const totalPages = Math.max(1, Math.ceil(upcoming.length / perPage));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const start = (safePage - 1) * perPage;
  const slice = upcoming.slice(start, start + perPage);

  const current = q.tracks[0];
  const totalSecs = q.tracks.reduce((sum, t) => sum + (t.seconds || 0), 0);
  const loopText = q.loop === 'track' ? '🔂 Track' : q.loop === 'queue' ? '🔁 Queue' : 'Off';

  const descLines = [
    `**▶️ Now Playing:** [${current.title}](${current.url}) — \`${current.duration}\` (${current.requester})`,
    '',
    slice.length
      ? slice.map((t, i) => `\`${start + i + 1}.\` [${t.title.slice(0, 55)}](${t.url}) — \`${t.duration}\` • ${t.requester}`).join('\n')
      : '*No upcoming tracks in queue.*',
  ];

  const embed = new EmbedBuilder()
    .setColor(theme.COLORS.primary)
    .setTitle(`🎀 Music Queue • ${q.tracks.length} track${q.tracks.length !== 1 ? 's' : ''}`)
    .setDescription(`${theme.LINE}\n` + descLines.join('\n').slice(0, 4000))
    .addFields(
      { name: '⏱️ Total Time', value: `\`${formatSeconds(totalSecs)}\``, inline: true },
      { name: '🔁 Loop',       value: loopText,                          inline: true },
      { name: '🔊 Volume',     value: `\`${q.volume}%\``,                inline: true },
    )
    .setFooter({ text: `${theme.ICONS.crown} Page ${safePage}/${totalPages} • Vibe: ${vm.AUDIO_FILTERS[q.filter]?.label || 'Off'}` });

  const row = totalPages > 1
    ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`music_qpage_${safePage - 1}`).setEmoji('◀️').setLabel('Prev').setStyle(ButtonStyle.Primary).setDisabled(safePage <= 1),
        new ButtonBuilder().setCustomId(`music_qpage_${safePage + 1}`).setEmoji('▶️').setLabel('Next').setStyle(ButtonStyle.Primary).setDisabled(safePage >= totalPages),
      )]
    : [];

  return { embeds: [embed], components: row };
}

async function _handlePlayCore(guild, member, textChannel, query, client, mode = 'normal', preResolved = null) {
  const check = _ensureSameVC(member, guild.id);
  if (!check.ok) return { error: check.error };

  const vcChannel = check.vc;
  const alreadyInVC = vm.isInVC(guild.id);
  const q = vm.getQueue(guild.id);
  const willPlayImmediately = !alreadyInVC || !q?.tracks?.length || mode === 'skip';

  const resolveJob = preResolved
    ? Promise.resolve(preResolved)
    : vm.resolveTracks(query, member.user.tag).then(async (res) => {
        if (res?.tracks?.length === 1) {
          if (willPlayImmediately) await vm.prefetchTrack(res.tracks[0]);
          else if ((q?.tracks?.length || 0) <= 1) vm.prefetchTrack(res.tracks[0]).catch(() => {});
        }
        return res;
      });

  if (!alreadyInVC) {
    const botPerms = vcChannel.permissionsFor(guild.members.me);
    if (!botPerms?.has(PermissionFlagsBits.Connect) || !botPerms?.has(PermissionFlagsBits.Speak)) {
      return { error: '❌ I need **Connect** and **Speak** permissions in your voice channel!' };
    }
    const [conn, resolved] = await Promise.all([
      vm.joinVC(vcChannel, client, textChannel),
      resolveJob,
    ]);
    if (!conn) return { error: `❌ ${vm.getJoinError(guild.id)}` };
    preResolved = resolved;
  } else {
    preResolved = await resolveJob;
  }

  const opts = {
    playNext: mode === 'next',
    playSkip: mode === 'skip',
    preResolved,
  };

  const result = await vm.playTrack(guild.id, query, member.user.tag, opts);
  if (result.error) return { error: `❌ ${result.error}` };

  if (result.addedCount > 1) {
    const embed = new EmbedBuilder()
      .setColor(theme.COLORS.brand)
      .setTitle(`🎀 Queued ${result.addedCount} Tracks`)
      .setDescription(`${theme.LINE}\nAdded **${result.addedCount}** tracks${result.playlistTitle ? ` from **${result.playlistTitle}**` : ''}!\n\nFirst up: **${result.track.title}**`)
      .setThumbnail(result.track.thumbnail || null)
      .setFooter({ text: `${theme.ICONS.crown} Requested by ${member.user.tag}` });
    return { payload: { embeds: [embed] }, trackResult: result };
  }

  if (result.playing) {
    return { payload: vm.buildControllerPayload(guild.id), isController: true, trackResult: result };
  }

  const embed = new EmbedBuilder()
    .setColor(theme.COLORS.pookie)
    .setTitle(`💜 Added to Queue • #${result.position}`)
    .setThumbnail(result.track.thumbnail || null)
    .addFields(
      { name: '🎧 Track',     value: `[${result.track.title}](${result.track.url})`, inline: false },
      { name: '⏱️ Duration',  value: result.track.duration, inline: true },
      { name: '🎀 Requested', value: result.track.requester, inline: true },
    );
  return { payload: { embeds: [embed] }, trackResult: result };
}

async function _fetchLyrics(query) {
  const clean = query
    .replace(/\(official.*?\)|\[official.*?\]|\(lyrics.*?\)|\[lyrics.*?\]|\(audio.*?\)|ft\..*|feat\..*/gi, '')
    .trim();

  // Try lrclib.net (free, no key, reliable)
  try {
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(clean)}`, {
      headers: { 'User-Agent': 'GuardianAngelBot/3.0' },
    });
    if (res.ok) {
      const list = await res.json();
      const match = Array.isArray(list) ? list.find(x => x.plainLyrics) : null;
      if (match) {
        return {
          title:  `${match.artistName} — ${match.trackName}`,
          lyrics: match.plainLyrics,
          source: 'LRCLIB',
        };
      }
    }
  } catch {}

  // Fallback: lyrics.ovh if formatted as "Artist - Song"
  if (clean.includes('-')) {
    const [artist, ...rest] = clean.split('-');
    const title = rest.join('-').trim();
    try {
      const res = await fetch(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist.trim())}/${encodeURIComponent(title)}`);
      if (res.ok) {
        const data = await res.json();
        if (data?.lyrics) {
          return { title: `${artist.trim()} — ${title}`, lyrics: data.lyrics, source: 'lyrics.ovh' };
        }
      }
    } catch {}
  }

  return null;
}

// ── /music Command Suite ──────────────────────────────────────
const musicCmd = {
  data: new SlashCommandBuilder()
    .setName('music')
    .setDescription('🎶 Hydra-style advanced music player & controls')

    .addSubcommand(s => s.setName('play')
      .setDescription('🎵 Play or queue a song / playlist (YouTube, Spotify, SoundCloud)')
      .addStringOption(o => o.setName('query').setDescription('Song name or URL').setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName('mode').setDescription('Queue placement')
        .addChoices(
          { name: 'Add to end of queue', value: 'normal' },
          { name: 'Play next (top of queue)', value: 'next' },
          { name: 'Play immediately (skip current)', value: 'skip' },
        )))

    .addSubcommand(s => s.setName('search')
      .setDescription('🔎 Search YouTube and pick from the top 5 results')
      .addStringOption(o => o.setName('query').setDescription('Search query').setRequired(true)))

    .addSubcommand(s => s.setName('pause').setDescription('⏸️ Pause playback'))
    .addSubcommand(s => s.setName('resume').setDescription('▶️ Resume playback'))
    .addSubcommand(s => s.setName('skip').setDescription('⏭️ Skip to the next song'))
    .addSubcommand(s => s.setName('previous').setDescription('⏮️ Play the previous song from history'))
    .addSubcommand(s => s.setName('stop').setDescription('⏹️ Stop music and clear the queue'))

    .addSubcommand(s => s.setName('skipto')
      .setDescription('⏩ Jump to a specific position in the queue')
      .addIntegerOption(o => o.setName('position').setDescription('Queue position (1+)').setRequired(true).setMinValue(1)))

    .addSubcommand(s => s.setName('queue')
      .setDescription('📋 View the music queue')
      .addIntegerOption(o => o.setName('page').setDescription('Page number').setMinValue(1)))

    .addSubcommand(s => s.setName('nowplaying').setDescription('🎧 Show the live Now Playing controller'))

    .addSubcommand(s => s.setName('loop')
      .setDescription('🔁 Set loop mode')
      .addStringOption(o => o.setName('mode').setDescription('Loop mode (leave blank to cycle)')
        .addChoices(
          { name: 'Off',   value: 'off'   },
          { name: 'Track (repeat current song)', value: 'track' },
          { name: 'Queue (repeat entire queue)', value: 'queue' },
        )))

    .addSubcommand(s => s.setName('shuffle').setDescription('🔀 Shuffle the upcoming queue'))

    .addSubcommand(s => s.setName('volume')
      .setDescription('🔊 Set playback volume (0–150%)')
      .addIntegerOption(o => o.setName('level').setDescription('Volume percentage').setRequired(true).setMinValue(0).setMaxValue(150)))

    .addSubcommand(s => s.setName('seek')
      .setDescription('⏱️ Jump to a timestamp in the current track')
      .addStringOption(o => o.setName('position').setDescription('Timestamp (e.g. 1:30 or 90s)').setRequired(true)))

    .addSubcommand(s => s.setName('filter')
      .setDescription('🎛️ Apply a real-time FFmpeg audio filter')
      .addStringOption(o => o.setName('preset').setDescription('Audio filter preset').setRequired(true)
        .addChoices(
          ...Object.entries(vm.AUDIO_FILTERS).map(([value, f]) => ({ name: `${f.emoji} ${f.label}`, value }))
        )))

    .addSubcommand(s => s.setName('remove')
      .setDescription('🗑️ Remove a track from the queue')
      .addIntegerOption(o => o.setName('position').setDescription('Queue position (1+)').setRequired(true).setMinValue(1)))

    .addSubcommand(s => s.setName('move')
      .setDescription('↕️ Move a track in the queue')
      .addIntegerOption(o => o.setName('from').setDescription('Current position').setRequired(true).setMinValue(1))
      .addIntegerOption(o => o.setName('to').setDescription('Target position').setRequired(true).setMinValue(1)))

    .addSubcommand(s => s.setName('clear').setDescription('🧹 Clear all upcoming tracks (keeps current song)'))
    .addSubcommand(s => s.setName('autoplay').setDescription('✨ Toggle Autoplay (auto-queues similar tracks when queue ends)'))
    .addSubcommand(s => s.setName('247').setDescription('♾️ Toggle 24/7 mode (stay in VC permanently)'))

    .addSubcommand(s => s.setName('lyrics')
      .setDescription('📝 Fetch lyrics for the current song or a custom query')
      .addStringOption(o => o.setName('query').setDescription('Song title (default: currently playing)')))

    .addSubcommand(s => s.setName('setup')
      .setDescription('🎛️ Create or set a Hydra-style Music Request Channel with live player')
      .addChannelOption(o => o.setName('channel').setDescription('Existing text channel (blank = auto-create #music-requests)').addChannelTypes(ChannelType.GuildText)))

    .addSubcommand(s => s.setName('dj')
      .setDescription('🎧 Set or clear the DJ role allowed to control music')
      .addRoleOption(o => o.setName('role').setDescription('DJ role (leave blank to allow everyone)'))),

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
    const sub     = interaction.options.getSubcommand();
    const guild   = interaction.guild;
    const guildId = guild.id;
    const member  = interaction.member;

    const ephemeralSubs = ['setup', 'dj'];
    await interaction.deferReply(ephemeralSubs.includes(sub) ? { flags: 64 } : {});

    // ── Play ──
    if (sub === 'play') {
      const query = interaction.options.getString('query');
      const mode  = interaction.options.getString('mode') || 'normal';
      const res   = await _handlePlayCore(guild, member, interaction.channel, query, client, mode);
      if (res.error) return interaction.editReply(res.error);
      const reply = await interaction.editReply(res.payload);
      if (res.isController && reply?.id) vm.setControllerMessage(guildId, interaction.channelId, reply.id);
      return;
    }

    // ── Search ──
    if (sub === 'search') {
      const check = _ensureSameVC(member, guildId);
      if (!check.ok) return interaction.editReply(check.error);

      const query = interaction.options.getString('query');
      const results = await vm.searchSuggestions(query, 5);
      if (!results.length) return interaction.editReply(`❌ No results found for \`${query}\`.`);

      const token = `${interaction.id}`;
      searchCache.set(token, { tracks: results, userId: interaction.user.id });
      setTimeout(() => searchCache.delete(token), 120_000);

      const embed = new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle(`🔎 Search Results for "${query.slice(0, 80)}"`)
        .setDescription(results.map((r, i) => `\`${i + 1}.\` **${r.title}** — \`${r.duration}\` • ${r.author}`).join('\n'));

      const select = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`music_pick_${token}`)
          .setPlaceholder('Select a track to play...')
          .addOptions(results.map((r, i) => ({
            label: `${i + 1}. ${r.title}`.slice(0, 100),
            description: `${r.author} • ${r.duration}`.slice(0, 100),
            value: String(i),
          })))
      );

      return interaction.editReply({ embeds: [embed], components: [select] });
    }

    // ── Admin / Config: Setup & DJ ──
    if (sub === 'setup') {
      if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.editReply('❌ You need **Manage Server** permission to set up the music channel.');
      }
      let ch = interaction.options.getChannel('channel');
      if (!ch) {
        ch = guild.channels.cache.find(c => c.name === 'music-requests' && c.type === ChannelType.GuildText)
          || await guild.channels.create({
            name: 'music-requests',
            type: ChannelType.GuildText,
            topic: '🎶 Type any song name or paste a YouTube/Spotify link to play music!',
            reason: 'Hydra-style Music Channel Setup',
          }).catch(() => null);
      }
      if (!ch) return interaction.editReply('❌ Failed to create or access the music channel.');

      const payload = vm.buildControllerPayload(guildId);
      const ctrlMsg = await ch.send(payload).catch(() => null);
      if (!ctrlMsg) return interaction.editReply(`❌ I don't have permission to send messages in <#${ch.id}>.`);

      await Guild.findOneAndUpdate(
        { guildId },
        { 'music.channelId': ch.id, 'music.controllerMsgId': ctrlMsg.id },
        { upsert: true }
      );
      invalidateGuildConfig(guildId);
      return interaction.editReply(`✅ Hydra-style Music Request Channel ready in <#${ch.id}>! Just type song names or paste links there.`);
    }

    if (sub === 'dj') {
      if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.editReply('❌ You need **Manage Server** permission to set the DJ role.');
      }
      const role = interaction.options.getRole('role');
      await Guild.findOneAndUpdate(
        { guildId },
        { 'music.djRoleId': role ? role.id : null },
        { upsert: true }
      );
      invalidateGuildConfig(guildId);
      return interaction.editReply(role
        ? `🎧 DJ role set to <@&${role.id}>.`
        : '🎧 DJ role cleared — everyone in VC can control music.');
    }

    // ── Lyrics ──
    if (sub === 'lyrics') {
      const q = vm.getQueue(guildId);
      const query = interaction.options.getString('query') || q?.tracks?.[0]?.title;
      if (!query) return interaction.editReply('❌ Nothing is playing and no song query was provided.');
      const res = await _fetchLyrics(query);
      if (!res) return interaction.editReply(`❌ Could not find lyrics for **${query}**.`);
      const text = res.lyrics.length > 3900 ? res.lyrics.slice(0, 3900) + '\n\n*...truncated*' : res.lyrics;
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#9B59B6')
        .setTitle(`📝 Lyrics — ${res.title.slice(0, 200)}`)
        .setDescription(text)
        .setFooter({ text: `Source: ${res.source}` })] });
    }

    // ── Queue & NowPlaying (read-only) ──
    if (sub === 'queue') {
      const q = vm.getQueue(guildId);
      if (!q || !q.tracks.length) return interaction.editReply('📋 The queue is **empty**. Use `/music play` to add songs!');
      const page = interaction.options.getInteger('page') || 1;
      return interaction.editReply(_buildQueuePage(q, page));
    }

    if (sub === 'nowplaying') {
      const q = vm.getQueue(guildId);
      if (!q || !q.tracks.length) return interaction.editReply('❌ Nothing is playing right now!');
      const reply = await interaction.editReply(vm.buildControllerPayload(guildId));
      if (reply?.id) vm.setControllerMessage(guildId, interaction.channelId, reply.id);
      return;
    }

    // ── Playback Controls (DJ / VC member check) ──
    const allowed = await vm.canControlMusic(member, guildId);
    if (!allowed) {
      return interaction.editReply('❌ You must be in the bot\'s voice channel (and hold the DJ role if configured) to control playback.');
    }

    if (sub === 'pause') {
      return interaction.editReply(vm.pauseTrack(guildId) ? '⏸️ Playback **paused**.' : '❌ Nothing is playing or already paused.');
    }
    if (sub === 'resume') {
      return interaction.editReply(vm.resumeTrack(guildId) ? '▶️ Playback **resumed**!' : '❌ Playback is not paused.');
    }
    if (sub === 'skip') {
      return interaction.editReply(vm.skipTrack(guildId) ? '⏭️ **Skipped** to the next track!' : '❌ Nothing to skip.');
    }
    if (sub === 'previous') {
      const prev = await vm.previousTrack(guildId);
      return interaction.editReply(prev ? `⏮️ Playing previous track: **${prev.title}**` : '❌ No previous track in history.');
    }
    if (sub === 'stop') {
      return interaction.editReply(vm.stopMusic(guildId) ? '⏹️ Music **stopped** and queue **cleared**.' : '❌ Nothing is playing.');
    }
    if (sub === 'skipto') {
      const pos = interaction.options.getInteger('position');
      const target = vm.skipTo(guildId, pos);
      return interaction.editReply(target ? `⏩ Jumped to position **#${pos}**!` : '❌ Invalid queue position.');
    }
    if (sub === 'loop') {
      const mode = interaction.options.getString('mode');
      const state = vm.toggleLoop(guildId, mode);
      if (state === null) return interaction.editReply('❌ Not in a voice channel.');
      const labels = { off: '➡️ Loop **disabled**.', track: '🔂 Loop set to **Current Track**.', queue: '🔁 Loop set to **Entire Queue**.' };
      return interaction.editReply(labels[state]);
    }
    if (sub === 'shuffle') {
      return interaction.editReply(vm.shuffleQueue(guildId) ? '🔀 Queue **shuffled**!' : '❌ Need at least 2 upcoming tracks to shuffle.');
    }
    if (sub === 'volume') {
      const vol = interaction.options.getInteger('level');
      const res = vm.setVolume(guildId, vol);
      if (res === null) return interaction.editReply('❌ Not in a voice channel.');
      await Guild.findOneAndUpdate({ guildId }, { 'music.defaultVolume': res }, { upsert: true }).catch(() => {});
      return interaction.editReply(`🔊 Volume set to **${res}%**.`);
    }
    if (sub === 'seek') {
      const posStr = interaction.options.getString('position');
      const ms = parseDurationMs(posStr, 's');
      if (ms === null) return interaction.editReply('❌ Invalid timestamp. Examples: `1:30`, `45s`, `90`.');
      const res = await vm.seekTrack(guildId, Math.floor(ms / 1000));
      return interaction.editReply(res.error ? `❌ ${res.error}` : `⏱️ Seeked to **${res.position}**.`);
    }
    if (sub === 'filter') {
      const preset = interaction.options.getString('preset');
      const res = await vm.setFilter(guildId, preset);
      return interaction.editReply(res.error ? `❌ ${res.error}` : `🎛️ Audio filter set to **${res.filter.emoji} ${res.filter.label}**!`);
    }
    if (sub === 'remove') {
      const pos = interaction.options.getInteger('position');
      const removed = vm.removeTrack(guildId, pos);
      return interaction.editReply(removed ? `🗑️ Removed **${removed.title}** from queue.` : '❌ Invalid queue position.');
    }
    if (sub === 'move') {
      const from = interaction.options.getInteger('from');
      const to   = interaction.options.getInteger('to');
      const moved = vm.moveTrack(guildId, from, to);
      return interaction.editReply(moved ? `↕️ Moved **${moved.title}** from #${from} to #${to}.` : '❌ Invalid queue positions.');
    }
    if (sub === 'clear') {
      const count = vm.clearQueue(guildId);
      return interaction.editReply(`🧹 Cleared **${count}** upcoming track${count !== 1 ? 's' : ''}.`);
    }
    if (sub === 'autoplay') {
      const state = vm.toggleAutoplay(guildId);
      if (state === null) return interaction.editReply('❌ Not in a voice channel.');
      await Guild.findOneAndUpdate({ guildId }, { 'music.autoplay': state }, { upsert: true }).catch(() => {});
      return interaction.editReply(`✨ Autoplay **${state ? 'enabled' : 'disabled'}**!`);
    }
    if (sub === '247') {
      const state = vm.toggle247(guildId);
      if (state === null) return interaction.editReply('❌ Join a voice channel first with `/vc join` or `/play`!');
      await Guild.findOneAndUpdate({ guildId }, { 'music.twentyFourSeven': state }, { upsert: true }).catch(() => {});
      return interaction.editReply(`♾️ 24/7 mode **${state ? 'enabled' : 'disabled'}**.`);
    }
  },
};

// ── Top-level /play shortcut + prefix support ─────────────────
const playCmd = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('🎵 Quick play a song or playlist (YouTube / Spotify / SoundCloud)')
    .addStringOption(o => o.setName('query').setDescription('Song name or URL').setRequired(true).setAutocomplete(true))
    .addStringOption(o => o.setName('mode').setDescription('Queue placement')
      .addChoices(
        { name: 'Add to end of queue', value: 'normal' },
        { name: 'Play next (top of queue)', value: 'next' },
        { name: 'Play immediately (skip current)', value: 'skip' },
      )),

  autocomplete: musicCmd.autocomplete,

  async execute(interaction, client) {
    await interaction.deferReply();
    const query = interaction.options.getString('query');
    const mode  = interaction.options.getString('mode') || 'normal';
    const res   = await _handlePlayCore(interaction.guild, interaction.member, interaction.channel, query, client, mode);
    if (res.error) return interaction.editReply(res.error);
    const reply = await interaction.editReply(res.payload);
    if (res.isController && reply?.id) vm.setControllerMessage(interaction.guild.id, interaction.channelId, reply.id);
  },

  async prefixExecute(message, args, client) {
    const query = args.join(' ').trim();
    if (!query) return message.reply('❌ Usage: `!play <song name or URL>`');
    const res = await _handlePlayCore(message.guild, message.member, message.channel, query, client, 'normal');
    if (res.error) return message.reply(res.error);
    const reply = await message.reply(res.payload);
    if (res.isController && reply?.id) vm.setControllerMessage(message.guild.id, message.channel.id, reply.id);
  },
};

// ── Prefix-only shortcuts (!skip, !stop, !pause, !resume, !queue, !nowplaying, !previous, !volume, !leave) ──
const prefixCommands = {
  skip: {
    async prefixExecute(message) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      return message.reply(vm.skipTrack(message.guild.id) ? '⏭️ **Skipped!**' : '❌ Nothing to skip.');
    },
  },
  stop: {
    async prefixExecute(message) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      return message.reply(vm.stopMusic(message.guild.id) ? '⏹️ **Stopped** and cleared queue.' : '❌ Nothing is playing.');
    },
  },
  pause: {
    async prefixExecute(message) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      return message.reply(vm.pauseTrack(message.guild.id) ? '⏸️ **Paused**.' : '❌ Nothing is playing.');
    },
  },
  resume: {
    async prefixExecute(message) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      return message.reply(vm.resumeTrack(message.guild.id) ? '▶️ **Resumed**!' : '❌ Not paused.');
    },
  },
  previous: {
    async prefixExecute(message) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      const prev = await vm.previousTrack(message.guild.id);
      return message.reply(prev ? `⏮️ Playing previous: **${prev.title}**` : '❌ No previous track.');
    },
  },
  queue: {
    async prefixExecute(message, args) {
      const q = vm.getQueue(message.guild.id);
      if (!q || !q.tracks.length) return message.reply('📋 Queue is empty.');
      const page = parseInt(args[0], 10) || 1;
      return message.reply(_buildQueuePage(q, page));
    },
  },
  nowplaying: {
    async prefixExecute(message) {
      const q = vm.getQueue(message.guild.id);
      if (!q || !q.tracks.length) return message.reply('❌ Nothing is playing.');
      const reply = await message.reply(vm.buildControllerPayload(message.guild.id));
      if (reply?.id) vm.setControllerMessage(message.guild.id, message.channel.id, reply.id);
    },
  },
  volume: {
    async prefixExecute(message, args) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      const vol = parseInt(args[0], 10);
      if (Number.isNaN(vol)) return message.reply('❌ Usage: `!vol <0-150>`');
      const res = vm.setVolume(message.guild.id, vol);
      return message.reply(res !== null ? `🔊 Volume set to **${res}%**.` : '❌ Not in VC.');
    },
  },
  leave: {
    async prefixExecute(message) {
      if (!(await vm.canControlMusic(message.member, message.guild.id))) return message.reply('❌ Join the VC first.');
      if (!vm.isInVC(message.guild.id)) return message.reply('❌ Not in a VC.');
      vm.leaveVC(message.guild.id);
      return message.reply('📤 Left the voice channel.');
    },
  },
};

// ── Handle Music Select Menus & Queue Pagination Buttons ──────
async function handleMusicComponent(interaction, client) {
  const id = interaction.customId;

  // Search track picker
  if (id.startsWith('music_pick_') && interaction.isStringSelectMenu()) {
    const token = id.replace('music_pick_', '');
    const cached = searchCache.get(token);
    if (!cached) {
      return interaction.reply({ content: '⏰ Search results expired. Run `/music search` again.', flags: 64 });
    }
    if (cached.userId !== interaction.user.id) {
      return interaction.reply({ content: '❌ Only the user who ran the search can pick a track.', flags: 64 });
    }
    const idx = parseInt(interaction.values[0], 10);
    const track = cached.tracks[idx];
    if (!track) return interaction.reply({ content: '❌ Invalid selection.', flags: 64 });

    searchCache.delete(token);
    await interaction.deferUpdate();
    const res = await _handlePlayCore(
      interaction.guild, interaction.member, interaction.channel, track.url, client, 'normal',
      { tracks: [{ ...track, requester: interaction.member.user.tag, source: 'youtube' }] }
    );
    if (res.error) return interaction.editReply({ content: res.error, embeds: [], components: [] });
    const msg = await interaction.editReply(res.payload);
    if (res.isController && msg?.id) vm.setControllerMessage(interaction.guild.id, interaction.channelId, msg.id);
    return true;
  }

  // Queue pagination
  if (id.startsWith('music_qpage_') && interaction.isButton()) {
    const page = parseInt(id.replace('music_qpage_', ''), 10) || 1;
    const q = vm.getQueue(interaction.guild.id);
    if (!q || !q.tracks.length) {
      return interaction.update({ content: '📋 Queue is now empty.', embeds: [], components: [] });
    }
    return interaction.update(_buildQueuePage(q, page));
  }

  // Filter select menu on live controller
  if (id === 'vc_filter_select' && interaction.isStringSelectMenu()) {
    const allowed = await vm.canControlMusic(interaction.member, interaction.guild.id);
    if (!allowed) {
      return interaction.reply({ content: '❌ Join the bot\'s voice channel (with DJ role if set) to change filters.', flags: 64 });
    }
    await interaction.deferUpdate();
    const preset = interaction.values[0];
    const res = await vm.setFilter(interaction.guild.id, preset);
    if (res.error) {
      await interaction.followUp({ content: `❌ ${res.error}`, flags: 64 }).catch(() => {});
    } else {
      await interaction.followUp({ content: `🎛️ Filter changed to **${res.filter.emoji} ${res.filter.label}**!`, flags: 64 }).catch(() => {});
    }
    return true;
  }

  return false;
}

module.exports = {
  musicCmd,
  playCmd,
  prefixCommands,
  handleMusicComponent,
  _buildQueuePage,
};
