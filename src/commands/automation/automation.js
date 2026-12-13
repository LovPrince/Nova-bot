/**
 * ╔══════════════════════════════════════════════════════════════╗
 *  ⚙️ AUTOMATION SYSTEM — Phase 3
 *
 *  /setup   — One-command full server setup
 *  /giveaway — Host, end, reroll giveaways
 *  /poll     — Create polls with multiple options
 *  /temprole — Grant a role for a limited time
 *  /auto     — Configure captcha, ghost ping, confessions channel
 * ╚══════════════════════════════════════════════════════════════╝
 */

const {
  SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits,
  ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  OverwriteType,
} = require('discord.js');
const { Guild, Giveaway, Poll, TempPerm } = require('../../storage/schemas');
const { fetchMember } = require('../../core/guildHelpers');

// ─────────────────────────────────────────────────────────────
//  /setup — One Command Full Server Setup
// ─────────────────────────────────────────────────────────────
const setupCmd = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('⚡ One-command full server setup — creates channels, roles, and configures the bot')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction, client) {
    await interaction.deferReply();
    const guild = interaction.guild;
    const gId   = guild.id;
    const log   = [];

    const tick  = (msg) => { log.push(`✅ ${msg}`); };
    const warn  = (msg) => { log.push(`⚠️ ${msg}`); };

    // ── Helper: create role if not exists ──
    async function ensureRole(name, color, perms = []) {
      const existing = guild.roles.cache.find(r => r.name === name);
      if (existing) { warn(`Role \`${name}\` already exists`); return existing; }
      const role = await guild.roles.create({ name, color, permissions: perms, reason: '⚡ Guardian Angel Setup' }).catch(() => null);
      if (role) tick(`Created role: **${name}**`);
      return role;
    }

    // ── Helper: create category if not exists ──
    async function ensureCategory(name) {
      const existing = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name === name);
      if (existing) return existing;
      return guild.channels.create({ name, type: ChannelType.GuildCategory, reason: '⚡ Guardian Angel Setup' }).catch(() => null);
    }

    // ── Helper: create channel if not exists ──
    async function ensureChannel(name, type, parent, overwrites = []) {
      const existing = guild.channels.cache.find(c => c.name === name && c.type === type);
      if (existing) { warn(`Channel \`#${name}\` already exists`); return existing; }
      const ch = await guild.channels.create({
        name, type, parent: parent?.id,
        permissionOverwrites: overwrites,
        reason: '⚡ Guardian Angel Setup',
      }).catch(() => null);
      if (ch) tick(`Created channel: **#${name}**`);
      return ch;
    }

    try {
      // ── 1. Create Roles ──────────────────────────────────────
      const everyone   = guild.roles.everyone;
      const adminRole  = await ensureRole('Admin',       '#ED4245', [PermissionFlagsBits.Administrator]);
      const modRole    = await ensureRole('Moderator',   '#FEE75C', [PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.ManageMessages]);
      const memberRole = await ensureRole('Member',      '#57F287');
      const muteRole   = await ensureRole('Muted',       '#2f3136');
      const unverRole  = await ensureRole('Unverified',  '#99aab5');
      const quarRole   = await ensureRole('Quarantined', '#ff0000');

      // ── 2. Create Categories & Channels ─────────────────────
      const infoCategory    = await ensureCategory('📋 INFO');
      const generalCategory = await ensureCategory('💬 GENERAL');
      const secCategory     = await ensureCategory('🛡️ MODERATION');
      const botCategory     = await ensureCategory('🤖 BOT');

      // Info channels
      const rulesCh   = await ensureChannel('rules',         ChannelType.GuildText, infoCategory);
      const announceCh= await ensureChannel('announcements', ChannelType.GuildText, infoCategory);
      const roleCh    = await ensureChannel('roles',         ChannelType.GuildText, infoCategory);

      // General channels
      const generalCh = await ensureChannel('general',      ChannelType.GuildText, generalCategory);
      const confCh    = await ensureChannel('confessions',   ChannelType.GuildText, generalCategory);
      const levelUpCh = await ensureChannel('level-up',     ChannelType.GuildText, generalCategory);
      const mediaChH  = await ensureChannel('media',        ChannelType.GuildText, generalCategory);

      // Moderation channels (hidden from everyone)
      const modLogsOverwrites = [
        { id: everyone.id,  deny: [PermissionFlagsBits.ViewChannel] },
        modRole  ? { id: modRole.id,  allow: [PermissionFlagsBits.ViewChannel] } : null,
        adminRole? { id: adminRole.id,allow: [PermissionFlagsBits.ViewChannel] } : null,
      ].filter(Boolean);

      const modLogsCh   = await ensureChannel('mod-logs',      ChannelType.GuildText, secCategory, modLogsOverwrites);
      const secLogsCh   = await ensureChannel('security-logs', ChannelType.GuildText, secCategory, modLogsOverwrites);
      const verifyChH   = await ensureChannel('verify',        ChannelType.GuildText, secCategory);

      // Bot channels
      const botCmdsCh   = await ensureChannel('bot-commands', ChannelType.GuildText, botCategory);
      const aiChatCh    = await ensureChannel('ai-chat',      ChannelType.GuildText, botCategory);

      // Voice channels
      const generalVC   = await ensureChannel('General',      ChannelType.GuildVoice, generalCategory);
      const musicVC     = await ensureChannel('Music',        ChannelType.GuildVoice, generalCategory);
      const quarVC      = await ensureChannel('🔒 Quarantine',ChannelType.GuildVoice, secCategory, [
        { id: everyone.id, deny: [PermissionFlagsBits.Connect] },
      ]);

      // ── 3. Update Guild Config ───────────────────────────────
      const update = {
        logChannel:           'mod-logs',
        alertChannel:         'security-logs',
        confessionsChannelId: confCh?.id,
        aiChatChannelId:      aiChatCh?.id,
        quarantineRoleId:     quarRole?.id,
        quarantineVCId:       quarVC?.id,
        'captcha.enabled':    true,
        'captcha.pendingRoleId': unverRole?.id,
        'captcha.memberRoleId':  memberRole?.id,
        'captcha.verifyChannel': 'verify',
        'antiRaid.enabled':   true,
        'antiNuke.enabled':   true,
        'automod.enabled':    true,
        ghostPingDetection:   true,
      };

      await Guild.findOneAndUpdate({ guildId: gId }, update, { upsert: true });
      const { invalidateGuildConfig } = require('../../core/cache');
      invalidateGuildConfig(gId);
      tick('Bot configured — all systems activated!');

      // ── 4. Summary ──────────────────────────────────────────
      const embed = new EmbedBuilder()
        .setColor('#57F287')
        .setTitle('⚡ Server Setup Complete!')
        .setDescription(log.join('\n'))
        .addFields({ name: '🔥 Next Steps', value: '1. Assign yourself the **Admin** role\n2. Test `/ai status` to check AI\n3. Use `/sec status` to verify security\n4. Customize with `/am`, `/sec`, `/auto`' })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });

    } catch (err) {
      console.error('[Setup] Error:', err);
      return interaction.editReply(`❌ Setup failed mid-way: ${err.message}\n\nPartial setup done:\n${log.join('\n')}`);
    }
  },
};

