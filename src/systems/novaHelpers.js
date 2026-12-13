/**
 * novaHelpers - shared helpers for Nova's tools and automations.
 * Resolves names to channels / roles / members, checks permissions and role
 * hierarchy, and asks for confirmation before dangerous actions.
 */
const { ChannelType } = require('discord.js');

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// ---- Permissions -------------------------------------------------------

/** Nova owners: OWNER_ID plus every ID listed in NOVA_OWNERS (separated by commas, spaces or semicolons). */
function ownerIds() {
  return new Set(`${process.env.OWNER_ID || ''},${process.env.NOVA_OWNERS || ''}`
    .split(/[\s,;]+/).map(x => x.trim()).filter(x => /^\d{15,22}$/.test(x)));
}

/** Owners can always act through Nova; everyone else needs the real Discord permission. */
const isBotOwner = (userId) => ownerIds().has(String(userId));

function speakerCan(message, flag) {
  return isBotOwner(message.author.id) || !!message.member?.permissions?.has(flag);
}

function botCan(guild, flag) {
  return !!guild.members.me?.permissions?.has(flag);
}

const isGuildOwner = (message) => message.author.id === message.guild.ownerId;

// ---- Resolvers ---------------------------------------------------------

/** kind: 'voice' | 'text' | 'any'. Returns { channel } or { error }. */
function resolveChannel(guild, query, kind = 'any') {
  const q = String(query ?? '').trim();
  if (!q) return { error: 'No channel was given.' };

  const matchKind = (c) => {
    if (kind === 'voice') return c.isVoiceBased?.();
    if (kind === 'text') return c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement;
    return c.isTextBased?.() || c.isVoiceBased?.();
  };

  const id = q.match(/^<#(\d{15,22})>$/)?.[1] || (/^\d{15,22}$/.test(q) ? q : null);
  if (id) {
    const c = guild.channels.cache.get(id);
    return c && matchKind(c) ? { channel: c } : { error: `No ${kind === 'any' ? '' : kind + ' '}channel with that ID.` };
  }

  const pool = [...guild.channels.cache.values()].filter(matchKind);
  const nq = norm(q);
  let hits = pool.filter(c => norm(c.name) === nq);
  if (!hits.length && nq) hits = pool.filter(c => norm(c.name).includes(nq));
  if (hits.length === 1) return { channel: hits[0] };
  if (hits.length > 1) return { error: `Several channels match "${q}": ${hits.slice(0, 5).map(c => c.name).join(', ')}. Ask which one.` };
  return { error: `No ${kind === 'any' ? '' : kind + ' '}channel found for "${q}".` };
}

function resolveRole(guild, query) {
  const q = String(query ?? '').trim();
  if (!q) return { error: 'No role was given.' };
  const id = q.match(/^<@&(\d{15,22})>$/)?.[1] || (/^\d{15,22}$/.test(q) ? q : null);
  if (id) {
    const r = guild.roles.cache.get(id);
    return r && r.id !== guild.id ? { role: r } : { error: 'No role with that ID.' };
  }
  const nq = norm(q);
  const pool = [...guild.roles.cache.values()].filter(r => r.id !== guild.id);
  let hits = pool.filter(r => norm(r.name) === nq);
  if (!hits.length && nq) hits = pool.filter(r => norm(r.name).includes(nq));
  if (hits.length === 1) return { role: hits[0] };
  if (hits.length > 1) return { error: `Several roles match "${q}": ${hits.slice(0, 5).map(r => r.name).join(', ')}. Ask which one.` };
  return { error: `No role found for "${q}".` };
}

async function resolveMember(message, query) {
  const guild = message.guild;
  const q = String(query ?? '').trim();
  if (!q) return { error: 'No member was given.' };

  let id = q.match(/^<@!?(\d{15,22})>$/)?.[1] || (/^\d{15,22}$/.test(q) ? q : null);
  if (!id && /^(me|myself)$/i.test(q)) id = message.author.id;
  if (!id && /^(him|her|them|they|he|she|this|that|this guy|that guy|this user|that user|this person|that person|replied|reply|target|above)$/i.test(q)) {
    const refAuthor = message._repliedMessage?.author || message.mentions?.repliedUser || null;
    if (refAuthor && refAuthor.id !== message.client?.user?.id) id = refAuthor.id;
  }
  if (id) {
    const m = await guild.members.fetch(id).catch(() => null);
    return m ? { member: m } : { error: 'That person is not in this server.', id };
  }

  const nq = norm(q.replace(/^@/, ''));
  const names = (m) => [m.user.username, m.displayName, m.nickname, m.user.globalName];
  let hits = guild.members.cache.filter(m => names(m).some(n => norm(n) === nq));
  if (!hits.size) {
    const found = await guild.members.fetch({ query: q.replace(/^@/, ''), limit: 5 }).catch(() => null);
    if (found) hits = found;
  }
  if (hits.size === 1) return { member: hits.first() };
  if (hits.size > 1) return { error: `Several members match "${q}": ${[...hits.values()].slice(0, 5).map(m => m.displayName).join(', ')}. Ask the user to @mention the right one.` };
  return { error: `No member found for "${q}". Ask the user to @mention them.` };
}

// ---- Safety checks -----------------------------------------------------

/** Returns an error string if the speaker or the bot may NOT act on this member, otherwise null. */
function moderationBlock(message, target) {
  const { guild } = message;
  const me = guild.members.me;
  if (!target) return 'No target member.';
  if (target.id === message.author.id) return 'You cannot do that to yourself.';
  if (target.id === me?.id) return 'I will not do that to myself.';
  if (target.id === guild.ownerId) return 'The server owner cannot be targeted.';

  const speakerTop = message.member?.roles?.highest;
  const targetTop = target.roles.highest;
  const speakerIsTop = isGuildOwner(message) || isBotOwner(message.author.id);
  if (!speakerIsTop && (!speakerTop || speakerTop.comparePositionTo(targetTop) <= 0)) return 'That member has an equal or higher role than you.';
  if (me.roles.highest.comparePositionTo(targetTop) <= 0) return 'That member has an equal or higher role than my own, so I cannot act on them.';
  return null;
}

const DANGEROUS_ROLE_PERMS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'BanMembers', 'KickMembers', 'ManageWebhooks'];

