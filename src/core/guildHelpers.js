/**
 * Shared Discord guild & member helpers
 */

/**
 * Fetch a guild member reliably (cache first, then API fallback).
 * @param {import('discord.js').Guild} guild
 * @param {string} userId
 * @returns {Promise<import('discord.js').GuildMember | null>}
 */
async function fetchMember(guild, userId) {
  if (!guild || !userId) return null;
  return guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
}

/**
 * Locate the server's moderation/security log channel.
 * @param {import('discord.js').Guild} guild
 * @param {object} [gCfg]
 */
function findLogChannel(guild, gCfg = null) {
  if (!guild) return null;
  return guild.channels.cache.find(c =>
    (gCfg?.logChannel && (c.id === gCfg.logChannel || c.name === gCfg.logChannel)) ||
    (gCfg?.alertChannel && (c.id === gCfg.alertChannel || c.name === gCfg.alertChannel)) ||
    c.name === 'mod-logs' ||
    c.name === 'security-logs'
  ) || null;
}

/**
 * Verify role hierarchy before a moderator acts on a target member.
 * @param {import('discord.js').GuildMember} actor
 * @param {import('discord.js').GuildMember} target
 * @param {import('discord.js').Guild} guild
 */
function checkModHierarchy(actor, target, guild) {
  if (!target) return { ok: false, reason: 'User is not in this server.' };
  if (target.id === guild.ownerId) {
    return { ok: false, reason: 'Cannot perform this action on the server owner.' };
  }
  if (actor && actor.id !== guild.ownerId && target.id !== actor.id) {
    if (target.roles.highest.position >= actor.roles.highest.position) {
      return { ok: false, reason: `**${target.user.tag}** has an equal or higher role than you.` };
    }
  }
  return { ok: true };
}

/**
 * Parse a human duration string like "30s", "10m", "2h", "1d", or "1:30" into milliseconds.
 * Bare integers are treated as minutes if defaultUnit is 'm', or seconds if 's'.
 */
function parseDurationMs(input, defaultUnit = 'm') {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim().toLowerCase();
  if (!raw) return null;

  // mm:ss or hh:mm:ss
  if (/^\d+(:\d{1,2}){1,2}$/.test(raw)) {
    const parts = raw.split(':').map(Number);
    if (parts.some(Number.isNaN)) return null;
    if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
    return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  }

  const match = raw.match(/^(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|m|min|mins|h|hr|hrs|d|day|days)?$/);
  if (!match) return null;
  const val = parseFloat(match[1]);
  const unit = match[2] || defaultUnit;
  const mult = {
    ms: 1,
    s: 1000, sec: 1000, secs: 1000,
    m: 60_000, min: 60_000, mins: 60_000,
    h: 3_600_000, hr: 3_600_000, hrs: 3_600_000,
    d: 86_400_000, day: 86_400_000, days: 86_400_000,
  }[unit];
  return mult ? Math.round(val * mult) : null;
}

/**
 * Format seconds into mm:ss or hh:mm:ss.
 */
function formatSeconds(secs) {
  if (!secs || Number.isNaN(secs) || secs < 0) return '0:00';
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

module.exports = {
  fetchMember,
  findLogChannel,
  checkModHierarchy,
  parseDurationMs,
  formatSeconds,
};
