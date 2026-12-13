/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🧨 SILENT ANTI-NUKE HONEYPOT TRAP
 *
 *  1. Bot creates a hidden "Honeypot Role" with 0 permissions
 *  2. Role is invisible to everyone
 *  3. If ANY non-whitelisted admin gives it Administrator perm:
 *     💥 Bot INSTANTLY:
 *     → Removes their admin/roles
 *     → Locks the entire server
 *     → Bans the attacker
 *     → Alerts owner
 *  4. Raiders get trapped automatically 😈
 * ╚══════════════════════════════════════════════════════════╝
 */

const { PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { Guild } = require('../storage/schemas');
const { fetchMember } = require('../core/guildHelpers');
const { invalidateGuildConfig } = require('../core/cache');

/**
 * Create or retrieve the honeypot role for a guild
 */
async function setupHoneypot(guild) {
  const gCfg = await Guild.findOne({ guildId: guild.id });
  if (gCfg?.antiNuke?.honeypotRoleId) {
    const existing = guild.roles.cache.get(gCfg.antiNuke.honeypotRoleId);
    if (existing) return existing;
  }

  // Create honeypot role — looks harmless, invisible, 0 perms
  const role = await guild.roles.create({
    name:        '　',              // invisible name (Unicode space)
    color:       '#2B2D31',        // matches Discord dark background
    permissions: BigInt(0),        // ZERO permissions
    hoist:       false,
    mentionable: false,
    reason:      '🛡️ Security honeypot trap',
  }).catch(() => null);

  if (!role) return null;

  await Guild.findOneAndUpdate(
    { guildId: guild.id },
    {
      'antiNuke.honeypotRoleId': role.id,
      'antiNuke.honeypotEnabled': true,
    },
    { upsert: true }
  );
  invalidateGuildConfig(guild.id);

  console.log(`🍯 [Honeypot] Set in guild: ${guild.name}`);
  return role;
}

/**
 * Check if a role update touches the honeypot role
 * Called from roleUpdate event
 */
async function checkHoneypotTrip(oldRole, newRole, executor, guild, client) {
  if (!executor) return false;
  const gCfg = await Guild.findOne({ guildId: guild.id });
  if (!gCfg?.antiNuke?.honeypotEnabled) return false;
  if (newRole.id !== gCfg?.antiNuke?.honeypotRoleId) return false;

  // Honeypot was touched — check if dangerous perm was added
  const gotAdmin = !(BigInt(oldRole.permissions.bitfield) & PermissionFlagsBits.Administrator)
                &&  (BigInt(newRole.permissions.bitfield) & PermissionFlagsBits.Administrator);
  const gotAnyDanger = [
    PermissionFlagsBits.Administrator, PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.ManageGuild,   PermissionFlagsBits.ManageRoles,
  ].some(p => !(BigInt(oldRole.permissions.bitfield) & p) && (BigInt(newRole.permissions.bitfield) & p));

  if (!gotAnyDanger) return false;

  // 🚨 HONEYPOT TRIGGERED
  const member = await fetchMember(guild, executor.id);
  if (!member) return false;

  // Check whitelist
  if (gCfg?.whitelist?.includes(executor.id)) return false;

  console.log(`🍯 [Honeypot] TRIGGERED by ${executor.tag} in ${guild.name}`);

  // Immediately revert the honeypot role
  await newRole.setPermissions(BigInt(0), '🛡️ Honeypot: reverting malicious permission').catch(() => {});

  // Step 1: Strip all roles from attacker
  const savedRoles = member.roles.cache.filter(r => r.id !== guild.id).map(r => r.id);
  await member.roles.set([], '🛡️ Honeypot: role strip').catch(() => {});

  // Step 2: Ban the attacker
  await member.ban({ reason: '🍯 Honeypot trap triggered — attempted unauthorized permission escalation' }).catch(() => {});

  // Step 3: Lock server
  for (const [, ch] of guild.channels.cache) {
    if (ch.isTextBased?.()) {
      await ch.permissionOverwrites.edit(guild.roles.everyone, {
        SendMessages: false, AddReactions: false,
      }).catch(() => {});
    }
  }

  // Step 4: Alert owner
  const owner = await guild.fetchOwner().catch(() => null);
  if (owner) {
    await owner.send({
      embeds: [new EmbedBuilder()
        .setColor('#9B0000')
        .setTitle('🍯 HONEYPOT TRAP TRIGGERED')
        .setDescription([
          `**Server:** ${guild.name}`,
          `**Attacker:** ${executor.tag} (${executor.id})`,
          `**Action:** Tried to give Admin to honeypot role`,
          '',
          '✅ Attacker has been banned.',
          '✅ Their roles were stripped.',
          '⚠️ Server is currently **locked**.',
          '',
          'Use `/sec lockdown unlock` to restore access.',
        ].join('\n'))
        .setTimestamp()],
    }).catch(() => {});
  }

  // Step 5: Log to mod-logs
  const logCh = guild.channels.cache.find(c => c.name === 'mod-logs' || c.name === 'security-logs');
  if (logCh) {
    await logCh.send({ embeds: [new EmbedBuilder()
      .setColor('#9B0000')
      .setTitle('🍯 HONEYPOT TRAP — Auto Response')
      .addFields(
        { name: 'Attacker', value: `${executor.tag}\n${executor.id}` },
        { name: 'Actions',  value: '🔨 Banned\n🎭 Roles Stripped\n🔒 Server Locked' },
      ).setTimestamp()]}).catch(() => {});
  }

  return true; // honeypot was tripped
}

/**
 * Periodic audit: make sure honeypot role still exists and has 0 perms
 */
async function auditHoneypots(client) {
  const guilds = await Guild.find({ 'antiNuke.honeypotEnabled': true });
  for (const g of guilds) {
    const guild = client.guilds.cache.get(g.guildId);
    if (!guild) continue;
    const role = guild.roles.cache.get(g.antiNuke?.honeypotRoleId);
    if (!role) {
      // Recreate if deleted
      await setupHoneypot(guild);
      continue;
    }
    // Reset permissions if tampered with
    if (role.permissions.bitfield !== BigInt(0)) {
      await role.setPermissions(BigInt(0), '🛡️ Honeypot: auto-reset').catch(() => {});
    }
  }
}

module.exports = { setupHoneypot, checkHoneypotTrip, auditHoneypots };