// ─────────────────────────────────────────────────────────────
//  /giveaway
// ─────────────────────────────────────────────────────────────
const giveawayCmd = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('🎉 Giveaway system')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)

    .addSubcommand(s => s.setName('start')
      .setDescription('🎉 Start a giveaway')
      .addStringOption(o => o.setName('prize').setDescription('What are you giving away?').setRequired(true))
      .addIntegerOption(o => o.setName('minutes').setDescription('Duration in minutes').setRequired(true).setMinValue(1).setMaxValue(10080))
      .addIntegerOption(o => o.setName('winners').setDescription('Number of winners (default 1)').setMinValue(1).setMaxValue(20))
      .addChannelOption(o => o.setName('channel').setDescription('Channel to post in (default: current)')))

    .addSubcommand(s => s.setName('end')
      .setDescription('🏁 End a giveaway early')
      .addStringOption(o => o.setName('id').setDescription('Giveaway message ID').setRequired(true)))

    .addSubcommand(s => s.setName('reroll')
      .setDescription('🔄 Reroll winners for an ended giveaway')
      .addStringOption(o => o.setName('id').setDescription('Giveaway message ID').setRequired(true))),

  async execute(interaction, client) {
    const sub = interaction.options.getSubcommand();
    const gId = interaction.guild.id;

    // ── Start ──
    if (sub === 'start') {
      await interaction.deferReply({ flags: 64 });

      const prize     = interaction.options.getString('prize');
      const minutes   = interaction.options.getInteger('minutes');
      const winCount  = interaction.options.getInteger('winners') || 1;
      const ch        = interaction.options.getChannel('channel') || interaction.channel;
      const endsAt    = new Date(Date.now() + minutes * 60 * 1000);

      const embed = new EmbedBuilder()
        .setColor('#FEE75C')
        .setTitle(`🎉 GIVEAWAY — ${prize}`)
        .setDescription(`Click the button below to enter!\n\n🏆 **Winners:** ${winCount}\n⏰ **Ends:** <t:${Math.floor(endsAt.getTime()/1000)}:R>\n👤 **Hosted by:** ${interaction.user}`)
        .setFooter({ text: `Entries: 0` })
        .setTimestamp(endsAt);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('giveaway:enter').setLabel('🎉 Enter').setStyle(ButtonStyle.Success)
      );

      const msg = await ch.send({ embeds: [embed], components: [row] });

      const doc = await Giveaway.create({
        guildId: gId, channelId: ch.id, messageId: msg.id,
        hostId: interaction.user.id, prize, winnerCount: winCount,
        endsAt, entries: [],
      });

      // Auto-end timer
      setTimeout(async () => {
        await endGiveaway(doc._id.toString(), interaction.guild, client);
      }, minutes * 60 * 1000);

      return interaction.editReply(`✅ Giveaway started in <#${ch.id}>! Prize: **${prize}**`);
    }

    // ── End ──
    if (sub === 'end') {
      await interaction.deferReply({ flags: 64 });
      const msgId = interaction.options.getString('id');
      const doc   = await Giveaway.findOne({ messageId: msgId, guildId: gId });
      if (!doc) return interaction.editReply('❌ Giveaway not found.');
      await endGiveaway(doc._id.toString(), interaction.guild, client);
      return interaction.editReply('✅ Giveaway ended!');
    }

    // ── Reroll ──
    if (sub === 'reroll') {
      await interaction.deferReply({ flags: 64 });
      const msgId = interaction.options.getString('id');
      const doc   = await Giveaway.findOne({ messageId: msgId, guildId: gId, ended: true });
      if (!doc || !doc.entries.length) return interaction.editReply('❌ No entries to reroll.');
      const winners = pickWinners(doc.entries, doc.winnerCount);
      const ch = interaction.guild.channels.cache.get(doc.channelId);
      if (ch) ch.send(`🔄 **Reroll!** New winner${winners.length > 1 ? 's' : ''}: ${winners.map(id => `<@${id}>`).join(', ')} 🎉`);
      return interaction.editReply(`✅ Rerolled! New winners: ${winners.map(id => `<@${id}>`).join(', ')}`);
    }
  },
};

