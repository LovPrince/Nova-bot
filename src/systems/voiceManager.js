/**
 * Voice & Music Manager — Hydra/Hade-Grade Audio Engine
 *
 * Features:
 * - Multi-source resolution: YouTube search/video/playlist, Spotify track/playlist/album, SoundCloud, direct URLs
 * - Reliable streaming via yt-dlp-exec + ffmpeg-static (with auto-reconnect, seeking, & 8 audio filters)
 * - Full queue management: previous history, playnext, skipto, remove, move, shuffle, loop (off/track/queue), autoplay, 24/7
 * - Hydra-style live Now Playing dashboard + dedicated Music Request Channel
 * - Real Opus->PCM->MP3 voice recording export
 */
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  EndBehaviorType,
  getVoiceConnection,
  StreamType,
  NoSubscriberBehavior,
} = require('@discordjs/voice');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  PermissionFlagsBits,
} = require('discord.js');
const { spawn } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const yts   = require('yt-search');
const { ytdlp, ffmpegPath } = require('./mediaTools');
const prism = require('prism-media');

const { Guild } = require('../storage/schemas');
const { getCachedGuildConfig } = require('../core/cache');
const { formatSeconds } = require('../core/guildHelpers');
const theme = require('../ui/theme');


// ── Audio Filter Presets (FFmpeg -af graphs) ──────────────────
const AUDIO_FILTERS = {
  off:       { label: 'Off (Normal)',     emoji: '🎵', af: null },
  bassboost: { label: 'Bass Boost',       emoji: '🔊', af: 'bass=g=10:f=110:w=0.6' },
  nightcore: { label: 'Nightcore',        emoji: '⚡', af: 'asetrate=48000*1.25,aresample=48000,atempo=1.05' },
  '8d':      { label: '8D Spatial',       emoji: '🎧', af: 'apulsator=hz=0.125' },
  vaporwave: { label: 'Vaporwave',        emoji: '🌆', af: 'asetrate=48000*0.85,aresample=48000,atempo=0.95' },
  slowed:    { label: 'Slowed + Reverb',  emoji: '🌙', af: 'asetrate=48000*0.88,aresample=48000,aecho=0.8:0.88:60:0.4' },
  karaoke:   { label: 'Karaoke (No Vocals)', emoji: '🎤', af: 'stereotools=mlev=0.015625' },
  treble:    { label: 'Treble Boost',     emoji: '✨', af: 'treble=g=6' },
  lofi:      { label: 'Lo-Fi Chill',      emoji: '☕', af: 'lowpass=f=3200,asetrate=48000*0.95,aresample=48000' },
};

// ── Per-guild runtime state ───────────────────────────────────
const queues    = new Map(); // guildId → GuildQueue
const recording = new Map(); // guildId → RecordingSession

// ── Speed caches (search + extracted stream URLs) ─────────────
const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
const STREAM_URL_MAX_AGE_MS = 60 * 60 * 1000; // refresh stream URLs within 1 hour
const MAX_CACHE_ENTRIES = 200;
const searchCache = new Map();     // normalized query -> { tracks, at }
const streamCache = new Map();     // track.url -> { url, headers, seconds, duration, at }
const inFlightStreams = new Map(); // track.url -> Promise

function _cacheSet(map, key, val) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

// ══════════════════════════════════════════════════════════════
//  JOIN / LEAVE VC
// ══════════════════════════════════════════════════════════════
const joinErrors = new Map(); // guildId → human-readable reason the last join failed
const getJoinError = (guildId) => joinErrors.get(guildId) || 'Could not connect to the voice channel.';

function _notify(q, text) {
  try { q.client.channels.cache.get(q.textChannelId)?.send({ content: text }).catch(() => {}); } catch {}
}

