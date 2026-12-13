/**
 * ╔══════════════════════════════════════════════════════════════╗
 *  🎭 COMMUNITY SYSTEM — Phase 1
 *
 *  /confess  — Anonymous confessions
 *  /rep      — Karma / reputation system
 *  /profile  — Custom user profiles with bio, badges, stats
 *  /level    — XP & level leaderboard
 *  /daily    — Daily XP claim
 * ╚══════════════════════════════════════════════════════════════╝
 */

const {
  SlashCommandBuilder, EmbedBuilder,
  PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { Profile, Confession, Guild, Member } = require('../../storage/schemas');
const crypto = require('crypto');
const { fetchMember } = require('../../core/guildHelpers');

// ── XP thresholds per level ────────────────────────────────────
function xpForLevel(level) { return Math.floor(100 * Math.pow(level, 1.5)); }
function levelFromXp(xp) {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level++;
  return level;
}

// ── Badge definitions ──────────────────────────────────────────
const BADGE_DEFS = {
  early_member:   { name: 'Early Member',   emoji: '🌟' },
  top_chatter:    { name: 'Top Chatter',    emoji: '💬' },
  vc_addict:      { name: 'VC Addict',      emoji: '🎙️' },
  trusted:        { name: 'Trusted',        emoji: '🛡️' },
  level_10:       { name: 'Level 10',       emoji: '🔥' },
  level_25:       { name: 'Level 25',       emoji: '💎' },
  level_50:       { name: 'Legend',         emoji: '👑' },
  rep_king:       { name: 'Rep King',       emoji: '⭐' },
};

// ─────────────────────────────────────────────────────────────
//  CONFESS COMMAND
// ─────────────────────────────────────────────────────────────
const confessCmd = {
  data: new SlashCommandBuilder()
    .setName('confess')
    .setDescription('🤫 Send an anonymous confession to the confessions channel')
    .addStringOption(o => o.setName('message').setDescription('Your anonymous confession').setRequired(true).setMaxLength(1000)),

  async execute(interaction, client) {
    const content = interaction.options.getString('message');
    const gId     = interaction.guild.id;
    const gCfg    = await Guild.findOne({ guildId: gId });

    // Find confessions channel
    const confCh = gCfg?.confessionsChannelId
      ? interaction.guild.channels.cache.get(gCfg.confessionsChannelId)
      : interaction.guild.channels.cache.find(c => c.name === 'confessions' || c.name === '🤫-confessions');

    if (!confCh)
      return interaction.reply({ content: '❌ No confessions channel found! Ask an admin to set one with `/auto confessions` or `/setup`.', flags: 64 });

    // Hash the author ID for anonymous tracking (mods can decode with user ID if needed)
    const authorHash = crypto.createHmac('sha256', process.env.CONFESSION_SECRET || 'godbot_secret')
      .update(interaction.user.id).digest('hex').slice(0, 12);

    // Save to DB
    const doc = await Confession.create({ guildId: gId, authorHash, content });

    // Build confession number from count
    const count = await Confession.countDocuments({ guildId: gId });

    // Post to confessions channel
    const embed = new EmbedBuilder()
      .setColor('#9b6cff')
      .setTitle(`🤫 Anonymous Confession #${count}`)
      .setDescription(`> ${content}`)
      .setFooter({ text: `Use /report if this violates rules • ID: ${doc._id.toString().slice(-6)}` })
      .setTimestamp();

    const msg = await confCh.send({ embeds: [embed] }).catch(() => null);

    // Add reaction buttons
    if (msg) {
      await msg.react('❤️').catch(() => {});
      await msg.react('😮').catch(() => {});
      await Confession.findByIdAndUpdate(doc._id, { messageId: msg.id });
    }

    return interaction.reply({ content: '✅ Your confession was posted **anonymously**. Nobody knows it was you 🤫', flags: 64 });
  },
};

// ─────────────────────────────────────────────────────────────
//  REPUTATION (KARMA) COMMAND
// ─────────────────────────────────────────────────────────────
const repCmd = {
  data: new SlashCommandBuilder()
    .setName('rep')
    .setDescription('⭐ Reputation system')

    .addSubcommand(s => s.setName('give')
      .setDescription('⭐ Give rep to a user (once per 24h)')
      .addUserOption(o => o.setName('user').setDescription('Who to rep').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Why? (optional)')))

    .addSubcommand(s => s.setName('check')
      .setDescription('📊 Check a user\'s reputation')
      .addUserOption(o => o.setName('user').setDescription('Target (blank = you)')))

    .addSubcommand(s => s.setName('top')
      .setDescription('🏆 Top reputation leaderboard')),

  async execute(interaction, client) {
    const sub  = interaction.options.getSubcommand();
    const gId  = interaction.guild.id;
    const uId  = interaction.user.id;

    // ── Give Rep ──
    if (sub === 'give') {
      const target = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'No reason given';

      if (target.id === uId)
        return interaction.reply({ content: '❌ You can\'t rep yourself lol 😂', flags: 64 });
      if (target.bot)
        return interaction.reply({ content: '❌ Bots don\'t need rep!', flags: 64 });

      // 24h cooldown check
      const myProfile = await Profile.findOne({ userId: uId, guildId: gId });
      if (myProfile?.lastRepGiven) {
        const diff = Date.now() - new Date(myProfile.lastRepGiven).getTime();
        if (diff < 86400000) {
          const left = Math.ceil((86400000 - diff) / 3600000);
          return interaction.reply({ content: `⏳ You already gave rep today. Come back in **${left} hour${left !== 1 ? 's' : ''}**.`, flags: 64 });
        }
      }

      // Give rep
      const targetProfile = await Profile.findOneAndUpdate(
        { userId: target.id, guildId: gId },
        { $inc: { rep: 1 } },
        { upsert: true, new: true }
      );

      await Profile.findOneAndUpdate(
        { userId: uId, guildId: gId },
        { lastRepGiven: new Date() },
        { upsert: true }
      );

      // Check for rep_king badge
      if (targetProfile.rep >= 50) await _awardBadge(target.id, gId, 'rep_king');

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#FEE75C')
        .setDescription(`⭐ **${interaction.user.username}** gave rep to **${target.username}**!\nReason: *${reason}*\n\n**${target.username}** now has **${targetProfile.rep} rep** ⭐`)
        .setTimestamp()
      ]});
    }

    // ── Check Rep ──
    if (sub === 'check') {
      const target = interaction.options.getUser('user') || interaction.user;
      const p = await Profile.findOne({ userId: target.id, guildId: gId }) || { rep: 0, level: 1, xp: 0 };
      const m = await Member.findOne({ userId: target.id, guildId: gId }) || {};

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#FEE75C')
        .setTitle(`⭐ ${target.username}'s Reputation`)
        .addFields(
          { name: '⭐ Rep',          value: `${p.rep || 0}`,           inline: true },
          { name: '🔥 Level',        value: `${p.level || 1}`,          inline: true },
          { name: '✉️ Messages',     value: `${m.messageCount || 0}`,   inline: true },
          { name: '🎙️ VC Minutes',   value: `${m.voiceMinutes || 0}`,   inline: true },
        ).setThumbnail(target.displayAvatarURL())
        .setTimestamp()
      ]});
    }

    // ── Leaderboard ──
    if (sub === 'top') {
      const top = await Profile.find({ guildId: gId, rep: { $gt: 0 } }).sort({ rep: -1 }).limit(10);
      const lines = top.map((p, i) => {
        const medal = ['🥇','🥈','🥉'][i] || `**${i+1}.**`;
        return `${medal} <@${p.userId}> — **${p.rep} ⭐**`;
      });

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#FEE75C')
        .setTitle('🏆 Reputation Leaderboard')
        .setDescription(lines.join('\n') || 'No rep given yet!')
        .setTimestamp()
      ]});
    }
  },
};

