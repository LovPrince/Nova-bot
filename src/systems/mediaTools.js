/**
 * mediaTools — finds working ffmpeg + yt-dlp binaries and wraps yt-dlp calls.
 * Priority: 1) env FFMPEG_PATH / YTDLP_PATH  2) system PATH  3) bundled copy
 *
 * Optional env:
 *   YTDLP_COOKIES=/path/to/cookies.txt   (fixes "Sign in to confirm you're not a bot")
 *   YTDLP_PROXY=http://host:port
 *   YTDLP_REMOTE_EJS=true                (let yt-dlp download its YouTube solver script)
 */
const { spawnSync } = require('child_process');
const fs = require('fs');

function works(cmd, args = ['-version']) {
  try {
    const r = spawnSync(cmd, args, { timeout: 8000, encoding: 'utf8' });
    if (r.error || r.status !== 0) return null;
    return (r.stdout || r.stderr || '').split('\n')[0].trim();
  } catch { return null; }
}

function resolveFfmpeg() {
  const candidates = [];
  if (process.env.FFMPEG_PATH) candidates.push({ path: process.env.FFMPEG_PATH, from: 'env FFMPEG_PATH' });
  candidates.push({ path: 'ffmpeg', from: 'system PATH' });
  try { const p = require('ffmpeg-static'); if (p) candidates.push({ path: p, from: 'ffmpeg-static (bundled)' }); } catch {}
  for (const c of candidates) {
    const version = works(c.path);
    if (version) return { ...c, version, ok: true };
  }
  return { path: 'ffmpeg', from: 'none', version: null, ok: false };
}

function resolveYtdlp() {
  const candidates = [];
  if (process.env.YTDLP_PATH) candidates.push({ path: process.env.YTDLP_PATH, from: 'env YTDLP_PATH' });
  candidates.push({ path: 'yt-dlp', from: 'system PATH' });
  try {
    const bundled = require('yt-dlp-exec/src/constants').YOUTUBE_DL_PATH;
    if (bundled && fs.existsSync(bundled)) candidates.push({ path: bundled, from: 'yt-dlp-exec (bundled)' });
  } catch {}
  for (const c of candidates) {
    const version = works(c.path, ['--version']);
    if (version) return { ...c, version, ok: true };
  }
  return { path: null, from: 'none', version: null, ok: false };
}

const ffmpeg = resolveFfmpeg();
const yt     = resolveYtdlp();
process.env.FFMPEG_PATH = ffmpeg.path;

let _exec = null;
function getExec() {
  if (_exec) return _exec;
  const youtubedl = require('yt-dlp-exec');
  _exec = yt.path ? youtubedl.create(yt.path) : youtubedl;
  return _exec;
}

// yt-dlp needs a JavaScript runtime to solve YouTube's challenges.
// Node is supported but OFF by default, so we enable it explicitly.
const JS_RUNTIME = process.platform === 'win32' ? 'node' : `node:${process.execPath}`;

/** yt-dlp wrapper: adds cookies / proxy / JS runtime and turns raw errors into readable ones. */
async function ytdlp(url, flags = {}) {
  const extra = { jsRuntimes: JS_RUNTIME };
  if (process.env.YTDLP_COOKIES && fs.existsSync(process.env.YTDLP_COOKIES)) extra.cookies = process.env.YTDLP_COOKIES;
  if (process.env.YTDLP_PROXY) extra.proxy = process.env.YTDLP_PROXY;
  if (process.env.YTDLP_REMOTE_EJS === 'true') extra.remoteComponents = 'ejs:github';
  try {
    return await getExec()(url, { ...flags, ...extra });
  } catch (e) {
    throw new Error(friendlyYtdlpError(e));
  }
}

function friendlyYtdlpError(e) {
  const msg = String(e?.stderr || e?.message || e);
  // Always log the real error so problems can be diagnosed
  console.error('[yt-dlp raw error]', msg.split('\n').filter(Boolean).slice(-4).join(' | ').slice(0, 700));

  if (/ENOENT|spawn/i.test(msg) && !yt.ok) return 'yt-dlp is not installed or cannot run on this host (set YTDLP_PATH to the yt-dlp file)';
  if (/sign in to confirm|not a bot/i.test(msg)) return 'YouTube is blocking this server (bot check). Set YTDLP_COOKIES to a cookies.txt file or use YTDLP_PROXY';
  if (/requested format is not available|only images are available|no video formats|n challenge|challenge solving|signature solving|nsig/i.test(msg)) return 'yt-dlp could not get an audio format (outdated yt-dlp or JS challenge solver problem). Update yt-dlp and check the console for [yt-dlp raw error]';
  if (/sign in|log in|cookies are no longer valid|account cookies/i.test(msg)) return 'YouTube rejected the login cookies. Export a fresh cookies.txt and set YTDLP_COOKIES';
  if (/age/i.test(msg) && /restrict|confirm/i.test(msg)) return 'That video is age-restricted (needs YTDLP_COOKIES)';
  if (/private video|members-only|members only|join this channel/i.test(msg)) return 'That video is private or members-only';
  if (/not made this video available in your country|blocked it in your country|video unavailable|this video is (not available|unavailable)|has been removed|removed by the uploader/i.test(msg)) return 'That video is unavailable (removed or region-locked)';
  if (/timed out|ETIMEDOUT|ENOTFOUND|network/i.test(msg)) return 'Network error while reaching the video site';
  return msg.split('\n').filter(Boolean).pop()?.slice(0, 200) || 'yt-dlp failed';
}

function status() { return { ffmpeg, ytdlp: yt, cookies: !!process.env.YTDLP_COOKIES, proxy: !!process.env.YTDLP_PROXY }; }

module.exports = { ffmpegPath: ffmpeg.path, ytdlp, status, friendlyYtdlpError };