async function joinVC(channel, client, textChannel = null) {
  const guildId = channel.guild.id;
  joinErrors.delete(guildId);

  const existing = getVoiceConnection(guildId);
  if (existing && queues.has(guildId)) {
    const q = queues.get(guildId);
    if (textChannel) q.textChannelId = textChannel.id;
    return existing;
  }

  // Pre-flight: tell the user exactly what is missing instead of a vague failure
  const perms = channel.permissionsFor(channel.guild.members.me);
  const missing = [];
  if (!perms?.has(PermissionFlagsBits.ViewChannel)) missing.push('View Channel');
  if (!perms?.has(PermissionFlagsBits.Connect))     missing.push('Connect');
  if (channel.type !== 13 && !perms?.has(PermissionFlagsBits.Speak)) missing.push('Speak');
  if (missing.length) {
    joinErrors.set(guildId, `I'm missing **${missing.join(', ')}** permission in <#${channel.id}>.`);
    return null;
  }
  if (channel.userLimit && channel.members.size >= channel.userLimit && !perms.has(PermissionFlagsBits.MoveMembers)) {
    joinErrors.set(guildId, `<#${channel.id}> is full (${channel.userLimit} users). Give me **Move Members** or raise the limit.`);
    return null;
  }

  const gCfg = await getCachedGuildConfig(guildId).catch(() => null);

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId,
    adapterCreator: channel.guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: false,
  });

  // Without an 'error' listener a networking error would crash the handler chain
  connection.on('error', (err) => console.error(`[Voice] Connection error in guild ${guildId}:`, err?.message || err));
  if (process.env.DEBUG_VOICE === 'true') {
    connection.on('stateChange', (o, n) => console.log(`[Voice] ${guildId}: ${o.status} → ${n.status}`));
  }

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      _cleanupGuild(guildId, client);
    }
  });

  const player = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
  });
  connection.subscribe(player);

  const queueState = {
    guildId,
    client,
    connection,
    player,
    channelId:       channel.id,
    textChannelId:   textChannel?.id || null,
    controllerMsg:   null, // { channelId, messageId } for last /play card
    tracks:          [],
    history:         [],
    loop:            'off', // 'off' | 'track' | 'queue'
    volume:          gCfg?.music?.defaultVolume ?? 80,
    filter:          'off',
    autoplay:        gCfg?.music?.autoplay ?? false,
    twentyFourSeven: gCfg?.music?.twentyFourSeven ?? false,
    paused:          false,
    startedAt:       null,
    pausedAt:        null,
    totalPausedMs:   0,
    seekOffsetSec:   0,
    ffmpegProc:      null,
    suppressIdle:    false,
    skipRequested:   false,
    idleTimer:       null,
    emptyTimer:      null,
  };

  queues.set(guildId, queueState);

  player.on(AudioPlayerStatus.Idle, async () => {
    const q = queues.get(guildId);
    if (!q) return;

    if (q.suppressIdle) {
      q.suppressIdle = false;
      return;
    }

    _killFfmpeg(q);
    const finished = q.tracks.shift();
    if (finished) {
      if (q.loop === 'track' && !q.skipRequested) {
        q.tracks.unshift(finished);
      } else {
        q.history.push(finished);
        if (q.history.length > 30) q.history.shift();
        if (q.loop === 'queue') {
          q.tracks.push(finished);
        }
      }
    }
    q.skipRequested = false;

    if (q.tracks.length > 0) {
      await _playNext(guildId);
    } else if (q.autoplay && finished) {
      const nextAuto = await _findAutoplayTrack(finished, q.history);
      if (nextAuto) {
        q.tracks.push(nextAuto);
        await _playNext(guildId);
        return;
      }
      _onQueueEmpty(q);
    } else {
      _onQueueEmpty(q);
    }
  });

  player.on('error', async (err) => {
    console.error(`[Voice] Player error in guild ${guildId}:`, err.message);
    const q = queues.get(guildId);
    if (!q) return;
    _notify(q, `⚠️ Playback error: ${String(err.message).slice(0, 150)} — skipping.`);
    _killFfmpeg(q);
    q.tracks.shift();
    if (q.tracks.length > 0) {
      await _playNext(guildId);
    } else {
      _onQueueEmpty(q);
    }
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    console.log(`[Voice] ✅ Connected to VC "${channel.name}" in guild ${guildId}`);
    return connection;
  } catch (error) {
    const stuckAt = connection.state?.status;
    console.error(`[Voice] ❌ Failed to join VC (stuck at "${stuckAt}"):`, error?.message || error);
    if (stuckAt === 'signalling') {
      joinErrors.set(guildId, 'Discord did not answer the voice request. Check the bot has **Connect** permission and the **Server Voice States** intent is on.');
    } else {
      joinErrors.set(guildId, 'The voice connection timed out. This usually means the host blocks **UDP** traffic, or the voice library is outdated (run `/doctor`).');
    }
    _cleanupGuild(guildId, client);
    return null;
  }
}

function leaveVC(guildId) {
  const q = queues.get(guildId);
  const client = q?.client;
  _cleanupGuild(guildId, client);
}

function _cleanupGuild(guildId, client = null) {
  const q = queues.get(guildId);
  if (q) {
    _clearTimers(q);
    _killFfmpeg(q);
    q.suppressIdle = true;
    try { q.player.stop(true); } catch {}
    queues.delete(guildId);
  }
  const conn = getVoiceConnection(guildId);
  if (conn) {
    try { conn.destroy(); } catch {}
  }
  if (recording.has(guildId)) {
    _cleanupRecordingTemp(recording.get(guildId));
    recording.delete(guildId);
  }
  if (client) syncController(guildId, client).catch(() => {});
}

function _onQueueEmpty(q) {
  q.startedAt = null;
  q.pausedAt = null;
  q.totalPausedMs = 0;
  q.seekOffsetSec = 0;
  q.paused = false;

  syncController(q.guildId, q.client).catch(() => {});

  if (!q.twentyFourSeven) {
    clearTimeout(q.idleTimer);
    q.idleTimer = setTimeout(() => {
      const curr = queues.get(q.guildId);
      if (curr && curr.tracks.length === 0 && !curr.twentyFourSeven) {
        leaveVC(q.guildId);
      }
    }, 3 * 60 * 1000);
  }
}

function _clearTimers(q) {
  if (q.idleTimer) { clearTimeout(q.idleTimer); q.idleTimer = null; }
  if (q.emptyTimer) { clearTimeout(q.emptyTimer); q.emptyTimer = null; }
}

function _killFfmpeg(q) {
  if (q?.ffmpegProc) {
    try { q.ffmpegProc.kill('SIGKILL'); } catch {}
    q.ffmpegProc = null;
  }
}

// ══════════════════════════════════════════════════════════════
//  TRACK RESOLUTION (YouTube / Playlist / Spotify / Direct)
// ══════════════════════════════════════════════════════════════
async function searchSuggestions(query, limit = 5) {
  if (!query || query.trim().length < 2) return [];
  try {
    const res = await yts(query.trim());
    return (res.videos || []).slice(0, limit).map(v => ({
      title:     v.title,
      url:       v.url,
      duration:  v.timestamp || formatSeconds(v.seconds),
      seconds:   v.seconds || 0,
      author:    v.author?.name || 'YouTube',
      thumbnail: v.thumbnail || null,
    }));
  } catch {
    return [];
  }
}