// ─────────────────────────────────────────────────────────────
//  PROFILE COMMAND
// ─────────────────────────────────────────────────────────────
const profileCmd = {
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('👤 Custom user profiles')

    .addSubcommand(s => s.setName('view')
      .setDescription('👤 View a profile')
      .addUserOption(o => o.setName('user').setDescription('Whose profile? (blank = yours)')))

    .addSubcommand(s => s.setName('bio')
      .setDescription('✏️ Set your bio')
      .addStringOption(o => o.setName('text').setDescription('Your bio (max 150 chars)').setRequired(true).setMaxLength(150)))

    .addSubcommand(s => s.setName('color')
      .setDescription('🎨 Set your profile embed color')
      .addStringOption(o => o.setName('hex').setDescription('Hex color e.g. #ff5733').setRequired(true)))

    .addSubcommand(s => s.setName('badges')
      .setDescription('🏅 View all earnable badges')),

  async execute(interaction, client) {
    const sub  = interaction.options.getSubcommand();
    const gId  = interaction.guild.id;
    const uId  = interaction.user.id;

    // ── View ──
    if (sub === 'view') {
      const target = interaction.options.getUser('user') || interaction.user;
      const tmember = await fetchMember(interaction.guild, target.id);
      const p = await Profile.findOne({ userId: target.id, guildId: gId }) || {};
      const m = await Member.findOne({ userId: target.id, guildId: gId }) || {};

      const level    = p.level || levelFromXp(p.xp || 0);
      const xp       = p.xp || 0;
      const nextXp   = Math.max(1, xpForLevel(level + 1));
      const barFill  = Math.max(0, Math.min(10, Math.round((xp / nextXp) * 10)));
      const bar      = '█'.repeat(barFill) + '░'.repeat(10 - barFill);
      const badges   = p.badges?.length ? p.badges.map(b => b.emoji).join(' ') : '—';
      const roles    = tmember?.roles?.cache ? tmember.roles.cache.filter(r => r.id !== gId).sort((a,b) => b.position - a.position).map(r => r.toString()).slice(0, 5).join(' ') || 'None' : 'None';

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor(p.color || '#5865F2')
        .setTitle(`👤 ${target.username}'s Profile`)
        .setThumbnail(target.displayAvatarURL({ size: 256 }))
        .addFields(
          { name: '📝 Bio',          value: p.bio || '*No bio set. Use `/profile bio`*' },
          { name: '🔥 Level',        value: `**${level}** • ${xp}/${nextXp} XP\n\`[${bar}]\``, inline: true },
          { name: '⭐ Rep',          value: `${p.rep || 0}`,     inline: true },
          { name: '✉️ Messages',     value: `${m.messageCount || 0}`, inline: true },
          { name: '🎙️ VC Minutes',   value: `${m.voiceMinutes || 0}`, inline: true },
          { name: '🛡️ Trust Score',  value: `${m.trustScore || 50}/100`, inline: true },
          { name: '🏅 Badges',       value: badges },
          { name: '🎭 Roles',        value: roles.slice(0, 500) },
        )
        .setFooter({ text: `Member since` }).setTimestamp(tmember?.joinedAt || new Date())
      ]});
    }

    // ── Bio ──
    if (sub === 'bio') {
      const text = interaction.options.getString('text');
      await Profile.findOneAndUpdate({ userId: uId, guildId: gId }, { bio: text }, { upsert: true });
      return interaction.reply({ content: `✅ Bio updated!`, flags: 64 });
    }

    // ── Color ──
    if (sub === 'color') {
      const hex = interaction.options.getString('hex');
      if (!/^#[0-9A-Fa-f]{6}$/.test(hex))
        return interaction.reply({ content: '❌ Invalid hex color. Use format: `#ff5733`', flags: 64 });
      await Profile.findOneAndUpdate({ userId: uId, guildId: gId }, { color: hex }, { upsert: true });
      return interaction.reply({ embeds: [new EmbedBuilder().setColor(hex).setDescription(`✅ Profile color set to **${hex}**!`)], flags: 64 });
    }

    // ── Badges ──
    if (sub === 'badges') {
      const p = await Profile.findOne({ userId: uId, guildId: gId }) || { badges: [] };
      const earned = new Set(p.badges?.map(b => b.name) || []);

      const lines = Object.values(BADGE_DEFS).map(b =>
        `${b.emoji} **${b.name}** — ${earned.has(b.name) ? '✅ Earned' : '🔒 Locked'}`
      );

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle('🏅 All Badges')
        .setDescription(lines.join('\n'))
        .setFooter({ text: 'Badges are earned automatically as you participate!' })
        .setTimestamp()
      ], flags: 64 });
    }
  },
};

