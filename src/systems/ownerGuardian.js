/**
 * ownerGuardian — Personal Bodyguard for OWNER_ID.
 * Watches for mentions, replies, or alias references to the owner:
 *  - Defends the owner with a composed Jarvis-style reply if someone talks trash
 *  - Answers politely on the owner's behalf when AFK
 *  - DMs the owner an alert with Jump link + quick action buttons (Ignore / Delete / Warn / Timeout)
 */
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { getVoiceConnection } = require('@discordjs/voice');
const mongoose = require('mongoose');
const AI = require('./aiEngine');
const OA = require('./ownerAssistant');
const { Member, Punish } = require('../storage/schemas');

const AUTHOR_COOLDOWN_MS  = 45_000;
const CHANNEL_COOLDOWN_MS = 20_000;
const authorCooldowns     = new Map(); // guildId:authorId -> ts
const channelCooldowns    = new Map(); // channelId -> ts

const HOSTILE_FALLBACK_RE = /\b(trash|garbage|useless|idiot|stupid|loser|clown|fraud|scam|scammer|fake|coward|cringe|annoying|hate|sucks|dumb|pathetic|noob|bitch|asshole|fuck|stfu|shut up|L owner)\b/i;
const QUESTION_FALLBACK_RE = /(\?|where is|where's|wheres|is .+ (here|online|afk|back)|pinging|tell him|tell her|ask .+ to)/i;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (s) => String(s || '').replace(/@(everyone|here)/gi, '@\u200b$1').trim();

function matchesOwnerReference(message, client, ownerId) {
  if (message.mentions?.users?.has(ownerId)) return 'mention';
  if (message.mentions?.repliedUser?.id === ownerId) return 'reply';

  const aliases = OA.getAliases(client);
  if (!aliases.length) return null;
  const text = message.content || '';
  for (const alias of aliases) {
    if (alias.length < 3) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc(alias)}([^\\p{L}\\p{N}]|$)`, 'iu');
    if (re.test(text)) return 'alias';
  }
  return null;
}

function fallbackClassify(content, isAfk, bossLabel) {
  if (HOSTILE_FALLBACK_RE.test(content)) {
    return {
      category: 'hostile',
      severity: 'medium',
      reply: `I'd mind your tone when speaking about ${bossLabel}. If you have a legitimate concern, state it civilly; otherwise, move along.`,
    };
  }
  if (isAfk && QUESTION_FALLBACK_RE.test(content)) {
    return {
      category: 'question',
      severity: 'low',
      reply: `${bossLabel} is currently away. I've logged your message and will pass it along as soon as he returns.`,
    };
  }
  return { category: 'casual', severity: 'low', reply: null };
}

async function fetchRecentContext(message) {
  try {
    const msgs = await message.channel.messages.fetch({ limit: 5, before: message.id });
    return [...msgs.values()]
      .reverse()
      .map(m => `${m.member?.displayName || m.author.username}: ${clean(m.content).slice(0, 120)}`)
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function sendOwnerAlertDM(client, ownerId, { message, category, severity, botReply, incidentId }) {
  const owner = await client.users.fetch(ownerId).catch(() => null);
  if (!owner) return;

  const isHostile = category === 'hostile';
  const embed = new EmbedBuilder()
    .setColor(isHostile ? '#ED4245' : '#5865F2')
    .setTitle(isHostile ? '🛡️ Boss Defense Triggered' : '📩 Mentioned While Away')
    .addFields(
      { name: 'Who', value: `${message.author.tag} (<@${message.author.id}>)`, inline: true },
      { name: 'Where', value: `${message.guild.name} • <#${message.channel.id}>`, inline: true },
      { name: 'Category', value: `${category} (${severity})`, inline: true },
      { name: 'What they said', value: clean(message.content).slice(0, 900) || '*[no text]*' },
    )
    .setTimestamp();

  if (botReply) embed.addFields({ name: 'Nova replied', value: clean(botReply).slice(0, 900) });

  const idSuffix = incidentId ? String(incidentId) : '0';
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Jump to Message').setStyle(ButtonStyle.Link).setURL(message.url),
    new ButtonBuilder().setCustomId(`guard:ignore:${idSuffix}`).setLabel('Ignore').setStyle(ButtonStyle.Secondary),
  );
  if (isHostile) {
    row1.addComponents(
      new ButtonBuilder().setCustomId(`guard:del:${message.guild.id}:${message.channel.id}:${message.id}:${idSuffix}`).setLabel('Delete Msg').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`guard:warn:${message.guild.id}:${message.author.id}:${idSuffix}`).setLabel('Warn').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`guard:timeout:${message.guild.id}:${message.author.id}:${idSuffix}`).setLabel('Timeout 10m').setStyle(ButtonStyle.Danger),
    );
  }

  await owner.send({ embeds: [embed], components: [row1] }).catch(() => {});
}