/** Returns an error string if this role must not be handed out, otherwise null. */
function roleBlock(message, role) {
  const me = message.guild.members.me;
  if (role.managed) return 'That role is managed by an integration and cannot be assigned.';
  if (me.roles.highest.comparePositionTo(role) <= 0) return 'That role is above or equal to my highest role.';
  const speakerIsTop = isGuildOwner(message) || isBotOwner(message.author.id);
  if (!speakerIsTop) {
    if (!message.member?.roles?.highest || message.member.roles.highest.comparePositionTo(role) <= 0) return 'That role is above or equal to your highest role.';
    if (DANGEROUS_ROLE_PERMS.some(p => role.permissions.has(p))) return 'That role has powerful permissions, so only the server owner can hand it out.';
  }
  return null;
}

// ---- Confirmation ------------------------------------------------------

/** Asks the speaker to reply yes/no in chat. Resolves true only on a clear yes. */
async function confirmAction(message, text, ms = 20000) {
  await message.reply({ content: `${text}\nReply **yes** within ${Math.round(ms / 1000)} seconds to confirm, or **no** to cancel.`, allowedMentions: { parse: [] } }).catch(() => {});
  try {
    const got = await message.channel.awaitMessages({ filter: m => m.author.id === message.author.id, max: 1, time: ms, errors: ['time'] });
    return /^(y|yes|yeah|yep|yup|confirm|confirmed|do it|ok|okay|sure|go ahead)\b/i.test(got.first().content.trim());
  } catch { return false; }
}

const auditReason = (message, extra) => `Nova: requested by ${message.author.tag || message.author.username}${extra ? ` | ${String(extra).slice(0, 200)}` : ''}`;

module.exports = {
  norm, ownerIds, isBotOwner, speakerCan, botCan, isGuildOwner,
  resolveChannel, resolveRole, resolveMember,
  moderationBlock, roleBlock, confirmAction, auditReason,
};