function pickWinners(entries, count) {
  const shuffled = [...entries].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, Math.min(count, shuffled.length));
}

async function endGiveaway(docId, guild, client) {
  const doc = await Giveaway.findById(docId);
  if (!doc || doc.ended) return;

  const winners = pickWinners(doc.entries, doc.winnerCount);
  await Giveaway.findByIdAndUpdate(docId, { ended: true, active: false, winners });

  const ch = guild.channels.cache.get(doc.channelId);
  if (!ch) return;

  // Update original message
  const msg = await ch.messages.fetch(doc.messageId).catch(() => null);
  if (msg) {
    const baseEmbed = msg.embeds?.[0] ? EmbedBuilder.from(msg.embeds[0]) : new EmbedBuilder();
    const embed = baseEmbed
      .setColor('#ED4245')
      .setTitle(`🎉 GIVEAWAY ENDED — ${doc.prize}`)
      .setDescription(winners.length
        ? `🏆 **Winner${winners.length > 1 ? 's' : ''}:** ${winners.map(id => `<@${id}>`).join(', ')}\n\nHosted by <@${doc.hostId}>`
        : '😔 No one entered the giveaway.');
    await msg.edit({ embeds: [embed], components: [] }).catch(() => {});
  }

  // Announce winners
  if (winners.length) {
    ch.send(`🎉 Congratulations ${winners.map(id => `<@${id}>`).join(', ')}! You won **${doc.prize}**!`).catch(() => {});
  } else {
    ch.send(`😔 The giveaway for **${doc.prize}** ended with no entries.`).catch(() => {});
  }
}