// ─────────────────────────────────────────────────────────────
//  LEVEL COMMAND
// ─────────────────────────────────────────────────────────────
const levelCmd = {
  data: new SlashCommandBuilder()
    .setName('level')
    .setDescription('🔥 XP & level system')

    .addSubcommand(s => s.setName('rank')
      .setDescription('📊 View your rank card')
      .addUserOption(o => o.setName('user').setDescription('Target (blank = you)')))

    .addSubcommand(s => s.setName('top')
      .setDescription('🏆 Level leaderboard')),

  async execute(interaction, client) {
    const sub = interaction.options.getSubcommand();
    const gId = interaction.guild.id;

    if (sub === 'rank') {
      const target = interaction.options.getUser('user') || interaction.user;
      const p = await Profile.findOne({ userId: target.id, guildId: gId }) || { xp: 0, level: 1 };
      const level  = levelFromXp(p.xp || 0);
      const xp     = p.xp || 0;
      const nextXp = Math.max(1, xpForLevel(level + 1));
      const barFill = Math.max(0, Math.min(15, Math.round((xp / nextXp) * 15)));
      const bar    = '█'.repeat(barFill) + '░'.repeat(15 - barFill);

      // Rank position
      const rank = await Profile.countDocuments({ guildId: gId, xp: { $gt: xp } }) + 1;

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor(p.color || '#5865F2')
        .setTitle(`🔥 ${target.username}'s Rank`)
        .setThumbnail(target.displayAvatarURL())
        .addFields(
          { name: '🔥 Level',   value: `**${level}**`, inline: true },
          { name: '📊 XP',      value: `${xp} / ${nextXp}`, inline: true },
          { name: '🏆 Rank',    value: `#${rank}`, inline: true },
        )
        .setDescription(`\`[${bar}]\` **${Math.round((xp/nextXp)*100)}%**`)
        .setTimestamp()
      ]});
    }

    if (sub === 'top') {
      const top = await Profile.find({ guildId: gId }).sort({ xp: -1 }).limit(10);
      const lines = top.map((p, i) => {
        const medal = ['🥇','🥈','🥉'][i] || `**${i+1}.**`;
        const lv = levelFromXp(p.xp || 0);
        return `${medal} <@${p.userId}> — Lv.**${lv}** • **${p.xp || 0} XP**`;
      });

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle('🏆 XP Leaderboard')
        .setDescription(lines.join('\n') || 'No XP earned yet!')
        .setTimestamp()
      ]});
    }
  },
};

