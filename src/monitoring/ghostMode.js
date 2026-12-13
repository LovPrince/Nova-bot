/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🎭 GHOST MODE — Invisible Security Monitor
 *
 *  Bot secretly watches:
 *  • All admin actions (role changes, bans, kicks)
 *  • Channel permission modifications
 *  • Server setting changes
 *  • Suspicious mod behaviour
 *
 *  Sends PRIVATE DM alerts to owner only.
 *  Nobody in the server knows the bot is watching.
 *  Zero public notifications.
 * ╚══════════════════════════════════════════════════════════╝
 */

const { EmbedBuilder } = require('discord.js');
const { Guild } = require('../storage/schemas');

/**
 * Send a private ghost alert to the server owner
 */
async function ghostAlert(guild, title, description, fields = [], color = '#FF7043', client) {
  const gCfg = await Guild.findOne({ guildId: guild.id });
  if (!gCfg?.ghostMode) return;

  const owner = await guild.fetchOwner().catch(() => null);
  if (!owner) return;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`🎭 Ghost Alert — ${title}`)
    .setDescription(description)
    .setFooter({ text: `🤖 Ghost Mode | ${guild.name}` })
    .setTimestamp();

  fields.forEach(f => embed.addFields(f));

  await owner.send({ embeds: [embed] }).catch(() => {});
}

/**
 * Monitor admin role change
 */
async function onRoleChange(oldRole, newRole, executor, guild, client) {
  const gCfg = await Guild.findOne({ guildId: guild.id });
  if (!gCfg?.ghostMode) return;
  if (executor?.id === client.user.id) return;

  const added   = [];
  const removed = [];

  // Compare permissions
  const PERM_NAMES = [
    'Administrator', 'BanMembers', 'KickMembers', 'ManageGuild',
    'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'MentionEveryone',
  ];

  const { PermissionFlagsBits } = require('discord.js');
  for (const name of PERM_NAMES) {
    const p = PermissionFlagsBits[name];
    const had = !!(BigInt(oldRole.permissions.bitfield) & p);
    const has = !!(BigInt(newRole.permissions.bitfield) & p);
    if (!had && has) added.push(name);
    if (had && !has) removed.push(name);
  }

  if (added.length === 0 && removed.length === 0) return;

  await ghostAlert(
    guild,
    `Role Permission Change`,
    `**${executor?.tag || 'Unknown'}** modified role **${newRole.name}**`,
    [
      ...(added.length   ? [{ name: '⬆️ Added Perms',   value: added.join(', ')   }] : []),
      ...(removed.length ? [{ name: '⬇️ Removed Perms', value: removed.join(', ') }] : []),
    ],
    added.some(p => p === 'Administrator') ? '#9B0000' : '#FF7043',
    client
  );
}

/**
 * Monitor channel permission overwrite changes
 */
async function onChannelPermChange(channel, executor, guild, client) {
  await ghostAlert(
    guild,
    'Channel Permission Modified',
    `**${executor?.tag || 'Unknown'}** changed permissions in **#${channel.name}**`,
    [{ name: '📢 Channel', value: `${channel}` }],
    '#FEE75C',
    client
  );
}

/**
 * Monitor suspicious mod actions (bulk kick/ban)
 */
async function onSuspiciousModAction(guild, executor, action, count, client) {
  await ghostAlert(
    guild,
    `⚠️ Suspicious Mod Activity`,
    `**${executor?.tag || 'Unknown'}** performed **${count}x ${action}** in short succession`,
    [
      { name: '👮 Executor', value: `${executor?.tag}\n${executor?.id}`, inline: true },
      { name: '📊 Count',    value: `${count} in 30 seconds`,           inline: true },
    ],
    '#ED4245',
    client
  );
}

/**
 * Monitor any admin using dangerous commands
 */
async function onAdminCommand(guild, executor, command, target, client) {
  await ghostAlert(
    guild,
    'Admin Command Used',
    `**${executor?.tag || 'Unknown'}** used \`${command}\`${target ? ` on **${target}**` : ''}`,
    [],
    '#5865F2',
    client
  );
}

/**
 * Enable/disable ghost mode
 */
async function setGhostMode(guildId, enabled) {
  await Guild.findOneAndUpdate(
    { guildId },
    { ghostMode: enabled },
    { upsert: true }
  );
  const { invalidateGuildConfig } = require('../core/cache');
  invalidateGuildConfig(guildId);
}

module.exports = {
  ghostAlert, onRoleChange, onChannelPermChange,
  onSuspiciousModAction, onAdminCommand, setGhostMode,
};