// Export endGiveaway for button handler
module.exports._endGiveaway = endGiveaway;

// ─────────────────────────────────────────────────────────────
//  /poll
// ─────────────────────────────────────────────────────────────
const pollCmd = {
  data: new SlashCommandBuilder()
    .setName('poll')
    .setDescription('📊 Create a poll')
    .addStringOption(o => o.setName('question').setDescription('Poll question').setRequired(true))
    .addStringOption(o => o.setName('option1').setDescription('Option 1').setRequired(true))
    .addStringOption(o => o.setName('option2').setDescription('Option 2').setRequired(true))
    .addStringOption(o => o.setName('option3').setDescription('Option 3'))
    .addStringOption(o => o.setName('option4').setDescription('Option 4'))
    .addIntegerOption(o => o.setName('minutes').setDescription('Auto-close after X minutes (optional)').setMinValue(1).setMaxValue(10080)),

  async execute(interaction, client) {
    await interaction.deferReply();

    const question = interaction.options.getString('question');
    const opts = [
      interaction.options.getString('option1'),
      interaction.options.getString('option2'),
      interaction.options.getString('option3'),
      interaction.options.getString('option4'),
    ].filter(Boolean);

    const minutes = interaction.options.getInteger('minutes');
    const endsAt  = minutes ? new Date(Date.now() + minutes * 60 * 1000) : null;
    const emojis  = ['1️⃣','2️⃣','3️⃣','4️⃣'];

    const embed = new EmbedBuilder()
      .setColor('#5865F2')
      .setTitle(`📊 ${question}`)
      .setDescription(opts.map((o, i) => `${emojis[i]} **${o}** — 0 votes`).join('\n'))
      .setFooter({ text: `Poll by ${interaction.user.username}${endsAt ? ` • Ends: ${endsAt.toLocaleString()}` : ''}` })
      .setTimestamp();

    const rows = [];
    const buttons = opts.map((o, i) =>
      new ButtonBuilder()
        .setCustomId(`poll:${i}:POLLID`)
        .setLabel(o.slice(0, 80))
        .setEmoji(emojis[i])
        .setStyle(ButtonStyle.Primary)
    );

    // Split into rows of 4
    for (let i = 0; i < buttons.length; i += 4) {
      rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 4)));
    }

    const msg = await interaction.editReply({ embeds: [embed], components: rows });

    const gId = interaction.guild.id;
    const doc = await Poll.create({
      guildId: gId, channelId: interaction.channel.id,
      messageId: msg.id, hostId: interaction.user.id,
      question, endsAt,
      options: opts.map(label => ({ label, votes: 0, voters: [] })),
    });

    // Fix button IDs to use real doc ID
    const fixedRows = [];
    const fixedButtons = opts.map((o, i) =>
      new ButtonBuilder()
        .setCustomId(`poll:${i}:${doc._id}`)
        .setLabel(o.slice(0, 80))
        .setEmoji(emojis[i])
        .setStyle(ButtonStyle.Primary)
    );
    for (let i = 0; i < fixedButtons.length; i += 4) {
      fixedRows.push(new ActionRowBuilder().addComponents(fixedButtons.slice(i, i + 4)));
    }
    await msg.edit({ components: fixedRows }).catch(() => {});

    // Auto-end timer
    if (endsAt) {
      setTimeout(async () => {
        await endPoll(doc._id.toString(), interaction.guild);
      }, minutes * 60 * 1000);
    }
  },
};