async function resolveTracks(query, requestedBy) {
  const clean = query.trim();
  const isUrl = /^https?:\/\//i.test(clean);

  // 1. Spotify Track / Playlist / Album
  if (isUrl && /open\.spotify\.com/i.test(clean)) {
    const spotifyTracks = await _resolveSpotify(clean, requestedBy);
    if (spotifyTracks.length > 0) return { tracks: spotifyTracks, playlistTitle: spotifyTracks.length > 1 ? 'Spotify Playlist' : null };
    return { error: 'Could not extract tracks from that Spotify link.' };
  }

  // 2. YouTube Playlist (contains list= and no single watch?v= override, or explicit /playlist)
  if (isUrl && /(youtube\.com|youtu\.be|music\.youtube\.com)/i.test(clean) && /[?&]list=/i.test(clean) && !/[?&]v=/i.test(clean)) {
    try {
      const info = await ytdlp(clean, {
        dumpSingleJson: true,
        flatPlaylist: true,
        noCheckCertificates: true,
        noWarnings: true,
      });
      const entries = (info.entries || []).slice(0, 100);
      if (!entries.length) return { error: 'Playlist appears to be empty.' };
      const tracks = entries.map(e => ({
        title:     e.title || 'Unknown Track',
        url:       e.url?.startsWith('http') ? e.url : `https://www.youtube.com/watch?v=${e.id}`,
        seconds:   e.duration || 0,
        duration:  e.duration ? formatSeconds(e.duration) : '??:??',
        thumbnail: e.thumbnails?.[0]?.url || (e.id ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : null),
        author:    e.uploader || e.channel || 'YouTube',
        requester: requestedBy,
        source:    'youtube',
      }));
      return { tracks, playlistTitle: info.title || 'YouTube Playlist' };
    } catch (e) {
      return { error: `Failed to load playlist: ${e.message}` };
    }
  }

  // 3. Direct Audio File / Radio Stream URL
  if (isUrl && /\.(mp3|ogg|wav|flac|aac|m4a|opus|m3u8)(\?.*)?$/i.test(clean)) {
    const fileName = decodeURIComponent(clean.split('/').pop()?.split('?')[0] || 'Audio Stream');
    return {
      tracks: [{
        title:     fileName.slice(0, 90),
        url:       clean,
        directUrl: clean,
        seconds:   0,
        duration:  'LIVE / Stream',
        thumbnail: null,
        author:    'Direct Audio',
        requester: requestedBy,
        source:    'direct',
      }],
    };
  }

  // 4. Direct YouTube or Supported URL (SoundCloud, Bandcamp, etc.)
  if (isUrl) {
    try {
      const normalized = clean.replace('music.youtube.com', 'www.youtube.com');
      const info = await ytdlp(normalized, {
        dumpSingleJson: true,
        skipDownload: true,
        quiet: true,
        noCheckCertificates: true,
        noCheckFormats: true,
        noWarnings: true,
        noPlaylist: true,
        format: 'bestaudio[acodec=opus]/bestaudio/best',
      });
      const pageUrl = info.webpage_url || normalized;
      const now = Date.now();
      if (info.url) {
        _cacheSet(streamCache, pageUrl, {
          url: info.url,
          headers: info.http_headers || null,
          seconds: Math.floor(info.duration || 0),
          duration: info.is_live ? 'LIVE' : formatSeconds(info.duration || 0),
          at: now,
        });
      }
      return {
        tracks: [{
          title:         info.title || 'Unknown Track',
          url:           pageUrl,
          directUrl:     info.url || null,
          directHeaders: info.http_headers || null,
          directAt:      info.url ? now : 0,
          seconds:       Math.floor(info.duration || 0),
          duration:      info.is_live ? 'LIVE' : formatSeconds(info.duration || 0),
          thumbnail:     info.thumbnail || null,
          author:        info.uploader || info.channel || 'Audio',
          requester:     requestedBy,
          source:        info.extractor_key || 'url',
        }],
      };
    } catch (e) {
      return { error: `Failed to load URL: ${e.message}` };
    }
  }

  // 5. Text Search via yt-search (cached)
  const cacheKey = clean.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && (Date.now() - cached.at) < SEARCH_CACHE_TTL_MS) {
    return { tracks: cached.tracks.map(t => ({ ...t, requester: requestedBy })) };
  }

  const res = await yts(clean);
  const v = res?.videos?.[0];
  if (!v) return { error: `No results found for \`${clean}\`` };
  const track = {
    title:     v.title || 'Unknown Title',
    url:       v.url,
    seconds:   v.seconds || 0,
    duration:  v.timestamp || formatSeconds(v.seconds),
    thumbnail: v.thumbnail || null,
    author:    v.author?.name || 'YouTube',
    requester: requestedBy,
    source:    'youtube',
  };
  _cacheSet(searchCache, cacheKey, { tracks: [track], at: Date.now() });
  return { tracks: [track] };
}

async function _resolveSpotify(url, requestedBy) {
  try {
    // Use Spotify's public oEmbed for single tracks / basic title
    const oembedRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
    if (oembedRes.ok) {
      const meta = await oembedRes.json();
      if (/\/track\//i.test(url) && meta?.title) {
        const searchRes = await yts(meta.title);
        const v = searchRes?.videos?.[0];
        if (v) {
          return [{
            title:     v.title || meta.title,
            url:       v.url,
            seconds:   v.seconds || 0,
            duration:  v.timestamp || formatSeconds(v.seconds),
            thumbnail: meta.thumbnail_url || v.thumbnail || null,
            author:    v.author?.name || 'Spotify → YouTube',
            requester: requestedBy,
            source:    'spotify',
          }];
        }
      }
    }

    // Fallback: parse track names from Spotify HTML embed page (playlists/albums)
    const embedUrl = url.replace('open.spotify.com/', 'open.spotify.com/embed/');
    const htmlRes = await fetch(embedUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!htmlRes.ok) return [];
    const html = await htmlRes.text();
    const titles = [];
    const regex = /"name":"([^"]{2,100})".*?"artists":\[\{"name":"([^"]{1,60})"/g;
    let m;
    while ((m = regex.exec(html)) !== null && titles.length < 25) {
      titles.push(`${m[2]} - ${m[1]}`);
    }
    const resolved = [];
    for (let i = 0; i < titles.length; i += 5) {
      const batch = titles.slice(i, i + 5);
      const results = await Promise.all(batch.map(q => yts(q).catch(() => null)));
      for (const r of results) {
        const v = r?.videos?.[0];
        if (v) {
          resolved.push({
            title:     v.title,
            url:       v.url,
            seconds:   v.seconds || 0,
            duration:  v.timestamp || formatSeconds(v.seconds),
            thumbnail: v.thumbnail || null,
            author:    v.author?.name || 'Spotify → YouTube',
            requester: requestedBy,
            source:    'spotify',
          });
        }
      }
    }
    return resolved;
  } catch {
    return [];
  }
}