// ─────────────────────────────────────────────────────────────
//  DAILY XP COMMAND
// ─────────────────────────────────────────────────────────────
const dailyCmd = {
  data: new SlashCommandBuilder()
    .setName('daily')
    .setDescription('🎁 Claim your daily XP bonus (once per 24h)'),

  async execute(interaction, client) {
    const gId = interaction.guild.id;
    const uId = interaction.user.id;

    const p = await Profile.findOne({ userId: uId, guildId: gId });

    // Check 24h cooldown
    if (p?.lastDaily) {
      const diff = Date.now() - new Date(p.lastDaily).getTime();
      if (diff < 86400000) {
        const left = Math.ceil((86400000 - diff) / 3600000);
        return interaction.reply({
          content: `⏳ You already claimed your daily reward today! Come back in **${left} hour${left !== 1 ? 's' : ''}**.`,
          flags: 64,
        });
      }
    }

    const XP_REWARD = 50 + Math.floor(Math.random() * 50); // 50-100 XP
    const updated = await Profile.findOneAndUpdate(
      { userId: uId, guildId: gId },
      { $inc: { xp: XP_REWARD }, $set: { lastDaily: new Date() } },
      { upsert: true, new: true }
    );

    const newLevel = levelFromXp(updated.xp);
    const oldLevel = levelFromXp(updated.xp - XP_REWARD);
    const levelUp  = newLevel > oldLevel;

    // Update level field
    if (levelUp) {
      await Profile.findOneAndUpdate({ userId: uId, guildId: gId }, { level: newLevel });
      if (newLevel === 10) await _awardBadge(uId, gId, 'level_10');
      if (newLevel === 25) await _awardBadge(uId, gId, 'level_25');
      if (newLevel === 50) await _awardBadge(uId, gId, 'level_50');
    }

    return interaction.reply({ embeds: [new EmbedBuilder()
      .setColor(levelUp ? '#57F287' : '#5865F2')
      .setTitle(levelUp ? `🎉 LEVEL UP! You're now Level ${newLevel}!` : '🎁 Daily XP Claimed!')
      .setDescription(`You got **+${XP_REWARD} XP**!\nTotal: **${updated.xp} XP** • Level **${newLevel}**`)
      .setFooter({ text: 'Come back in 24h for more!' })
      .setTimestamp()
    ]});
  },
};

