/**
 * /backup — Take, restore, list backups
 * /timeline — Time Machine replay
 * /threat — Threat database
 */
const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { takeBackup, fullRestore, listBackups } = require('../../backup/backupEngine');
const { replayAttack, securityReport }          = require('../../intelligence/timeMachine');
const { getStats, reportUser }                  = require('../../identity/threatDatabase');

// ── /backup ───────────────────────────────────────────────────
const backupCmd = {
  data: new SlashCommandBuilder()
    .setName('bk')
    .setDescription('💾 Server backup & recovery')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => s.setName('take').setDescription('📸 Take a server snapshot now')
      .addStringOption(o => o.setName('label').setDescription('Backup label (optional)')))
    .addSubcommand(s => s.setName('restore').setDescription('🔄 Restore from latest backup'))
    .addSubcommand(s => s.setName('list').setDescription('📋 List recent backups')),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const sub = interaction.options.getSubcommand();

    if (sub === 'take') {
      const label = interaction.options.getString('label') || 'manual';
      await takeBackup(interaction.guild, label);
      return interaction.editReply(`✅ **Backup saved** (label: \`${label}\`). Channels, roles, and emojis snapshotted.`);
    }

    if (sub === 'restore') {
      await interaction.editReply('⏳ Restoring server... This may take a minute.');
      const r = await fullRestore(interaction.guild);
      return interaction.editReply(r.success
        ? `✅ Restored **${r.rolesRestored} roles** + **${r.channelsRestored} channels** from \`${r.label}\` (${new Date(r.backupDate).toLocaleDateString()})`
        : `❌ Restore failed: ${r.reason}`);
    }

    if (sub === 'list') {
      const backups = await listBackups(interaction.guild.id, 10);
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2').setTitle('💾 Backup History')
        .setDescription(backups.length
          ? backups.map((b,i) => `\`${i+1}.\` **${b.label}** — ${new Date(b.createdAt).toLocaleString()}`).join('\n')
          : 'No backups yet.')
        .setTimestamp()] });
    }
  },
};