async function _findAutoplayTrack(lastTrack, history) {
  try {
    const cleanTitle = lastTrack.title.replace(/\(official.*?\)|\[official.*?\]|lyrics|hd|4k/gi, '').trim();
    const res = await yts(`${cleanTitle} mix`);
    const seen = new Set(history.map(t => t.url));
    seen.add(lastTrack.url);
    const candidate = (res?.videos || []).find(v => !seen.has(v.url) && v.seconds > 30 && v.seconds < 900);
    if (!candidate) return null;
    return {
      title:     candidate.title,
      url:       candidate.url,
      seconds:   candidate.seconds || 0,
      duration:  candidate.timestamp || formatSeconds(candidate.seconds),
      thumbnail: candidate.thumbnail || null,
      author:    candidate.author?.name || 'Autoplay',
      requester: 'Autoplay ✨',
      source:    'autoplay',
    };
  } catch {
    return null;
  }
}

// ══════════════════════════════════════════════════════════════
//  PLAYBACK ENGINE (Queue + Stream + FFmpeg Filters + Seek)
// ══════════════════════════════════════════════════════════════
async function playTrack(guildId, query, requestedBy, options = {}) {
  const q = queues.get(guildId);
  if (!q) return { error: 'Bot is not in a voice channel.' };

  try {
    const resolved = options.preResolved || await resolveTracks(query, requestedBy);
    if (resolved.error) return { error: resolved.error };
    const newTracks = resolved.tracks;
    if (!newTracks.length) return { error: 'No playable tracks found.' };

    _clearTimers(q);

    const wasIdle = q.player.state.status === AudioPlayerStatus.Idle && q.tracks.length === 0;

    if (options.playNext && q.tracks.length > 0) {
      q.tracks.splice(1, 0, ...newTracks);
    } else if (options.playSkip && q.tracks.length > 0) {
      q.tracks.splice(1, 0, ...newTracks);
      q.skipRequested = true;
      q.player.stop();
      return {
        playing:       true,
        track:         newTracks[0],
        addedCount:    newTracks.length,
        playlistTitle: resolved.playlistTitle || null,
        position:      1,
      };
    } else {
      q.tracks.push(...newTracks);
    }

    if (wasIdle) {
      await _playNext(guildId);
      return {
        playing:       true,
        track:         newTracks[0],
        addedCount:    newTracks.length,
        playlistTitle: resolved.playlistTitle || null,
        position:      0,
      };
    }

    syncController(guildId, q.client).catch(() => {});
    return {
      playing:       false,
      track:         newTracks[0],
      addedCount:    newTracks.length,
      playlistTitle: resolved.playlistTitle || null,
      position:      options.playNext ? 1 : q.tracks.length - newTracks.length,
    };
  } catch (e) {
    console.error('[Voice] playTrack error:', e.message);
    return { error: `Failed to load track: ${e.message}` };
  }
}

/** Builds the value for ffmpeg's -headers option from yt-dlp's http_headers. */
function _headerArg(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const lines = Object.entries(headers)
    .filter(([k, v]) => k && v != null)
    .map(([k, v]) => `${k}: ${String(v).replace(/[\r\n]+/g, ' ')}`);
  return lines.length ? lines.join('\r\n') + '\r\n' : null;
}

async function _getStreamUrl(track) {
  if (track.source === 'direct' && track.directUrl) return { url: track.directUrl, headers: null };

  // Reuse the cached link on the track or in streamCache while still fresh
  const fresh = track.directUrl && track.directAt && (Date.now() - track.directAt) < STREAM_URL_MAX_AGE_MS;
  if (fresh) return { url: track.directUrl, headers: track.directHeaders || null };

  const cached = track.url ? streamCache.get(track.url) : null;
  if (cached && (Date.now() - cached.at) < STREAM_URL_MAX_AGE_MS) {
    track.directUrl     = cached.url;
    track.directHeaders = cached.headers;
    track.directAt      = cached.at;
    if (!track.seconds && cached.seconds) {
      track.seconds = cached.seconds;
      track.duration = cached.duration;
    }
    return { url: cached.url, headers: cached.headers };
  }

  // Deduplicate concurrent extractions for the same URL (e.g. prefetch + immediate play)
  if (track.url && inFlightStreams.has(track.url)) {
    return inFlightStreams.get(track.url);
  }

  const job = (async () => {
    const info = await ytdlp(track.url, {
      dumpSingleJson: true,
      skipDownload: true,
      quiet: true,
      noCheckCertificates: true,
      noCheckFormats: true,
      noWarnings: true,
      noPlaylist: true,
      format: 'bestaudio[acodec=opus]/bestaudio/best',
    });
    if (!info?.url) throw new Error('No audio stream URL extracted');
    const now = Date.now();
    track.directUrl     = info.url;
    track.directHeaders = info.http_headers || null;
    track.directAt      = now;
    if (!track.seconds && info.duration) {
      track.seconds = Math.floor(info.duration);
      track.duration = formatSeconds(track.seconds);
    }
    if (track.url) {
      _cacheSet(streamCache, track.url, {
        url: track.directUrl,
        headers: track.directHeaders,
        seconds: track.seconds,
        duration: track.duration,
        at: now,
      });
    }
    return { url: track.directUrl, headers: track.directHeaders };
  })();

  if (track.url) inFlightStreams.set(track.url, job);
  try {
    return await job;
  } finally {
    if (track.url) inFlightStreams.delete(track.url);
  }
}

async function prefetchTrack(track) {
  if (!track || track.source === 'direct') return null;
  try { return await _getStreamUrl(track); }
  catch { return null; }
}

function _prefetchNext(guildId) {
  const q = queues.get(guildId);
  const next = q?.tracks?.[1];
  if (!next || next.directUrl) return;
  prefetchTrack(next).catch(() => {});
}