/**
 * Inspects a guild message for owner references. Returns true if Nova handled/replied to it.
 */
async function handleMessage(message, client) {
  const ownerId = (process.env.OWNER_ID || '').trim();
  if (!ownerId || !message.guild || message.author.bot || message.author.id === ownerId) return false;

  const profile = OA.getProfile();
  if (profile.guardianEnabled === false) return false;

  const refKind = matchesOwnerReference(message, client, ownerId);
  if (!refKind) return false;

  const now = Date.now();
  const aKey = `${message.guild.id}:${message.author.id}`;
  if (now - (authorCooldowns.get(aKey) || 0) < AUTHOR_COOLDOWN_MS) return false;
  if (now - (channelCooldowns.get(message.channel.id) || 0) < CHANNEL_COOLDOWN_MS) return false;

  const ownerUser = client.users.cache.get(ownerId) || await client.users.fetch(ownerId).catch(() => null);
  const ownerName = ownerUser?.globalName || ownerUser?.username || 'the owner';
  const callMe = process.env.JARVIS_CALL_ME || ownerName;
  const authorName = message.member?.displayName || message.author.username;

  const contextLines = await fetchRecentContext(message);
  let verdict = await AI.classifyOwnerMention({
    ownerName,
    callMe,
    authorName,
    content: clean(message.content).slice(0, 600),
    contextLines,
    isAfk: !!profile.afk,
    afkReason: profile.afkReason || '',
  });
  if (!verdict) verdict = fallbackClassify(message.content || '', !!profile.afk, callMe);

  // If casual/praise and owner is NOT AFK, don't clutter chat or DM
  if ((verdict.category === 'casual' || verdict.category === 'praise') && !profile.afk) {
    return false;
  }

  // Direct mention/question while AFK or hostile talk -> record + notify
  let botReply = null;
  if (verdict.reply && (verdict.category === 'hostile' || (verdict.category === 'question' && profile.afk))) {
    authorCooldowns.set(aKey, now);
    channelCooldowns.set(message.channel.id, now);
    botReply = clean(verdict.reply).slice(0, 500);
    await message.reply({ content: botReply, allowedMentions: { repliedUser: true, parse: [] } }).catch(() => {});
  } else if (profile.afk && refKind === 'mention') {
    authorCooldowns.set(aKey, now);
  } else if (verdict.category !== 'hostile') {
    return false;
  }

  const incident = await OA.logIncident({
    guildId: message.guild.id,
    channelId: message.channel.id,
    messageId: message.id,
    authorId: message.author.id,
    authorTag: message.author.tag || authorName,
    content: clean(message.content).slice(0, 400),
    category: verdict.category,
    severity: verdict.severity,
    botReply,
  });

  await sendOwnerAlertDM(client, ownerId, {
    message,
    category: verdict.category,
    severity: verdict.severity,
    botReply,
    incidentId: incident?._id,
  });

  // Optional discreet voice announcement if owner and bot share a voice channel
  if (verdict.category === 'hostile' && profile.voiceAnnouncements !== false) {
    try {
      const ownerMember = message.guild.members.cache.get(ownerId);
      const ownerVc = ownerMember?.voice?.channel;
      const conn = getVoiceConnection(message.guild.id);
      if (ownerVc && conn?.joinConfig?.channelId === ownerVc.id) {
        const va = require('./voiceAnnouncer');
        va.announceIfConnected(message.guild, `${authorName} just talked about you in ${message.channel.name}. I handled it and sent details to your DMs.`).catch(() => {});
      }
    } catch {}
  }

  return !!botReply;
}