// ── /timeline ─────────────────────────────────────────────────
const timelineCmd = {
  data: new SlashCommandBuilder()
    .setName('tl')
    .setDescription('⏱️ Time Machine — replay attack history')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => s.setName('replay').setDescription('Replay recent security events')
      .addStringOption(o => o.setName('type').setDescription('Event type filter (optional)')
        .addChoices(
          { name: 'All',            value: 'all'          },
          { name: 'Raids',          value: 'raid'       },
          { name: 'Nukes',          value: 'nuke'       },
          { name: 'Phishing',       value: 'phish'      },
          { name: 'Bans',           value: 'ban'        },
          { name: 'Honeypot',       value: 'honeypot_triggered' },
          { name: 'Predictive AI',  value: 'predictive_raid' },
          { name: 'High Risk Joins','value': 'high_risk_join' },
        ))
      .addIntegerOption(o => o.setName('limit').setDescription('Number of events (max 20)').setMinValue(1).setMaxValue(20)))
    .addSubcommand(s => s.setName('report').setDescription('📊 Full security report')
      .addIntegerOption(o => o.setName('days').setDescription('Days to cover (default 7)').setMinValue(1).setMaxValue(30))),

  async execute(interaction, client) {
    await interaction.deferReply();
    const sub = interaction.options.getSubcommand();

    if (sub === 'replay') {
      const rawType = interaction.options.getString('type');
      const type    = !rawType || rawType === 'all' ? null : rawType;
      const limit   = interaction.options.getInteger('limit') || 15;
      const { getTimeline } = require('../../intelligence/timeMachine');
      const events  = await getTimeline(interaction.guild.id, limit, type, client);
      if (!events.length) {
        return interaction.editReply('❌ No events found for that type.');
      }
      const ICONS = {
        ban: '🔨', kick: '👢', channel_delete: '💥', channel_create: '📁',
        role_delete: '🗑️', role_update: '✏️', raid: '🚨',
        nuke: '💣', phish: '🎣', spam: '📢',
        predictive_raid: '🔮', shadowban: '👻', honeypot: '🍯',
        vc_mute: '🔇', vc_drag: '🔀', vc_kick: '👢',
      };
      const lines = events.map((e, i) => {
        const icon   = ICONS[e.type] || '📋';
        const ts     = Math.floor(new Date(e.timestamp).getTime() / 1000);
        const who    = e.snapshot?.executorTag || 'Unknown';
        const target = e.snapshot?.targetTag || e.snapshot?.channelName || '';
        return `\`${String(i + 1).padStart(2, '0')}\` ${icon} <t:${ts}:T> **${e.type}** by \`${who}\`${target ? ` → \`${target}\`` : ''}`;
      });
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle(`⏱️ Time Machine — ${type || 'All Events'}`)
        .setDescription(lines.join('\n').slice(0, 4096))
        .setFooter({ text: `Last ${events.length} events | 🤖 Time Machine v1` })
        .setTimestamp()] });
    }

    if (sub === 'report') {
      const days  = interaction.options.getInteger('days') || 7;
      const embed = await securityReport(interaction.guild, days);
      return interaction.editReply({ embeds: [embed] });
    }
  },
};

// ── /threat ───────────────────────────────────────────────────
const threatCmd = {
  data: new SlashCommandBuilder()
    .setName('th')
    .setDescription('☠️ Global threat database')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => s.setName('stats').setDescription('📊 Threat database statistics'))
    .addSubcommand(s => s.setName('report').setDescription('🚨 Report a user to the threat DB')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('type').setDescription('Threat type').setRequired(true)
        .addChoices(
          { name: 'Raider',  value: 'raider'  },
          { name: 'Scammer', value: 'scammer' },
          { name: 'Phisher', value: 'phisher' },
          { name: 'Nuker',   value: 'nuker'   },
          { name: 'Spammer', value: 'spammer' },
        ))
      .addStringOption(o => o.setName('reason').setDescription('Reason for report').setRequired(true))),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const sub = interaction.options.getSubcommand();

    if (sub === 'stats') {
      const d = await getStats();
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#ED4245').setTitle('☠️ Global Threat Database')
        .addFields(
          { name: 'Total Threats',    value: `${d.total}`,     inline:true },
          { name: 'Confirmed',        value: `${d.confirmed}`, inline:true },
          { name: 'Unconfirmed',      value: `${d.unconfirmed}`,inline:true },
          { name: 'Last Sync',        value: d.lastSync ? `<t:${Math.floor(new Date(d.lastSync).getTime()/1000)}:R>` : 'Never' },
          { name: 'By Type',          value: d.byType?.map(t => `${t._id}: **${t.count}**`).join('\n') || 'None' },
        ).setTimestamp()] });
    }

    if (sub === 'report') {
      const target = interaction.options.getUser('user');
      const type   = interaction.options.getString('type');
      const reason = interaction.options.getString('reason');
      await reportUser(target.id, target.tag, type, reason, interaction.guild.id);
      return interaction.editReply(`✅ **${target.tag}** reported to threat database as **${type}**. Will be reviewed.`);
    }
  },
};

// ── /automod ──────────────────────────────────────────────────
const automodCmd = {
  data: new SlashCommandBuilder()
    .setName('am')
    .setDescription('🤖 AutoMod configuration')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => s.setName('toggle').setDescription('Toggle an automod module')
      .addStringOption(o => o.setName('module').setDescription('Module').setRequired(true)
        .addChoices(
          { name: 'All AutoMod',   value: 'enabled'     },
          { name: 'Anti-Spam',     value: 'antiSpam'    },
          { name: 'Anti-Links',    value: 'antiLinks'   },
          { name: 'Anti-Phishing', value: 'antiPhish'   },
          { name: 'Anti-Caps',     value: 'antiCaps'    },
          { name: 'Anti-Mention',  value: 'antiMention' },
        ))
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true)))
    .addSubcommand(s => s.setName('badword').setDescription('Add/remove a bad word')
      .addStringOption(o => o.setName('word').setDescription('The word').setRequired(true))
      .addStringOption(o => o.setName('action').setDescription('Add or remove').setRequired(true)
        .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' })))
    .addSubcommand(s => s.setName('ignore').setDescription('Ignore a channel or role')
      .addChannelOption(o => o.setName('channel').setDescription('Channel to ignore'))
      .addRoleOption(o => o.setName('role').setDescription('Role to ignore')))

    .addSubcommand(s => s.setName('aichannel').setDescription('📌 Set the AI auto-chat channel (bot replies to everything there)')
      .addChannelOption(o => o.setName('channel').setDescription('Text channel for AI chat').setRequired(true)))

    .addSubcommand(s => s.setName('mooddetect').setDescription('😈 Toggle mood detection (auto react to hype/toxic messages)')
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true))),

  async execute(interaction, client) {
    const { Guild } = require('../../storage/schemas');
    const { invalidateGuildConfig } = require('../../core/cache');
    await interaction.deferReply({ flags: 64 });
    const sub = interaction.options.getSubcommand();
    const gId = interaction.guild.id;

    if (sub === 'toggle') {
      const mod = interaction.options.getString('module');
      const val = interaction.options.getBoolean('enabled');
      await Guild.findOneAndUpdate({ guildId: gId }, { $set: { [`automod.${mod}`]: val } }, { upsert:true });
      invalidateGuildConfig(gId);
      return interaction.editReply(`${val ? '✅' : '⚠️'} AutoMod \`${mod}\` **${val ? 'enabled' : 'disabled'}**.`);
    }

    if (sub === 'badword') {
      const rawWord = interaction.options.getString('word');
      if (!rawWord) return interaction.editReply('❌ Please specify a word.');
      const word   = rawWord.toLowerCase();
      const action = interaction.options.getString('action');
      if (action === 'add') {
        await Guild.findOneAndUpdate({ guildId: gId }, { $addToSet: { 'automod.badWords': word } }, { upsert:true });
      } else {
        await Guild.findOneAndUpdate({ guildId: gId }, { $pull: { 'automod.badWords': word } });
      }
      invalidateGuildConfig(gId);
      return interaction.editReply(`✅ ${action === 'add' ? 'Added' : 'Removed'} \`${word}\` ${action === 'add' ? 'to' : 'from'} bad words list.`);
    }

    if (sub === 'ignore') {
      const ch   = interaction.options.getChannel('channel');
      const role = interaction.options.getRole('role');
      if (!ch && !role) return interaction.editReply('❌ Provide a channel or role to ignore.');
      if (ch)   await Guild.findOneAndUpdate({ guildId: gId }, { $addToSet: { 'automod.ignoredChs':   ch.id   } }, { upsert:true });
      if (role) await Guild.findOneAndUpdate({ guildId: gId }, { $addToSet: { 'automod.ignoredRoles': role.id } }, { upsert:true });
      invalidateGuildConfig(gId);
      return interaction.editReply(`✅ Ignored: ${ch ? `<#${ch.id}>` : ''} ${role ? `<@&${role.id}>` : ''}`.trim());
    }

    if (sub === 'aichannel') {
      const ch = interaction.options.getChannel('channel');
      await Guild.findOneAndUpdate({ guildId: gId }, { $set: { aiChatChannelId: ch.id } }, { upsert: true });
      invalidateGuildConfig(gId);
      return interaction.editReply(`✅ AI chat channel set to <#${ch.id}>. I'll auto-reply to every message there!`);
    }

    if (sub === 'mooddetect') {
      const val = interaction.options.getBoolean('enabled');
      await Guild.findOneAndUpdate({ guildId: gId }, { $set: { aiMoodDetection: val } }, { upsert: true });
      invalidateGuildConfig(gId);
      return interaction.editReply(`${val ? '✅ Mood detection **enabled**. I\'ll react to hype + toxic messages.' : '⚠️ Mood detection **disabled**.'}`);
    }
  },
};

module.exports = { backupCmd, timelineCmd, threatCmd, automodCmd };