async function _playNext(guildId, seekSeconds = 0) {
  const q = queues.get(guildId);
  if (!q || !q.tracks.length) return;

  const track = q.tracks[0];
  console.log(`[Voice] ▶️ Streaming: ${track.title} (seek=${seekSeconds}s, filter=${q.filter})`);

  try {
    const { url: streamUrl, headers } = await _getStreamUrl(track);
    _killFfmpeg(q);

    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-analyzeduration', '500000',
      '-probesize', '131072',
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '5',
    ];
    if (seekSeconds > 0) {
      args.push('-ss', String(seekSeconds));
    }
    const headerArg = _headerArg(headers);
    if (headerArg) args.push('-headers', headerArg);
    args.push('-i', streamUrl, '-vn');

    const af = AUDIO_FILTERS[q.filter]?.af;
    if (af) {
      args.push('-af', af);
    }

    args.push(
      '-f', 's16le',
      '-ar', '48000',
      '-ac', '2',
      'pipe:1'
    );

    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    q.ffmpegProc = proc;

    // Keep the tail of ffmpeg's error output so failures can be reported instead of vanishing
    let errBuf = '';
    proc.stderr.on('data', (d) => { errBuf = (errBuf + d.toString()).slice(-1500); });

    proc.on('error', err => {
      console.error('[Voice FFmpeg spawn error]', err.message);
      _notify(q, '❌ ffmpeg could not start on this host. Install it or set `FFMPEG_PATH`. Run `/doctor` for details.');
    });

    proc.on('close', (code) => {
      if (q.ffmpegProc !== proc) return;      // stopped on purpose (skip / seek / stop)
      if (code === 0 || code === null) return; // finished normally
      const lastLine = errBuf.split('\n').map(s => s.trim()).filter(Boolean).pop() || `exit code ${code}`;
      console.error(`[Voice FFmpeg] exited with code ${code}: ${errBuf.trim().slice(-400)}`);
      if (track.source !== 'direct') {         // force a fresh link next time this track plays
        track.directUrl = null;
        track.directAt = 0;
        track.directHeaders = null;
      }
      _notify(q, `⚠️ Stream stopped: ${lastLine.slice(0, 200)}`);
    });

    const resource = createAudioResource(proc.stdout, {
      inputType: StreamType.Raw,
      inlineVolume: true,
    });
    resource.volume?.setVolume((q.volume ?? 80) / 100);

    q.paused        = false;
    q.startedAt     = Date.now();
    q.pausedAt      = null;
    q.totalPausedMs = 0;
    q.seekOffsetSec = seekSeconds;
    q.currentResource = resource;

    q.player.play(resource);
    syncController(guildId, q.client).catch(() => {});
    _prefetchNext(guildId);
  } catch (err) {
    console.error(`[Voice] Stream failed for "${track.title}":`, err.message);
    _notify(q, `❌ Couldn't play **${track.title}** — ${err.message}`);
    q.tracks.shift();
    if (q.tracks.length > 0) {
      await _playNext(guildId);
    } else {
      _onQueueEmpty(q);
    }
  }
}

// ══════════════════════════════════════════════════════════════
//  QUEUE & PLAYER CONTROLS
// ══════════════════════════════════════════════════════════════
function pauseTrack(guildId) {
  const q = queues.get(guildId);
  if (!q || !q.tracks.length || q.paused) return false;
  q.player.pause();
  q.paused = true;
  q.pausedAt = Date.now();
  syncController(guildId, q.client).catch(() => {});
  return true;
}

function resumeTrack(guildId) {
  const q = queues.get(guildId);
  if (!q || !q.tracks.length || !q.paused) return false;
  q.player.unpause();
  q.paused = false;
  if (q.pausedAt) {
    q.totalPausedMs += Date.now() - q.pausedAt;
    q.pausedAt = null;
  }
  syncController(guildId, q.client).catch(() => {});
  return true;
}

function skipTrack(guildId) {
  const q = queues.get(guildId);
  if (!q || !q.tracks.length) return false;
  q.skipRequested = true;
  _killFfmpeg(q);
  q.player.stop();
  return true;
}

function skipTo(guildId, position) {
  const q = queues.get(guildId);
  if (!q || position < 1 || position >= q.tracks.length) return null;
  const skipped = q.tracks.splice(1, position - 1);
  q.history.push(...skipped);
  if (q.history.length > 30) q.history.splice(0, q.history.length - 30);
  q.skipRequested = true;
  _killFfmpeg(q);
  q.player.stop();
  return q.tracks[1] || q.tracks[0];
}

async function previousTrack(guildId) {
  const q = queues.get(guildId);
  if (!q || !q.history.length) return null;
  const prev = q.history.pop();
  q.tracks.unshift(prev);
  q.suppressIdle = true;
  _killFfmpeg(q);
  q.player.stop();
  await _playNext(guildId, 0);
  return prev;
}

function stopMusic(guildId) {
  const q = queues.get(guildId);
  if (!q) return false;
  q.tracks = [];
  q.loop   = 'off';
  q.skipRequested = true;
  _killFfmpeg(q);
  q.player.stop();
  _onQueueEmpty(q);
  return true;
}

function toggleLoop(guildId, mode = null) {
  const q = queues.get(guildId);
  if (!q) return null;
  if (mode && ['off', 'track', 'queue'].includes(mode)) {
    q.loop = mode;
  } else {
    const order = ['off', 'track', 'queue'];
    q.loop = order[(order.indexOf(q.loop) + 1) % order.length];
  }
  syncController(guildId, q.client).catch(() => {});
  return q.loop;
}

function setVolume(guildId, vol) {
  const q = queues.get(guildId);
  if (!q) return null;
  const clamped = Math.max(0, Math.min(150, Math.round(vol)));
  q.volume = clamped;
  q.currentResource?.volume?.setVolume(clamped / 100);
  syncController(guildId, q.client).catch(() => {});
  return clamped;
}

function shuffleQueue(guildId) {
  const q = queues.get(guildId);
  if (!q || q.tracks.length <= 2) return false;
  const current = q.tracks[0];
  const rest = q.tracks.slice(1);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  q.tracks = [current, ...rest];
  syncController(guildId, q.client).catch(() => {});
  return true;
}

function removeTrack(guildId, index) {
  const q = queues.get(guildId);
  if (!q || index < 1 || index >= q.tracks.length) return null;
  const [removed] = q.tracks.splice(index, 1);
  syncController(guildId, q.client).catch(() => {});
  return removed;
}

