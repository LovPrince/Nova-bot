/**
 * 👻 GHOST PING DETECTOR
 * Detects when a user pings someone then immediately deletes the message.
 * Warns the pinger and notifies the pinged user.
 */

const { EmbedBuilder } = require('discord.js');
const { Guild, Punish } = require('../storage/schemas');

// Cache recently sent messages that had mentions { messageId → { authorId, mentions[], content, guildId, channelId, timestamp } }
const recentPings = new Map();
const CACHE_TTL   = 10000; // 10 seconds — if deleted within this window, it's a ghost ping

/**
 * Call this in messageCreate to track messages with pings
 */
function trackMessage(message) {
  if (!message.mentions.users.size && !message.mentions.roles.size) return;

  recentPings.set(message.id, {
    authorId:  message.author.id,
    authorTag: message.author.tag,
    mentions:  [...message.mentions.users.values()],
    roleMentions: [...message.mentions.roles.values()],
    content:   message.content,
    guildId:   message.guild.id,
    channelId: message.channel.id,
    timestamp: Date.now(),
  });

  // Auto-cleanup after TTL
  setTimeout(() => recentPings.delete(message.id), CACHE_TTL);
}

/**
 * Call this in messageDelete to detect ghost pings
 */
async function onMessageDelete(message, client) {
  if (!message.guild) return;
  if (message.author?.bot)  return;

  const cached = recentPings.get(message.id);
  if (!cached) return;

  // Was deleted within TTL window — ghost ping confirmed
  const timeSinceSend = Date.now() - cached.timestamp;
  if (timeSinceSend > CACHE_TTL) return;

  recentPings.delete(message.id);

  const guild  = message.guild;
  const gId    = guild.id;
  const gCfg   = await Guild.findOne({ guildId: gId }).catch(() => null);

  // Skip if ghost ping detection is disabled
  if (gCfg?.ghostPingDetection === false) return;

  // Build alert embed
  const mentionList = [
    ...cached.mentions.map(u => `<@${u.id}> (${u.tag})`),
    ...cached.roleMentions.map(r => `<@&${r.id}>`),
  ].join(', ');

  const embed = new EmbedBuilder()
    .setColor('#FEE75C')
    .setTitle('👻 Ghost Ping Detected!')
    .addFields(
      { name: '😈 Pinger',     value: `<@${cached.authorId}> (${cached.authorTag})`, inline: true },
      { name: '🎯 Pinged',     value: mentionList || 'Unknown',                       inline: true },
      { name: '📝 Message',    value: `\`\`\`${cached.content.slice(0, 300)}\`\`\`` },
      { name: '⏱️ Deleted in', value: `${(timeSinceSend / 1000).toFixed(1)}s` },
    )
    .setTimestamp();

  // Log to mod/security logs channel
  const logCh = guild.channels.cache.find(c =>
    c.name === (gCfg?.logChannel || 'mod-logs') ||
    c.name === 'security-logs'
  );
  if (logCh) logCh.send({ embeds: [embed] }).catch(() => {});

  // Warn the pinger in the original channel
  const ch = guild.channels.cache.get(cached.channelId);
  if (ch) {
    ch.send({
      content: `⚠️ <@${cached.authorId}> **ghost pinged** ${cached.mentions.map(u => `<@${u.id}>`).join(', ')}. That's not cool 👀`,
      allowedMentions: { parse: [] },
    }).then(m => setTimeout(() => m.delete().catch(() => {}), 10000)).catch(() => {});
  }

  // Auto-warn if enabled
  if (gCfg?.ghostPingAutoPunish !== false) {
    await Punish.create({
      userId:      cached.authorId,
      guildId:     gId,
      moderatorId: client.user.id,
      action:      'warn',
      reason:      '👻 Ghost ping detected (auto)',
      automated:   true,
    }).catch(() => {});
  }
}

module.exports = { trackMessage, onMessageDelete };