/** Handles DM alert action buttons (customId starting with "guard:"). */
async function handleGuardButton(interaction, client) {
  const ownerId = (process.env.OWNER_ID || '').trim();
  if (!ownerId || interaction.user.id !== ownerId) {
    return interaction.reply({ content: 'Only the bot owner can use these controls.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  const parts = interaction.customId.split(':');
  const action = parts[1];
  await interaction.deferUpdate().catch(() => {});

  let resultText = 'Ignored.';
  try {
    if (action === 'ignore') {
      const incId = parts[2];
      await OA.markIncidentAction(incId !== '0' ? incId : null, 'ignored');
      resultText = '✅ Marked as ignored.';
    } else if (action === 'del') {
      const [, , gId, cId, mId, incId] = parts;
      const ch = client.channels.cache.get(cId) || await client.channels.fetch(cId).catch(() => null);
      const msg = ch ? await ch.messages.fetch(mId).catch(() => null) : null;
      if (!msg) resultText = '⚠️ Message was already deleted or unreachable.';
      else {
        await msg.delete();
        await OA.markIncidentAction(incId !== '0' ? incId : null, 'deleted');
        resultText = '🗑️ Message deleted.';
      }
    } else if (action === 'warn') {
      const [, , gId, uId, incId] = parts;
      const guild = client.guilds.cache.get(gId);
      if (!guild) resultText = '⚠️ Server not found.';
      else {
        if (mongoose.connection.readyState === 1) {
          await Member.findOneAndUpdate({ userId: uId, guildId: gId }, { $inc: { warningCount: 1 } }, { upsert: true }).catch(() => {});
          await Punish.create({ userId: uId, guildId: gId, moderatorId: ownerId, action: 'warn', reason: 'Nova Owner Guardian alert' }).catch(() => {});
        }
        const m = await guild.members.fetch(uId).catch(() => null);
        await m?.send(`⚠️ You received a formal warning in **${guild.name}** regarding disrespectful remarks.`).catch(() => {});
        await OA.markIncidentAction(incId !== '0' ? incId : null, 'warned');
        resultText = `⚠️ Warned <@${uId}> in **${guild.name}**.`;
      }
    } else if (action === 'timeout') {
      const [, , gId, uId, incId] = parts;
      const guild = client.guilds.cache.get(gId);
      const m = guild ? await guild.members.fetch(uId).catch(() => null) : null;
      if (!m) resultText = '⚠️ Member not found in server.';
      else if (!m.moderatable) resultText = '❌ Cannot time out that member (role hierarchy / missing perms).';
      else {
        await m.timeout(10 * 60_000, 'Nova Owner Guardian: disrespectful remarks');
        if (mongoose.connection.readyState === 1) {
          await Punish.create({ userId: uId, guildId: gId, moderatorId: ownerId, action: 'mute_5m', reason: 'Nova Owner Guardian (10m)' }).catch(() => {});
        }
        await OA.markIncidentAction(incId !== '0' ? incId : null, 'timeout 10m');
        resultText = `🔇 Timed out <@${uId}> for 10 minutes.`;
      }
    }
  } catch (e) {
    resultText = `❌ Action failed: ${e.message}`;
  }

  const orig = interaction.message.embeds?.[0];
  const updated = orig ? EmbedBuilder.from(orig).setFooter({ text: resultText }) : null;
  const linkBtn = interaction.message.components?.[0]?.components?.find(c => c.style === ButtonStyle.Link);
  const components = linkBtn ? [new ActionRowBuilder().addComponents(ButtonBuilder.from(linkBtn))] : [];
  await interaction.editReply({ ...(updated ? { embeds: [updated] } : {}), components }).catch(() => {});
}

module.exports = { handleMessage, handleGuardButton };
