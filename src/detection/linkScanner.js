/**
 * ╔══════════════════════════════════════════════════════════╗
 *  LAYER 2 — Link / Phishing Scanner
 *  Detects: known phishing domains, Discord token grabbers,
 *           fake nitro scams, IP loggers, malware hosts
 * ╚══════════════════════════════════════════════════════════╝
 */

// ── Known-bad domain fragments (critical = instant ban) ──────
const CRITICAL_PATTERNS = [
  // Token grabbers / credential stealers
  /discord[.\-_]?gift[s]?\./i,
  /free[.\-_]?nitro/i,
  /discordapp\.com\.[a-z]{2,}/i,   // discordapp.com.evil.ru
  /steamcommunity\.com\.[a-z]{2,}/i,
  /dlscord\./i,
  /discorcl\./i,
  /dicsord\./i,
  /d1scord\./i,
];

// ── High-risk (mute + warning) ────────────────────────────────
const HIGH_PATTERNS = [
  /grabify\.link/i,
  /iplogger\.org/i,
  /2no\.co/i,
  /blasze\.tk/i,
  /yip\.su/i,
  /leankitservice\.com/i,
  /bit\.ly\/[A-Za-z0-9]{4,}/i,        // suspicious short links
  /tinyurl\.com\//i,
  /steamgift[s]?\./i,
  /csgo-bonus\./i,
  /claimnitro\./i,
  /claim-nitro\./i,
  /airdrop[s]?\./i,
];

// ── URL extractor ─────────────────────────────────────────────
const URL_REGEX = /(https?:\/\/[\S]+)|(www\.[\S]+)/gi;

/**
 * scanMessage(message) → { detected: bool, severity: 'critical'|'high'|null, reason: string }
 */
function scanMessage(message) {
  const content = message.content || '';
  const urls    = content.match(URL_REGEX) || [];

  for (const url of urls) {
    // Critical check first
    for (const pat of CRITICAL_PATTERNS) {
      if (pat.test(url)) {
        return {
          detected: true,
          severity: 'critical',
          reason:   `Token-grabber / fake Discord domain: ${_truncate(url)}`,
        };
      }
    }
    // High-risk check
    for (const pat of HIGH_PATTERNS) {
      if (pat.test(url)) {
        return {
          detected: true,
          severity: 'high',
          reason:   `Suspicious link detected: ${_truncate(url)}`,
        };
      }
    }
  }

  // Heuristic: contains "free nitro" / "claim" even without a link
  if (/free\s*nitro|claim\s+your\s+(nitro|gift|prize)/i.test(content) && urls.length) {
    return {
      detected: true,
      severity: 'high',
      reason:   'Nitro scam text + link',
    };
  }

  return { detected: false, severity: null, reason: '' };
}

function _truncate(url) {
  return url.length > 60 ? url.slice(0, 57) + '...' : url;
}

module.exports = { scanMessage };