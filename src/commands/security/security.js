/**
 * /security — Anti-Nuke, Anti-Raid, Lockdown, Honeypot, Ghost Mode
 */
const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ChannelType } = require('discord.js');
const { Guild }           = require('../../storage/schemas');
const { triggerLockdown, unlockServer } = require('../../detection/raidEngine');
const { setupHoneypot }   = require('../../detection/honeypot');
const { setGhostMode }    = require('../../monitoring/ghostMode');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sec')
    .setDescription('🛡️ Security system controls')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)

    // ── Lockdown ──
    .addSubcommandGroup(g => g.setName('lockdown').setDescription('Server lockdown controls')
      .addSubcommand(s => s.setName('lock').setDescription('🔒 Lock all channels immediately'))
      .addSubcommand(s => s.setName('unlock').setDescription('🔓 Unlock the server'))
      .addSubcommand(s => s.setName('status').setDescription('View lockdown status'))
    )

    // ── Anti-Raid ──
    .addSubcommandGroup(g => g.setName('antiraid').setDescription('Anti-Raid configuration')
      .addSubcommand(s => s.setName('enable').setDescription('Enable Anti-Raid'))
      .addSubcommand(s => s.setName('disable').setDescription('Disable Anti-Raid'))
      .addSubcommand(s => s.setName('threshold').setDescription('Set join flood threshold')
        .addIntegerOption(o => o.setName('joins').setDescription('Joins per 10s').setRequired(true).setMinValue(3).setMaxValue(50)))
      .addSubcommand(s => s.setName('predictive').setDescription('Toggle predictive AI raid detection')
        .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable').setRequired(true)))
    )

    // ── Anti-Nuke ──
    .addSubcommandGroup(g => g.setName('antinuke').setDescription('Anti-Nuke configuration')
      .addSubcommand(s => s.setName('enable').setDescription('Enable Anti-Nuke'))
      .addSubcommand(s => s.setName('disable').setDescription('Disable Anti-Nuke'))
      .addSubcommand(s => s.setName('honeypot').setDescription('Setup honeypot trap role'))
      .addSubcommand(s => s.setName('limits').setDescription('Set nuke detection limits')
        .addIntegerOption(o => o.setName('bans').setDescription('Max bans/10s').setMinValue(1).setMaxValue(20))
        .addIntegerOption(o => o.setName('channel_deletes').setDescription('Max channel deletes/10s').setMinValue(1).setMaxValue(10))
        .addIntegerOption(o => o.setName('role_deletes').setDescription('Max role deletes/10s').setMinValue(1).setMaxValue(10))
      )
    )

    // ── Ghost Mode ──
    .addSubcommandGroup(g => g.setName('ghost').setDescription('Ghost mode (invisible monitoring)')
      .addSubcommand(s => s.setName('enable').setDescription('🎭 Enable ghost mode — private owner alerts'))
      .addSubcommand(s => s.setName('disable').setDescription('Disable ghost mode'))
    )

    // ── VC Spy Protection ──
    .addSubcommandGroup(g => g.setName('vcspy').setDescription('🛰️ Voice Channel Spy Protection')
      .addSubcommand(s => s.setName('setquarantinevc').setDescription('📌 Set the quarantine voice channel for VC spy protection')
        .addChannelOption(o => o.setName('channel').setDescription('The VC to move suspects into').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))
      .addSubcommand(s => s.setName('toggle').setDescription('Enable or disable VC spy protection')
        .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true)))
      .addSubcommand(s => s.setName('settings').setDescription('⚙️ Adjust VC spy detection thresholds')
        .addIntegerOption(o => o.setName('mute_minutes').setDescription('Minutes muted before disconnect (default 30)').setMinValue(5).setMaxValue(120))
        .addIntegerOption(o => o.setName('hop_limit').setDescription('Max VC hops in 5 minutes before action (default 5)').setMinValue(2).setMaxValue(20)))
      .addSubcommand(s => s.setName('status').setDescription('📊 View current VC spy protection settings'))
    )

    // ── Status ──
    .addSubcommand(s => s.setName('status').setDescription('📊 View full security system status')),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: 64 });
    const { invalidateGuildConfig } = require('../../core/cache');
    const grp = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();
    const gId = interaction.guild.id;
    const gCfg= await Guild.findOne({ guildId: gId });

    // ── Lockdown ──────────────────────────────────────────────
    if (grp === 'lockdown') {
      if (sub === 'lock') {
        await triggerLockdown(interaction.guild, { raidScore:100, prediction:'certain', signals:['Manual lockdown by admin'] }, client);
        return interaction.editReply('🔒 **Server locked.** All channels restricted.');
      }
      if (sub === 'unlock') {
        await unlockServer(interaction.guild, client);
        return interaction.editReply('✅ **Server unlocked.** Channels restored.');
      }
      if (sub === 'status') {
        const locked = gCfg?.antiRaid?.locked;
        return interaction.editReply({ embeds: [new EmbedBuilder()
          .setColor(locked ? '#ED4245' : '#57F287')
          .setTitle(locked ? '🔒 Server is LOCKED' : '✅ Server is OPEN')
          .setTimestamp()] });
      }
    }

    // ── Anti-Raid ─────────────────────────────────────────────
    if (grp === 'antiraid') {
      if (sub === 'enable')  { await Guild.findOneAndUpdate({ guildId: gId }, { 'antiRaid.enabled': true  }, { upsert:true }); invalidateGuildConfig(gId); return interaction.editReply('✅ Anti-Raid **enabled**.'); }
      if (sub === 'disable') { await Guild.findOneAndUpdate({ guildId: gId }, { 'antiRaid.enabled': false }, { upsert:true }); invalidateGuildConfig(gId); return interaction.editReply('⚠️ Anti-Raid **disabled**.'); }
      if (sub === 'threshold') {
        const v = interaction.options.getInteger('joins');
        await Guild.findOneAndUpdate({ guildId: gId }, { 'antiRaid.joinThreshold': v }, { upsert:true });
        invalidateGuildConfig(gId);
        return interaction.editReply(`✅ Join flood threshold set to **${v} joins / 10 seconds**.`);
      }
      if (sub === 'predictive') {
        const v = interaction.options.getBoolean('enabled');
        await Guild.findOneAndUpdate({ guildId: gId }, { 'antiRaid.predictive': v }, { upsert:true });
        invalidateGuildConfig(gId);
        return interaction.editReply(`${v ? '✅' : '⚠️'} Predictive AI raid detection **${v ? 'enabled' : 'disabled'}**.`);
      }
    }

    // ── Anti-Nuke ─────────────────────────────────────────────
    if (grp === 'antinuke') {
      if (sub === 'enable')  { await Guild.findOneAndUpdate({ guildId: gId }, { 'antiNuke.enabled': true  }, { upsert:true }); invalidateGuildConfig(gId); return interaction.editReply('✅ Anti-Nuke **enabled**.'); }
      if (sub === 'disable') { await Guild.findOneAndUpdate({ guildId: gId }, { 'antiNuke.enabled': false }, { upsert:true }); invalidateGuildConfig(gId); return interaction.editReply('⚠️ Anti-Nuke **disabled**.'); }
      if (sub === 'honeypot') {
        const role = await setupHoneypot(interaction.guild);
        return interaction.editReply(role ? `🍯 Honeypot trap created: **${role.name}**. Any unauthorized admin perm escalation will auto-ban.` : '❌ Failed to create honeypot role.');
      }
      if (sub === 'limits') {
        const upd = {};
        const bans = interaction.options.getInteger('bans');
        const cds  = interaction.options.getInteger('channel_deletes');
        const rds  = interaction.options.getInteger('role_deletes');
        if (bans) upd['antiNuke.limits.bans']          = bans;
        if (cds)  upd['antiNuke.limits.channelDelete'] = cds;
        if (rds)  upd['antiNuke.limits.roleDelete']    = rds;
        await Guild.findOneAndUpdate({ guildId: gId }, upd, { upsert:true });
        invalidateGuildConfig(gId);
        return interaction.editReply('✅ Nuke limits updated.');
      }
    }

    // ── Ghost ─────────────────────────────────────────────────
    if (grp === 'ghost') {
      const on = sub === 'enable';
      await setGhostMode(gId, on);
      return interaction.editReply(`${on ? '🎭 Ghost mode **enabled**. Private alerts will be sent to the server owner only.' : '✅ Ghost mode **disabled**.'}`);
    }

    // ── VC Spy ────────────────────────────────────────────────
    if (grp === 'vcspy') {
      if (sub === 'setquarantinevc') {
        const ch = interaction.options.getChannel('channel');
        if (ch.type !== ChannelType.GuildVoice && ch.type !== ChannelType.GuildStageVoice)
          return interaction.editReply('❌ Please select a **Voice Channel**, not a text channel.');
        await Guild.findOneAndUpdate({ guildId: gId }, { quarantineVCId: ch.id }, { upsert: true });
        invalidateGuildConfig(gId);
        return interaction.editReply(`✅ Quarantine VC set to **${ch.name}**. Spy suspects will be moved there automatically.`);
      }

      if (sub === 'toggle') {
        const val = interaction.options.getBoolean('enabled');
        await Guild.findOneAndUpdate({ guildId: gId }, { 'vcSpy.enabled': val }, { upsert: true });
        invalidateGuildConfig(gId);
        return interaction.editReply(`${val ? '✅ VC Spy Protection **enabled**.' : '⚠️ VC Spy Protection **disabled**.'}`);
      }

      if (sub === 'settings') {
        const muteMins = interaction.options.getInteger('mute_minutes');
        const hopLimit = interaction.options.getInteger('hop_limit');
        const upd = {};
        if (muteMins) upd['vcSpy.muteLimitMins'] = muteMins;
        if (hopLimit)  upd['vcSpy.hopLimit']      = hopLimit;
        if (!muteMins && !hopLimit)
          return interaction.editReply('❌ Provide at least one setting to update.');
        await Guild.findOneAndUpdate({ guildId: gId }, upd, { upsert: true });
        invalidateGuildConfig(gId);
        const parts = [];
        if (muteMins) parts.push(`Mute limit → **${muteMins} minutes**`);
        if (hopLimit)  parts.push(`Hop limit → **${hopLimit} hops / 5 min**`);
        return interaction.editReply(`✅ VC Spy settings updated:\n${parts.join('\n')}`);
      }

      if (sub === 'status') {
        const qVC = gCfg?.quarantineVCId
          ? interaction.guild.channels.cache.get(gCfg.quarantineVCId)
          : null;
        return interaction.editReply({ embeds: [new EmbedBuilder()
          .setColor('#00b0c8').setTitle('🛰️ VC Spy Protection Status')
          .addFields(
            { name: '🔌 Enabled',         value: gCfg?.vcSpy?.enabled !== false ? '✅ ON' : '🔴 OFF', inline: true },
            { name: '📌 Quarantine VC',    value: qVC ? `**${qVC.name}**` : '⚠️ Not set (will disconnect instead)', inline: true },
            { name: '🔇 Mute Limit',       value: `${gCfg?.vcSpy?.muteLimitMins || 30} minutes`, inline: true },
            { name: '🔀 Hop Limit',        value: `${gCfg?.vcSpy?.hopLimit || 5} hops / 5 min`, inline: true },
          ).setFooter({ text: 'Use /sec vcspy settings to adjust thresholds' })
          .setTimestamp()] });
      }
    }

    // ── Status ────────────────────────────────────────────────
    if (sub === 'status') {
      const pred = client.state.predictRaid.get(gId) || { score: 0, prediction: 'none' };
      return interaction.editReply({ embeds: [new EmbedBuilder()
        .setColor('#5865F2').setTitle('🛡️ Security System Status')
        .addFields(
          { name: '🔒 Lockdown',          value: gCfg?.antiRaid?.locked           ? '🔴 ACTIVE' : '✅ Open',  inline:true },
          { name: '💣 Anti-Nuke',          value: gCfg?.antiNuke?.enabled !== false ? '✅ ON' : '🔴 OFF',      inline:true },
          { name: '🚨 Anti-Raid',          value: gCfg?.antiRaid?.enabled !== false ? '✅ ON' : '🔴 OFF',      inline:true },
          { name: '🤖 AutoMod',            value: gCfg?.automod?.enabled  !== false ? '✅ ON' : '🔴 OFF',      inline:true },
          { name: '🔮 Predictive AI',      value: gCfg?.antiRaid?.predictive !== false ? '✅ ON' : '🔴 OFF',   inline:true },
          { name: '🎭 Ghost Mode',         value: gCfg?.ghostMode                  ? '✅ ON' : '🔴 OFF',      inline:true },
          { name: '🍯 Honeypot',           value: gCfg?.antiNuke?.honeypotEnabled  ? '✅ ON' : '🔴 OFF',      inline:true },
          { name: '🛰️ VC Spy Protection',  value: gCfg?.vcSpy?.enabled !== false   ? '✅ ON' : '🔴 OFF',      inline:true },
          { name: '🔮 Raid Prediction',    value: `${pred.score}/100 — ${pred.prediction?.toUpperCase() || 'NONE'}` },
        ).setTimestamp()] });
    }
  },
};
