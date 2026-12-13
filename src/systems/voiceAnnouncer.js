/**
 * voiceAnnouncer — Speaks short TTS announcements in a Discord voice channel.
 * - Uses Google Translate TTS MP3 (cross-platform) with Windows SAPI WAV fallback
 * - Pipes through bundled ffmpeg-static into @discordjs/voice
 * - Safely pauses/resumes voiceManager music playback if music is currently playing
 */
const {
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  getVoiceConnection,
} = require('@discordjs/voice');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('./voiceManager');
const { ffmpegPath } = require('./mediaTools');

const guildLocks = new Map(); // guildId -> Promise chain

function splitChunks(text, max = 180) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 520);
  if (!clean) return [];
  const words = clean.split(' ');
  const out = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max) {
      if (cur) out.push(cur);
      cur = w.slice(0, max);
    } else {
      cur = (cur ? cur + ' ' : '') + w;
    }
  }
  if (cur) out.push(cur);
  return out.slice(0, 3);
}

async function fetchGoogleTts(chunk) {
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunk)}&tl=en&client=tw-ob`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function windowsTtsWav(text, outPath) {
  return new Promise((resolve, reject) => {
    const safeText = String(text || '').replace(/'/g, "''");
    const safeOut = outPath.replace(/'/g, "''");
    const script = [
      'Add-Type -AssemblyName System.Speech;',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      `$s.SetOutputToWaveFile('${safeOut}');`,
      `$s.Speak('${safeText}');`,
      '$s.Dispose();',
    ].join(' ');
    const ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore' });
    ps.on('close', code => (code === 0 && fs.existsSync(outPath) ? resolve() : reject(new Error(`PowerShell TTS exited ${code}`))));
    ps.on('error', reject);
  });
}

async function synthesizeToTempFile(text, tmpDir) {
  const chunks = splitChunks(text);
  if (!chunks.length) throw new Error('Empty announcement text');

  try {
    const buffers = [];
    for (const c of chunks) buffers.push(await fetchGoogleTts(c));
    const mp3Path = path.join(tmpDir, 'tts.mp3');
    fs.writeFileSync(mp3Path, Buffer.concat(buffers));
    return mp3Path;
  } catch (e) {
    if (process.platform === 'win32') {
      const wavPath = path.join(tmpDir, 'tts.wav');
      await windowsTtsWav(chunks.join(' '), wavPath);
      return wavPath;
    }
    throw e;
  }
}

function playFileOnConnection(connection, filePath) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-i', filePath,
      '-f', 's16le', '-ar', '48000', '-ac', '2',
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
    const resource = createAudioResource(ff.stdout, { inputType: StreamType.Raw });

    let done = false;
    const finish = (err = null) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      try { ff.kill('SIGKILL'); } catch {}
      try { player.stop(true); } catch {}
      err ? reject(err) : resolve();
    };

    const guard = setTimeout(() => finish(), 30_000);
    guard.unref?.();

    player.once(AudioPlayerStatus.Idle, () => finish());
    player.on('error', (err) => finish(err));
    ff.on('error', (err) => finish(err));

    connection.subscribe(player);
    player.play(resource);
  });
}

async function speakNow(guild, text) {
  const connection = getVoiceConnection(guild.id);
  if (!connection) return { error: 'Not connected to a voice channel.' };

  const q = vm.getQueue(guild.id);
  const wasPlaying = q?.player && q.player.state?.status === AudioPlayerStatus.Playing;
  if (wasPlaying) {
    try { q.player.pause(true); } catch {}
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-tts-'));
  try {
    const audioFile = await synthesizeToTempFile(text, tmpDir);
    await playFileOnConnection(connection, audioFile);
    return { ok: true };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    if (q?.player) {
      try { connection.subscribe(q.player); } catch {}
      if (wasPlaying) {
        try { q.player.unpause(); } catch {}
      }
    }
  }
}

function runSerialized(guildId, fn) {
  const prev = guildLocks.get(guildId) || Promise.resolve();
  const next = prev.then(fn, fn).finally(() => {
    if (guildLocks.get(guildId) === next) guildLocks.delete(guildId);
  });
  guildLocks.set(guildId, next);
  return next;
}

/** Speak in a specific voice channel (joins it if the bot is not in VC yet). */
async function speakInVC(guild, voiceChannel, text, client) {
  if (!guild || !voiceChannel) return { error: 'No voice channel provided.' };
  const existing = getVoiceConnection(guild.id);
  if (!existing) {
    const conn = await vm.joinVC(voiceChannel, client);
    if (!conn) return { error: vm.getJoinError(guild.id) };
  }
  return runSerialized(guild.id, () => speakNow(guild, text));
}

/** Speak only if the bot is already in a voice channel in this guild. */
async function announceIfConnected(guild, text) {
  if (!guild || !getVoiceConnection(guild.id)) return { skipped: true };
  return runSerialized(guild.id, () => speakNow(guild, text));
}

module.exports = { speakInVC, announceIfConnected };