function moveTrack(guildId, fromIdx, toIdx) {
  const q = queues.get(guildId);
  if (!q || fromIdx < 1 || toIdx < 1 || fromIdx >= q.tracks.length || toIdx >= q.tracks.length) return null;
  const [item] = q.tracks.splice(fromIdx, 1);
  q.tracks.splice(toIdx, 0, item);
  syncController(guildId, q.client).catch(() => {});
  return item;
}

function clearQueue(guildId) {
  const q = queues.get(guildId);
  if (!q || q.tracks.length <= 1) return 0;
  const count = q.tracks.length - 1;
  q.tracks = [q.tracks[0]];
  syncController(guildId, q.client).catch(() => {});
  return count;
}

function getElapsedSeconds(q) {
  if (!q || !q.startedAt) return 0;
  const pausedOffset = q.paused && q.pausedAt ? (Date.now() - q.pausedAt) : 0;
  const ms = Date.now() - q.startedAt - q.totalPausedMs - pausedOffset;
  return Math.max(0, Math.floor(ms / 1000) + (q.seekOffsetSec || 0));
}

async function seekTrack(guildId, targetSeconds) {
  const q = queues.get(guildId);
  if (!q || !q.tracks.length) return { error: 'Nothing is playing.' };
  const track = q.tracks[0];
  if (track.seconds && targetSeconds >= track.seconds) {
    return { error: `Track duration is only \`${track.duration}\`.` };
  }
  const clamped = Math.max(0, Math.floor(targetSeconds));
  q.suppressIdle = true;
  _killFfmpeg(q);
  q.player.stop();
  await _playNext(guildId, clamped);
  return { success: true, position: formatSeconds(clamped) };
}

async function setFilter(guildId, filterKey) {
  const q = queues.get(guildId);
  if (!q) return { error: 'Bot is not in a voice channel.' };
  if (!AUDIO_FILTERS[filterKey]) return { error: 'Unknown audio filter.' };
  q.filter = filterKey;
  if (q.tracks.length > 0) {
    const elapsed = getElapsedSeconds(q);
    q.suppressIdle = true;
    _killFfmpeg(q);
    q.player.stop();
    await _playNext(guildId, elapsed);
  } else {
    syncController(guildId, q.client).catch(() => {});
  }
  return { success: true, filter: AUDIO_FILTERS[filterKey] };
}

function toggleAutoplay(guildId) {
  const q = queues.get(guildId);
  if (!q) return null;
  q.autoplay = !q.autoplay;
  syncController(guildId, q.client).catch(() => {});
  return q.autoplay;
}

function toggle247(guildId) {
  const q = queues.get(guildId);
  if (!q) return null;
  q.twentyFourSeven = !q.twentyFourSeven;
  if (q.twentyFourSeven) _clearTimers(q);
  return q.twentyFourSeven;
}

function getQueue(guildId) {
  return queues.get(guildId) || null;
}

function isInVC(guildId) {
  return !!getVoiceConnection(guildId);
}

// ══════════════════════════════════════════════════════════════
//  ROYAL PURPLE POOKIE LIVE CONTROLLER & MUSIC REQUEST CHANNEL
// ══════════════════════════════════════════════════════════════
function _buildProgressBar(elapsed, total, len = 12) {
  if (!total || total <= 0) return '━━━✦━━━💜━━━✦━━━ 🔴 LIVE';
  const ratio = Math.max(0, Math.min(1, elapsed / total));
  const pos = Math.min(len - 1, Math.round(ratio * (len - 1)));
  const bar = '━'.repeat(pos) + '💜' + '━'.repeat(Math.max(0, len - 1 - pos));
  return `\`${formatSeconds(elapsed)}\` ${bar} \`${formatSeconds(total)}\``;
}

