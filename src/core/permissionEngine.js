/**
 * LAYER 1 — Permission Engine
 * Centralised role/permission authority for all security decisions
 */
const { PermissionFlagsBits } = require('discord.js');

const DANGEROUS_PERMS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.MentionEveryone,
];

class PermissionEngine {
  constructor(client) { this.client = client; }

  hasDangerous(permsBitfield) {
    return DANGEROUS_PERMS.some(p => (BigInt(permsBitfield) & p) === p);
  }

  gainedDangerous(oldBitfield, newBitfield) {
    return DANGEROUS_PERMS.some(p =>
      !(BigInt(oldBitfield) & p) && (BigInt(newBitfield) & p)
    );
  }

  isTrustedExtra(gCfg, userId) {
    return gCfg?.extraOwners?.trusted?.includes(userId);
  }

  isNormalExtra(gCfg, userId) {
    return gCfg?.extraOwners?.normal?.includes(userId);
  }

  isAnyExtra(gCfg, userId) {
    return this.isTrustedExtra(gCfg, userId) || this.isNormalExtra(gCfg, userId);
  }

  canModerate(member) {
    return member?.permissions?.has(PermissionFlagsBits.ModerateMembers);
  }

  canManageRoles(member) {
    return member?.permissions?.has(PermissionFlagsBits.ManageRoles);
  }

  isAdmin(member) {
    return member?.permissions?.has(PermissionFlagsBits.Administrator);
  }
}

module.exports = PermissionEngine;