async function endPoll(docId, guild) {
  const doc = await Poll.findByIdAndUpdate(docId, { ended: true }, { new: true });
  if (!doc) return;
  const ch  = guild.channels.cache.get(doc.channelId);
  const msg = await ch?.messages.fetch(doc.messageId).catch(() => null);
  if (!msg) return;

  const emojis = ['1️⃣','2️⃣','3️⃣','4️⃣'];
  const sorted = [...doc.options].sort((a, b) => b.votes - a.votes);
  const winner = sorted[0];

  const baseEmbed = msg.embeds?.[0] ? EmbedBuilder.from(msg.embeds[0]) : new EmbedBuilder();
  const embed = baseEmbed
    .setTitle(`📊 [CLOSED] ${doc.question}`)
    .setColor('#57F287')
    .setDescription(doc.options.map((o, i) => `${emojis[i]} **${o.label}** — ${o.votes} vote${o.votes !== 1 ? 's' : ''}`).join('\n'))
    .setFooter({ text: winner ? `Winner: "${winner.label}" with ${winner.votes} votes` : 'Poll closed' });

  await msg.edit({ embeds: [embed], components: [] }).catch(() => {});
}

// ─────────────────────────────────────────────────────────────
//  /temprole
// ─────────────────────────────────────────────────────────────
const temproleCmd = {
  data: new SlashCommandBuilder()
    .setName('temprole')
    .setDescription('⏳ Temporary role system')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)

    .addSubcommand(s => s.setName('give')
      .setDescription('⏳ Give a user a role for a limited time')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to grant').setRequired(true))
      .addIntegerOption(o => o.setName('minutes').setDescription('Duration in minutes').setRequired(true).setMinValue(1).setMaxValue(40320))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))

    .addSubcommand(s => s.setName('list')
      .setDescription('📋 List active temporary roles in this server'))

    .addSubcommand(s => s.setName('revoke')
      .setDescription('❌ Revoke a temp role early')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to revoke').setRequired(true))),

  async execute(interaction, client) {
    const sub   = interaction.options.getSubcommand();
    const gId   = interaction.guild.id;

    if (sub === 'give') {
      const target   = interaction.options.getUser('user');
      const role     = interaction.options.getRole('role');
      const minutes  = interaction.options.getInteger('minutes');
      const reason   = interaction.options.getString('reason') || 'No reason';
      const member   = await fetchMember(interaction.guild, target.id);
      const expiresAt= new Date(Date.now() + minutes * 60 * 1000);

      if (!member) return interaction.reply({ content: '❌ User not in server.', flags: 64 });

      await member.roles.add(role, reason).catch(() => {});
      await TempPerm.create({ guildId: gId, userId: target.id, roleId: role.id, grantedBy: interaction.user.id, reason, expiresAt });

      // Auto-revoke timer
      setTimeout(async () => {
        const m = await fetchMember(interaction.guild, target.id);
        if (m) await m.roles.remove(role, '⏰ Temp role expired').catch(() => {});
        await TempPerm.findOneAndUpdate(
          { guildId: gId, userId: target.id, roleId: role.id, expired: false },
          { expired: true }
        );
      }, minutes * 60 * 1000);

      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setDescription(`⏳ Gave **${target.username}** the role **${role.name}** for **${minutes} minute${minutes !== 1 ? 's' : ''}**.\nExpires: <t:${Math.floor(expiresAt.getTime()/1000)}:R>`)
        .setTimestamp()
      ]});
    }

        if (sub === 'list') {
      const active = await TempPerm.find({ guildId: gId, expired: false, expiresAt: { $gt: new Date() } }).sort({ expiresAt: 1 }).limit(20);
      const lines  = active.map(p =>
        `<@${p.userId}> → <@&${p.roleId}> — expires <t:${Math.floor(p.expiresAt.getTime()/1000)}:R>`
      );
      return interaction.reply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle('⏳ Active Temporary Roles')
        .setDescription(lines.join('\n') || 'No active temp roles.')
        .setTimestamp()
      ], flags: 64 });
    }

    if (sub === 'revoke') {
      const target = interaction.options.getUser('user');
      const role   = interaction.options.getRole('role');
      const member = await fetchMember(interaction.guild, target.id);
      if (member) await member.roles.remove(role).catch(() => {});
      await TempPerm.findOneAndUpdate(
        { guildId: gId, userId: target.id, roleId: role.id, expired: false },
        { expired: true }
      );
      return interaction.reply({ content: `✅ Revoked **${role.name}** from **${target.username}**.`, flags: 64 });
    }
  },
};