function buildControllerPayload(guildId) {
  const q = queues.get(guildId);

  if (!q || !q.tracks.length) {
    const idleEmbed = new EmbedBuilder()
      .setColor(theme.COLORS.brand)
      .setTitle('🎀 Waiting for a Vibe…')
      .setDescription(
        `${theme.LINE}\n` +
        'Drop a **song name** or paste a **YouTube / Spotify / SoundCloud link** here, or use `/play` ⋆｡°✩\n\n' +
        '✨ *YouTube • Spotify • SoundCloud • Live Radio*'
      )
      .setFooter({ text: `${theme.ICONS.crown} ${theme.BRAND} • Royal Audio` });

    const disabledRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('vc_prev').setEmoji('⏮️').setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('vc_pause').setEmoji('⏯️').setStyle(ButtonStyle.Primary).setDisabled(true),
      new ButtonBuilder().setCustomId('vc_skip').setEmoji('⏭️').setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('vc_stop').setEmoji('⏹️').setStyle(ButtonStyle.Danger).setDisabled(true),
      new ButtonBuilder().setCustomId('vc_loop').setEmoji('🔁').setStyle(ButtonStyle.Secondary).setDisabled(true),
    );
    return { embeds: [idleEmbed], components: [disabledRow] };
  }

  const current  = q.tracks[0];
  const elapsed  = getElapsedSeconds(q);
  const loopText = q.loop === 'track' ? '🔂 Track' : q.loop === 'queue' ? '🔁 Queue' : 'Off';
  const filterInfo = AUDIO_FILTERS[q.filter] || AUDIO_FILTERS.off;
  const upcoming = q.tracks.slice(1, 6).map((t, i) => `\`${i + 1}.\` **${t.title.slice(0, 46)}** \`[${t.duration}]\``).join('\n');

  const embed = new EmbedBuilder()
    .setColor(q.paused ? theme.COLORS.warning : theme.COLORS.primary)
    .setAuthor({ name: q.paused ? '⏸️ Paused • Royal Audio' : '🎧 Now Playing • Royal Audio' })
    .setTitle(current.title.slice(0, 256))
    .setURL(current.url || null)
    .setThumbnail(current.thumbnail || null)
    .setDescription(
      `${_buildProgressBar(elapsed, current.seconds)}\n` +
      `${theme.SUBLINE}\n` +
      `🎀 **Requested by:** ${current.requester} • 🪷 **Artist:** ${current.author || 'Unknown'}`
    )
    .addFields(
      { name: '🔊 Volume', value: `\`${q.volume}%\``,                          inline: true },
      { name: '🔁 Loop',   value: loopText,                                    inline: true },
      { name: '🎛️ Filter', value: `${filterInfo.emoji} ${filterInfo.label}`,   inline: true },
      { name: '✨ Auto',   value: q.autoplay ? '💜 On' : 'Off',                inline: true },
      { name: '♾️ 24/7',   value: q.twentyFourSeven ? '💜 On' : 'Off',         inline: true },
      { name: '📜 Queue',  value: `${Math.max(0, q.tracks.length - 1)} waiting`, inline: true },
    )
    .setFooter({ text: `${theme.ICONS.crown} ${theme.BRAND} Royal Audio • Tap a button below ⋆｡°✩` });

  if (upcoming) {
    embed.addFields({ name: '🎀 Up Next', value: upcoming });
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('vc_prev').setEmoji('⏮️').setStyle(ButtonStyle.Secondary).setDisabled(q.history.length === 0),
    new ButtonBuilder().setCustomId('vc_pause').setEmoji(q.paused ? '▶️' : '⏸️').setStyle(q.paused ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('vc_skip').setEmoji('⏭️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('vc_stop').setEmoji('⏹️').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('vc_loop').setEmoji(q.loop === 'track' ? '🔂' : '🔁').setStyle(q.loop !== 'off' ? ButtonStyle.Success : ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('vc_shuffle').setEmoji('🔀').setStyle(ButtonStyle.Secondary).setDisabled(q.tracks.length <= 2),
    new ButtonBuilder().setCustomId('vc_voldown').setEmoji('🔉').setLabel('-10').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('vc_volup').setEmoji('🔊').setLabel('+10').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('vc_autoplay').setEmoji('✨').setLabel(q.autoplay ? 'Auto: ON' : 'Auto: OFF').setStyle(q.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('vc_queue').setEmoji('📜').setLabel('Queue').setStyle(ButtonStyle.Secondary),
  );

  const filterSelect = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('vc_filter_select')
      .setPlaceholder(`🪄 Audio Vibe: ${filterInfo.label}`)
      .addOptions(
        Object.entries(AUDIO_FILTERS).map(([key, f]) => ({
          label: f.label,
          value: key,
          emoji: f.emoji,
          default: q.filter === key,
        }))
      )
  );

  return { embeds: [embed], components: [row1, row2, filterSelect] };
}

function setControllerMessage(guildId, channelId, messageId) {
  const q = queues.get(guildId);
  if (q) q.controllerMsg = { channelId, messageId };
}

async function syncController(guildId, client) {
  if (!client) return;
  const payload = buildControllerPayload(guildId);

  // 1. Update dedicated music channel pinned controller if configured
  const gCfg = await Guild.findOne({ guildId }).lean().catch(() => null);
  if (gCfg?.music?.channelId && gCfg?.music?.controllerMsgId) {
    const ch = client.channels.cache.get(gCfg.music.channelId);
    if (ch) {
      const msg = await ch.messages.fetch(gCfg.music.controllerMsgId).catch(() => null);
      if (msg) {
        await msg.edit(payload).catch(() => {});
      }
    }
  }

  // 2. Update last /play or /music controller message if active
  const q = queues.get(guildId);
  if (q?.controllerMsg && q.controllerMsg.messageId !== gCfg?.music?.controllerMsgId) {
    const ch = client.channels.cache.get(q.controllerMsg.channelId);
    const msg = ch ? await ch.messages.fetch(q.controllerMsg.messageId).catch(() => null) : null;
    if (msg && q.tracks.length > 0) {
      await msg.edit(payload).catch(() => {});
    }
  }
}

async function handleMusicChannelMessage(message, client) {
  const content = message.content?.trim();
  // Clean up user request message like Hydra
  setTimeout(() => message.delete().catch(() => {}), 1500);
  if (!content) return;

  const vcChannel = message.member?.voice?.channel;
  if (!vcChannel) {
    const warn = await message.channel.send(`❌ ${message.author}, join a voice channel first!`).catch(() => null);
    if (warn) setTimeout(() => warn.delete().catch(() => {}), 5000);
    return;
  }

  const gId = message.guild.id;
  if (!isInVC(gId)) {
    const botPerms = vcChannel.permissionsFor(message.guild.members.me);
    if (!botPerms?.has(PermissionFlagsBits.Connect) || !botPerms?.has(PermissionFlagsBits.Speak)) {
      const warn = await message.channel.send('❌ I need **Connect** & **Speak** permissions in that VC!').catch(() => null);
      if (warn) setTimeout(() => warn.delete().catch(() => {}), 5000);
      return;
    }
    const conn = await joinVC(vcChannel, client, message.channel);
    if (!conn) {
      const warn = await message.reply(`❌ ${getJoinError(message.guild.id)}`).catch(() => null);
      if (warn) setTimeout(() => warn.delete().catch(() => {}), 10000);
      return;
    }
  } else {
    const q = getQueue(gId);
    if (q && q.channelId !== vcChannel.id) {
      const warn = await message.channel.send(`❌ You must be in <#${q.channelId}> to queue songs!`).catch(() => null);
      if (warn) setTimeout(() => warn.delete().catch(() => {}), 5000);
      return;
    }
  }

  const res = await playTrack(gId, content, message.author.tag);
  if (res.error) {
    const errMsg = await message.channel.send(`❌ ${res.error}`).catch(() => null);
    if (errMsg) setTimeout(() => errMsg.delete().catch(() => {}), 5000);
    return;
  }

  await syncController(gId, client);
}

// ── Handle VoiceState changes for Bot & Empty VC auto-leave ────
function handleMusicVoiceState(oldState, newState, client) {
  const guildId = (newState.guild || oldState.guild)?.id;
  if (!guildId) return;
  const q = queues.get(guildId);
  if (!q) return;

  // Bot itself was disconnected or moved
  if (newState.id === client.user?.id) {
    if (!newState.channelId) {
      _cleanupGuild(guildId, client);
    } else if (newState.channelId !== q.channelId) {
      q.channelId = newState.channelId;
    }
    return;
  }

  // Check if VC is now empty of humans
  const ch = (newState.guild || oldState.guild).channels.cache.get(q.channelId);
  if (!ch) return;
  const humans = ch.members.filter(m => !m.user.bot).size;

  if (humans === 0 && !q.twentyFourSeven) {
    if (!q.emptyTimer) {
      q.emptyTimer = setTimeout(() => {
        const curr = queues.get(guildId);
        if (!curr || curr.twentyFourSeven) return;
        const currCh = curr.client?.guilds.cache.get(guildId)?.channels.cache.get(curr.channelId);
        const currHumans = currCh ? currCh.members.filter(m => !m.user.bot).size : 0;
        if (currHumans === 0) {
          leaveVC(guildId);
        }
      }, 2 * 60 * 1000);
    }
  } else if (humans > 0 && q.emptyTimer) {
    clearTimeout(q.emptyTimer);
    q.emptyTimer = null;
  }
}

// ── DJ / Control permission check ─────────────────────────────
async function canControlMusic(member, guildId) {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ManageGuild)) {
    return true;
  }
  const q = queues.get(guildId);
  const vc = member.voice?.channel;
  if (!vc || (q && q.channelId !== vc.id)) return false;

  // Alone in VC with the bot -> always allowed
  const humanCount = vc.members.filter(m => !m.user.bot).size;
  if (humanCount <= 1) return true;

  const gCfg = await Guild.findOne({ guildId }).lean().catch(() => null);
  const djRoleId = gCfg?.music?.djRoleId;
  if (!djRoleId) return true; // no DJ role configured -> open to VC members
  return member.roles.cache.has(djRoleId);
}