// ─────────────────────────────────────────────────────────────
//  BADGE HELPER
// ─────────────────────────────────────────────────────────────
async function _awardBadge(userId, guildId, badgeKey) {
  const def = BADGE_DEFS[badgeKey];
  if (!def) return;
  await Profile.findOneAndUpdate(
    { userId, guildId, 'badges.name': { $ne: def.name } },
    { $push: { badges: { name: def.name, emoji: def.emoji, earnedAt: new Date() } } },
    { upsert: false }
  ).catch(() => {});
}

// ─────────────────────────────────────────────────────────────
//  XP GAIN ON MESSAGE (called from messageCreate)
// ─────────────────────────────────────────────────────────────
const xpCooldown = new Map(); // userId → last xp timestamp

async function grantMessageXP(userId, guildId, guild) {
  const key = `${guildId}:${userId}`;
  const now = Date.now();
  if (xpCooldown.has(key) && now - xpCooldown.get(key) < 60000) return; // 1 min cooldown
  xpCooldown.set(key, now);

  const XP = 5 + Math.floor(Math.random() * 10); // 5-15 XP per message
  const updated = await Profile.findOneAndUpdate(
    { userId, guildId },
    { $inc: { xp: XP } },
    { upsert: true, new: true }
  ).catch(() => null);

  if (!updated) return;

  const newLevel = levelFromXp(updated.xp);
  const oldLevel = levelFromXp(updated.xp - XP);

  if (newLevel > oldLevel) {
    // Update level
    await Profile.findOneAndUpdate({ userId, guildId }, { level: newLevel });

    // Award level badges
    if (newLevel === 10) await _awardBadge(userId, guildId, 'level_10');
    if (newLevel === 25) await _awardBadge(userId, guildId, 'level_25');
    if (newLevel === 50) await _awardBadge(userId, guildId, 'level_50');

    // Announce level up
    const ch = guild?.channels.cache.find(c => c.name === 'level-up' || c.name === 'bot-spam' || c.name === 'general');
    if (ch) {
      ch.send({ embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setDescription(`🎉 <@${userId}> leveled up to **Level ${newLevel}**! 🔥`)
        .setTimestamp()
      ]}).catch(() => {});
    }
  }
}

// ─────────────────────────────────────────────────────────────
//  VC XP REWARD (called when user leaves VC)
// ─────────────────────────────────────────────────────────────
async function grantVCXP(userId, guildId, minutesInVC) {
  if (minutesInVC < 1) return;
  const XP = minutesInVC * 3; // 3 XP per minute in VC
  const updated = await Profile.findOneAndUpdate(
    { userId, guildId },
    { $inc: { xp: XP, vcXp: XP } },
    { upsert: true, new: true }
  ).catch(() => null);

  if (!updated) return;

  // VC Addict badge: 60+ VC XP
  if (updated.vcXp >= 60) await _awardBadge(userId, guildId, 'vc_addict');
}

module.exports = { confessCmd, repCmd, profileCmd, levelCmd, dailyCmd, grantMessageXP, grantVCXP, _awardBadge };