// ─────────────────────────────────────────────────────────────
//  /auto — Automation Config
// ─────────────────────────────────────────────────────────────
const autoCmd = {
  data: new SlashCommandBuilder()
    .setName('auto')
    .setDescription('⚙️ Automation configuration')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)

    .addSubcommand(s => s.setName('captcha')
      .setDescription('🔐 Toggle captcha verification on join')
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true)))

    .addSubcommand(s => s.setName('ghostping')
      .setDescription('👻 Toggle ghost ping detection')
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true))
      .addBooleanOption(o => o.setName('autopunish').setDescription('Auto-warn the pinger?')))

    .addSubcommand(s => s.setName('confessions')
      .setDescription('🤫 Set the confessions channel')
      .addChannelOption(o => o.setName('channel').setDescription('Channel for confessions').setRequired(true)))

    .addSubcommand(s => s.setName('aichat')
      .setDescription('🤖 Set the AI chat channel (auto-replies like ChatGPT)')
      .addChannelOption(o => o.setName('channel').setDescription('Channel to use as AI chat (leave blank to disable)').setRequired(false)))

    .addSubcommand(s => s.setName('status')
      .setDescription('📊 View all automation settings')),

  async execute(interaction, client) {
    const sub = interaction.options.getSubcommand();
    const gId = interaction.guild.id;
    const { invalidateGuildConfig } = require('../../core/cache');

    if (sub === 'captcha') {
      const val = interaction.options.getBoolean('enabled');
      await Guild.findOneAndUpdate({ guildId: gId }, { 'captcha.enabled': val }, { upsert: true });
      invalidateGuildConfig(gId);
      return interaction.reply({ content: `${val ? '✅ Captcha verification **enabled**.' : '⚠️ Captcha **disabled**.'}`, flags: 64 });
    }

    if (sub === 'ghostping') {
      const val        = interaction.options.getBoolean('enabled');
      const autopunish = interaction.options.getBoolean('autopunish') ?? true;
      await Guild.findOneAndUpdate({ guildId: gId }, { ghostPingDetection: val, ghostPingAutoPunish: autopunish }, { upsert: true });
      invalidateGuildConfig(gId);
      return interaction.reply({ content: `${val ? `✅ Ghost ping detection **enabled**. Auto-punish: **${autopunish ? 'yes' : 'no'}**.` : '⚠️ Ghost ping detection **disabled**.'}`, flags: 64 });
    }

    if (sub === 'confessions') {
      const ch = interaction.options.getChannel('channel');
      await Guild.findOneAndUpdate({ guildId: gId }, { confessionsChannelId: ch.id }, { upsert: true });
      invalidateGuildConfig(gId);
      return interaction.reply({ content: `✅ Confessions channel set to <#${ch.id}>.`, flags: 64 });
    }

    if (sub === 'aichat') {
      const ch = interaction.options.getChannel('channel');
      if (ch) {
        await Guild.findOneAndUpdate({ guildId: gId }, { aiChatChannelId: ch.id }, { upsert: true });
        invalidateGuildConfig(gId);
        return interaction.reply({ content: `✅ AI chat channel set to <#${ch.id}>!\nI'll auto-reply to **every message** there like ChatGPT 🤖\n\n> Make sure you have \`GROQ_API_KEY\` set in your env vars!`, flags: 64 });
      } else {
        await Guild.findOneAndUpdate({ guildId: gId }, { aiChatChannelId: null }, { upsert: true });
        invalidateGuildConfig(gId);
        return interaction.reply({ content: '⚠️ AI chat channel **disabled**.', flags: 64 });
      }
    }

    if (sub === 'status') {
      const gCfg = await Guild.findOne({ guildId: gId }) || {};
      return interaction.reply({ flags: 64, embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle('⚙️ Automation Status')
        .addFields(
          { name: '🔐 Captcha',        value: gCfg.captcha?.enabled ? '✅ ON' : '🔴 OFF',           inline: true },
          { name: '👻 Ghost Ping',     value: gCfg.ghostPingDetection !== false ? '✅ ON' : '🔴 OFF', inline: true },
          { name: '👻 Auto-Punish',    value: gCfg.ghostPingAutoPunish !== false ? '✅ ON' : '🔴 OFF',inline: true },
          { name: '🤫 Confessions CH', value: gCfg.confessionsChannelId ? `<#${gCfg.confessionsChannelId}>` : '⚠️ Not set', inline: true },
          { name: '🤖 AI Chat CH',     value: gCfg.aiChatChannelId ? `<#${gCfg.aiChatChannelId}>` : '⚠️ Not set', inline: true },
        ).setTimestamp()
      ]});
    }
  },
};