// ══════════════════════════════════════════════════════════════
//  RECORDING (Real Opus → PCM → Mixed MP3)
// ══════════════════════════════════════════════════════════════
function startRecording(guildId, channel) {
  const q = queues.get(guildId);
  if (!q) return { error: 'Bot is not in a voice channel.' };
  if (recording.has(guildId)) return { error: 'Already recording!' };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `angel-rec-${guildId}-`));
  const receiver = q.connection.receiver;
  const recData  = {
    tmpDir,
    files: new Map(), // userId -> { filePath, writeStream }
    activeSubs: new Set(),
    startTime: Date.now(),
    channel,
    receiver,
    onSpeakingStart: null,
  };
  recording.set(guildId, recData);

  const onSpeakingStart = (userId) => {
    if (recData.activeSubs.has(userId)) return;
    recData.activeSubs.add(userId);

    let entry = recData.files.get(userId);
    if (!entry) {
      const filePath = path.join(tmpDir, `${userId}.pcm`);
      entry = { filePath, writeStream: fs.createWriteStream(filePath, { flags: 'a' }) };
      recData.files.set(userId, entry);
    }

    const opusStream = receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 1500 },
    });
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });

    opusStream.pipe(decoder).pipe(entry.writeStream, { end: false });

    const finish = () => recData.activeSubs.delete(userId);
    opusStream.on('end', finish);
    opusStream.on('error', finish);
    decoder.on('error', finish);
  };

  recData.onSpeakingStart = onSpeakingStart;
  receiver.speaking.on('start', onSpeakingStart);

  return { success: true };
}

async function stopRecording(guildId) {
  const recData = recording.get(guildId);
  if (!recData) return { error: 'Not recording.' };
  if (recData.receiver && recData.onSpeakingStart) {
    recData.receiver.speaking.off('start', recData.onSpeakingStart);
  }
  recording.delete(guildId);

  const duration = Math.round((Date.now() - recData.startTime) / 1000);
  const speakerFiles = [];
  for (const [, entry] of recData.files) {
    try { entry.writeStream.end(); } catch {}
    if (fs.existsSync(entry.filePath) && fs.statSync(entry.filePath).size > 0) {
      speakerFiles.push(entry.filePath);
    }
  }

  let audioBuffer = null;
  if (speakerFiles.length > 0) {
    const outPath = path.join(recData.tmpDir, 'recording.mp3');
    try {
      await _mixPcmToMp3(speakerFiles, outPath);
      if (fs.existsSync(outPath)) {
        const stat = fs.statSync(outPath);
        if (stat.size > 0 && stat.size < 24 * 1024 * 1024) {
          audioBuffer = fs.readFileSync(outPath);
        }
      }
    } catch (e) {
      console.error('[Voice Recording Mix Error]', e.message);
    }
  }

  _cleanupRecordingTemp(recData);
  return {
    success:      true,
    speakerCount: recData.files.size,
    duration,
    audioBuffer,
  };
}

function _mixPcmToMp3(pcmFiles, outPath) {
  return new Promise((resolve, reject) => {
    const args = [];
    for (const f of pcmFiles) {
      args.push('-f', 's16le', '-ar', '48000', '-ac', '2', '-i', f);
    }
    if (pcmFiles.length > 1) {
      args.push('-filter_complex', `amix=inputs=${pcmFiles.length}:duration=longest:normalize=0`);
    }
    args.push('-codec:a', 'libmp3lame', '-b:a', '128k', '-y', outPath);

    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    proc.on('close', code => (code === 0 ? resolve() : reject(new Error(`FFmpeg exited ${code}`))));
    proc.on('error', reject);
  });
}

function _cleanupRecordingTemp(recData) {
  if (!recData?.tmpDir) return;
  try { fs.rmSync(recData.tmpDir, { recursive: true, force: true }); } catch {}
}

module.exports = {
  AUDIO_FILTERS,
  joinVC, leaveVC, getJoinError,
  searchSuggestions, resolveTracks, prefetchTrack,
  playTrack, pauseTrack, resumeTrack, skipTrack, skipTo, previousTrack, stopMusic,
  toggleLoop, setVolume, shuffleQueue, removeTrack, moveTrack, clearQueue,
  seekTrack, setFilter, toggleAutoplay, toggle247,
  getQueue, getElapsedSeconds, isInVC,
  buildControllerPayload, setControllerMessage, syncController,
  handleMusicChannelMessage, handleMusicVoiceState, canControlMusic,
  startRecording, stopRecording,
};
