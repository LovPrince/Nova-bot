/**
 * ╔══════════════════════════════════════════════════════════╗
 *  💾 TIME MACHINE — Attack Replay System
 *
 *  Records every security event with full snapshot data.
 *  Admins can replay any attack like a timeline:
 *  • Channel deletes
 *  • Mass bans
 *  • Role edits
 *  • Raid waves
 *  • Permission changes
 *
 *  Stored in: RAM (rolling 500 events) + MongoDB (permanent)
 * ╚══════════════════════════════════════════════════════════╝
 */

const { EmbedBuilder } = require('discord.js');
const { RaidLog } = require('../storage/schemas');

let _clientRef = null;

const MAX_RAM_EVENTS = 500;

/**
 * Record a security event to Time Machine
 */
async function record(guildId, type, data, client) {
  if (client) _clientRef = client;
  const entry = {
    guildId,
    type,
    timestamp: new Date(),
    severity:  data.severity || classifySeverity(type),
    snapshot: {
      executorId:  data.executor?.id,
      executorTag: data.executor?.tag,
      targetId:    data.target?.id    || data.member?.id,
      targetTag:   data.target?.tag   || data.member?.user?.tag,
      channelId:   data.channel?.id,
      channelName: data.channel?.name,
      roleId:      data.role?.id,
      roleName:    data.role?.name,
      extra:       data.extra || {},
    },
  };

  // RAM storage (rolling)
  const clientObj = client || _clientRef;
  if (clientObj?.state?.timeMachine) {
    if (!clientObj.state.timeMachine.has(guildId)) {
      clientObj.state.timeMachine.set(guildId, []);
    }
    const events = clientObj.state.timeMachine.get(guildId);
    events.push(entry);
    if (events.length > MAX_RAM_EVENTS) events.shift();
  }

  // Persist to DB for permanent storage
  await RaidLog.create({
    guildId,
    type,
    severity: entry.severity,
    data:     entry.snapshot,
    executorId:  entry.snapshot.executorId,
    executorTag: entry.snapshot.executorTag,
  }).catch(() => {});
}

/**
 * Get recent events for a guild (from RAM first, then DB)
 */
async function getTimeline(guildId, limit = 20, type = null, client = _clientRef) {
  // Try RAM first (fastest)
  const clientObj = client || _clientRef;
  const ramEvents = (clientObj?.state?.timeMachine?.get(guildId) || [])
    .filter(e => !type || e.type === type)
    .slice(-limit)
    .reverse();

  if (ramEvents.length >= limit) return ramEvents;

  // Fall back to DB
  const query = { guildId };
  if (type) query.type = type;

  const dbEvents = await RaidLog.find(query)
    .sort({ timestamp: -1 })
    .limit(limit)
    .lean();

  return dbEvents.map(e => ({
    type:      e.type,
    timestamp: e.timestamp,
    severity:  e.severity,
    snapshot:  e.data,
  }));
}

/**
 * Replay an attack as a Discord embed thread
 * Shows step-by-step what happened
 */
async function replayAttack(channel, guildId, attackType, limit = 10, client = null) {
  const clientObj = client || channel.client || _clientRef;
  const events = await getTimeline(guildId, limit, attackType, clientObj);

  if (events.length === 0) {
    return channel.send('❌ No events found for that type.');
  }

  const ICONS = {
    ban:            '🔨', kick: '👢', channel_delete: '💥',
    role_delete:    '🗑️', role_update:   '✏️', raid:          '🚨',
    nuke:           '💣', phish:         '🎣', spam:          '📢',
    predictive_raid:'🔮', shadowban:     '👻', honeypot:      '🍯',
  };

  const lines = events.map((e, i) => {
    const icon  = ICONS[e.type] || '📋';
    const ts    = Math.floor(new Date(e.timestamp).getTime() / 1000);
    const who   = e.snapshot?.executorTag || 'Unknown';
    const target= e.snapshot?.targetTag   || e.snapshot?.channelName || '';
    return `\`${String(i + 1).padStart(2, '0')}\` ${icon} <t:${ts}:T> **${e.type}** by \`${who}\`${target ? ` → \`${target}\`` : ''}`;
  });

  const embed = new EmbedBuilder()
    .setColor('#5865F2')
    .setTitle(`⏱️ Time Machine — ${attackType || 'All Events'}`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: `Last ${events.length} events | 🤖 Time Machine v1` })
    .setTimestamp();

  return channel.send({ embeds: [embed] });
}

/**
 * Generate a full security report embed
 */
async function securityReport(guild, days = 7) {
  const since = new Date(Date.now() - days * 86400000);
  const events = await RaidLog.find({
    guildId:   guild.id,
    timestamp: { $gte: since },
  }).lean();

  const byType  = {};
  const bySever = { low: 0, medium: 0, high: 0, critical: 0 };

  for (const e of events) {
    byType[e.type]     = (byType[e.type]     || 0) + 1;
    bySever[e.severity]= (bySever[e.severity]|| 0) + 1;
  }

  const topTypes = Object.entries(byType)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k, v]) => `• **${k}**: ${v}`)
    .join('\n') || 'None';

  // Server health score (100 - penalties)
  const critPenalty = bySever.critical * 10;
  const highPenalty = bySever.high     * 5;
  const medPenalty  = bySever.medium   * 2;
  const healthScore = Math.max(0, 100 - critPenalty - highPenalty - medPenalty);

  return new EmbedBuilder()
    .setColor(healthScore >= 80 ? '#57F287' : healthScore >= 50 ? '#FEE75C' : '#ED4245')
    .setTitle(`📊 Security Report — Last ${days} Days`)
    .setThumbnail(guild.iconURL())
    .addFields(
      { name: '🏥 Server Health Score', value: `**${healthScore}/100**`,         inline: true },
      { name: '📋 Total Events',        value: `${events.length}`,               inline: true },
      { name: '🔴 Critical',            value: `${bySever.critical}`,            inline: true },
      { name: '🟠 High',                value: `${bySever.high}`,                inline: true },
      { name: '🟡 Medium',              value: `${bySever.medium}`,              inline: true },
      { name: '✅ Low',                 value: `${bySever.low}`,                 inline: true },
      { name: '📈 Top Event Types',     value: topTypes },
    )
    .setFooter({ text: '🤖 Time Machine Intelligence Layer' })
    .setTimestamp();
}

function classifySeverity(type) {
  const critical = ['nuke', 'honeypot', 'ban', 'raid'];
  const high     = ['channel_delete', 'role_delete', 'predictive_raid'];
  const medium   = ['phish', 'role_update', 'spam'];
  if (critical.some(t => type.includes(t))) return 'critical';
  if (high.some(t => type.includes(t)))     return 'high';
  if (medium.some(t => type.includes(t)))   return 'medium';
  return 'low';
}

module.exports = { record, getTimeline, replayAttack, securityReport };
