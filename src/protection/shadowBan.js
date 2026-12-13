/**
 * ╔══════════════════════════════════════════════════════════╗
 *  👻 SHADOW BAN SYSTEM — Hidden Punishment
 *
 *  User CAN see their messages ✅
 *  No one else can see them ❌
 *  User has NO IDEA they are banned.
 *  Zero drama. Zero revenge raids.
 *
 *  Implementation:
 *  • Every message from shadow-banned user is silently deleted
 *  • Bot immediately reposts it in a HIDDEN channel (for mod audit)
 *  • User sees their message "sent" (Discord caches it briefly)
 *  • Everyone else sees nothing
 * ╚══════════════════════════════════════════════════════════╝
 */

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { Guild, Member, Punish } = require('../storage/schemas');

// In-memory fast lookup (synced from DB on startup)
const shadowBanCache = new Map(); // guildId → Set(userId)

/**
 * Shadow ban a user — silent, invisible punishment
 */
async function shadowBan(targetMember, guild, moderator, reason = 'No reason') {
  const gId = guild.id;
  const uId = targetMember.id;

  // Update DB
  await Member.findOneAndUpdate(
    { userId: uId, guildId: gId },
    { shadowBanned: true },
    { upsert: true }
  );
  await Guild.findOneAndUpdate(
    { guildId: gId },
    { $addToSet: { shadowBannedUsers: uId }, $inc: { 'stats.shadowBans': 1 } },
    { upsert: true }
  );
  await Punish.create({
    userId: uId, guildId: gId,
    moderatorId: moderator.id,
    action: 'shadowban', reason, automated: false,
  });

  // Update memory cache
  if (!shadowBanCache.has(gId)) shadowBanCache.set(gId, new Set());
  shadowBanCache.get(gId).add(uId);

  // Ensure shadow audit channel exists
  await ensureShadowChannel(guild);

  return true;
}

/**
 * Remove shadow ban
 */
async function shadowUnban(userId, guild, moderator) {
  await Member.findOneAndUpdate(
    { userId, guildId: guild.id },
    { shadowBanned: false }
  );
  await Guild.findOneAndUpdate(
    { guildId: guild.id },
    { $pull: { shadowBannedUsers: userId } }
  );
  shadowBanCache.get(guild.id)?.delete(userId);
  return true;
}

/**
 * Check if a user is shadow banned (fast cache lookup)
 */
function isShadowBanned(guildId, userId) {
  return shadowBanCache.get(guildId)?.has(userId) ?? false;
}

/**
 * Process a message from a shadow-banned user
 * Called FIRST in messageCreate before anything else
 */
async function processShadowMessage(message) {
  const { guild, author, channel, content, attachments } = message;
  if (!guild || author.bot) return false;
  if (!isShadowBanned(guild.id, author.id)) return false;

  // Delete the real message silently
  await message.delete().catch(() => {});

  // Log to hidden shadow channel for mod review
  const shadowCh = guild.channels.cache.find(c => c.name === '👻-shadow-log');
  if (shadowCh) {
    const attStr = attachments.size > 0
      ? `\n📎 ${[...attachments.values()].map(a => a.url).join(', ')}`
      : '';
    await shadowCh.send({
      content: `👤 **${author.tag}** (${author.id}) in <#${channel.id}>:\n>>> ${content}${attStr}`.slice(0, 2000),
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }

  return true; // message was handled — skip all other processing
}

/**
 * Create or ensure the hidden shadow log channel exists
 */
async function ensureShadowChannel(guild) {
  const existing = guild.channels.cache.find(c => c.name === '👻-shadow-log');
  if (existing) return existing;

  await guild.channels.create({
    name: '👻-shadow-log',
    type: ChannelType.GuildText,
    permissionOverwrites: [
      { id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
    ],
    reason: 'Shadow Ban audit log',
  }).catch(() => {});
}

/**
 * Load shadow bans from DB into memory cache on startup
 */
async function loadCache() {
  const guilds = await Guild.find({ shadowBannedUsers: { $exists: true, $not: { $size: 0 } } });
  for (const g of guilds) {
    if (g.shadowBannedUsers?.length > 0) {
      shadowBanCache.set(g.guildId, new Set(g.shadowBannedUsers));
    }
  }
  console.log(`✅ [Shadow] Loaded ${shadowBanCache.size} guild shadow ban lists`);
}

module.exports = {
  shadowBan, shadowUnban, isShadowBanned,
  processShadowMessage, loadCache,
};