async function handleGiveawayButton(interaction, client) {
  if (!interaction.customId.startsWith('giveaway:')) return false;

  const doc = await Giveaway.findOne({ messageId: interaction.message.id });
  if (!doc || doc.ended) {
    await interaction.reply({ content: '⏰ This giveaway has already ended!', flags: 64 });
    return true;
  }

  if (doc.entries.includes(interaction.user.id)) {
    await interaction.reply({ content: '✅ You\'re already entered! Good luck 🍀', flags: 64 });
    return true;
  }

  await Giveaway.findByIdAndUpdate(doc._id, { $push: { entries: interaction.user.id } });

  const newCount = doc.entries.length + 1;
  const baseEmbed = interaction.message.embeds?.[0]
    ? EmbedBuilder.from(interaction.message.embeds[0])
    : new EmbedBuilder().setTitle(`🎉 GIVEAWAY — ${doc.prize}`);
  const embed = baseEmbed.setFooter({ text: `Entries: ${newCount}` });
  await interaction.update({ embeds: [embed] }).catch(() => {});
  return true;
}

async function handlePollButton(interaction) {
  if (!interaction.customId.startsWith('poll:')) return false;

  const [, indexStr, docId] = interaction.customId.split(':');
  const index = parseInt(indexStr, 10);
  const doc   = await Poll.findById(docId).catch(() => null);

  if (!doc || doc.ended) {
    await interaction.reply({ content: '⏰ This poll has ended!', flags: 64 });
    return true;
  }

  if (Number.isNaN(index) || index < 0 || index >= doc.options.length) {
    await interaction.reply({ content: '❌ Invalid poll option.', flags: 64 });
    return true;
  }

  const alreadyVoted = doc.options.some(o => o.voters.includes(interaction.user.id));
  if (alreadyVoted) {
    await interaction.reply({ content: '✅ You already voted!', flags: 64 });
    return true;
  }

  await Poll.findByIdAndUpdate(docId, {
    $inc:  { [`options.${index}.votes`]: 1 },
    $push: { [`options.${index}.voters`]: interaction.user.id },
  });

  const updated = await Poll.findById(docId);
  if (!updated) return true;
  const emojis  = ['1️⃣','2️⃣','3️⃣','4️⃣'];
  const total   = updated.options.reduce((s, o) => s + o.votes, 0);

  const baseEmbed = interaction.message.embeds?.[0]
    ? EmbedBuilder.from(interaction.message.embeds[0])
    : new EmbedBuilder().setTitle(`📊 ${updated.question}`);
  const embed = baseEmbed
    .setDescription(updated.options.map((o, i) => {
      const pct = total ? Math.round((o.votes / total) * 100) : 0;
      const bar = '█'.repeat(Math.round(pct / 10)) + '░'.repeat(10 - Math.round(pct / 10));
      return `${emojis[i]} **${o.label}** — ${o.votes} vote${o.votes !== 1 ? 's' : ''} (${pct}%)\n\`[${bar}]\``;
    }).join('\n'));

  await interaction.update({ embeds: [embed] }).catch(() => {});
  return true;
}

module.exports = {
  setupCmd, giveawayCmd, pollCmd, temproleCmd, autoCmd,
  handleGiveawayButton, handlePollButton, endGiveaway, endPoll,
};
  
      

  
