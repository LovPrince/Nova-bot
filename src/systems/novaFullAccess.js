/**
 * novaFullAccess — Full-access Guardian Angel tools for Nova / Jarvis.
 * Exposes: channel context reading, warnings, quarantine, shadowban, trust/risk intel,
 * threat DB, server lockdown, security config, Time Machine, backups, channel/role CRUD,
 * advanced music controls, VC mass-moderation, and OwO GIF reactions.
 */
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const mongoose = require('mongoose');
const H = require('./novaHelpers');
const { Member, Punish, Guild } = require('../storage/schemas');
const { invalidateGuildConfig } = require('../core/cache');
const ShadowBan = require('../protection/shadowBan');
const RaidEngine = require('../detection/raidEngine');
const TimeMachine = require('../intelligence/timeMachine');
const BackupEngine = require('../backup/backupEngine');
const TrustRisk = require('../identity/trustRisk');
const ThreatDB = require('../identity/threatDatabase');
const VM = require('./voiceManager');
const VCMod = require('./vcModManager');
const GifCmd = require('../commands/fun/gif');

const SLOW = 45000;
const userProp = { type: 'string', description: 'Member: @mention, user ID, username, or "him"/"her"/"them" when replying' };
const reasonProp = { type: 'string', description: 'Short reason (optional)' };
const tag = (m) => m.displayName || m.user?.username || 'User';
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const num = (v) => Math.round(Number(v));

async function getTarget(message, user, flag, label) {
  if (!H.speakerCan(message, flag)) return { error: `Denied: you do not have the ${label} permission.` };
  const r = await H.resolveMember(message, user);
  if (r.error) return { error: r.error, id: r.id };
  const block = H.moderationBlock(message, r.member);
  if (block) return { error: `Denied: ${block}` };
  return { member: r.member };
}

const TOOLS = {
  // ---- Channel Context ---------------------------------------------------
  read_recent_messages: {
    def: {
      description: 'Read recent messages in the current channel or a named text channel so Nova can see chat context.',
      parameters: {
        type: 'object',
        properties: {
          channel: { type: 'string', description: 'Text channel name or ID (optional)' },
          count: { type: 'integer', minimum: 1, maximum: 30 },
        },
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.ManageMessages)) return 'Denied: Manage Messages permission required.';
      if (!message.guild) return 'No server selected.';
      let ch = message.channel;
      if (args.channel) {
        const r = H.resolveChannel(message.guild, args.channel, 'text');
        if (r.error) return r.error;
        ch = r.channel;
      } else if (!ch?.guild) {
        return 'In DMs, specify which server text channel name or ID to read.';
      }
      const limit = Math.min(30, Math.max(1, num(args.count) || 15));
      const fetched = await ch.messages.fetch({ limit }).catch(() => null);
      if (!fetched) return `Cannot read messages in #${ch.name}.`;
      return [...fetched.values()]
        .reverse()
        .map(m => `${m.author.tag} (${m.author.id}): ${str(m.content, 160) || '[embed/attachment]'}`)
        .join('\n') || 'Channel is empty.';
    },
  },

  // ---- Warnings, Quarantine & Shadowban ----------------------------------
  warn_member: {
    def: {
      description: 'Issue a formal warning to a member (saved to database).',
      parameters: { type: 'object', properties: { user: userProp, reason: reasonProp }, required: ['user'] },
    },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.ModerateMembers, 'Moderate Members');
      if (t.error) return t.error;
      const reason = str(args.reason, 200) || 'Warned via Nova';
      if (mongoose.connection.readyState === 1) {
        await Member.findOneAndUpdate({ userId: t.member.id, guildId: message.guild.id }, { $inc: { warningCount: 1 } }, { upsert: true }).catch(() => {});
        await Punish.create({ userId: t.member.id, guildId: message.guild.id, moderatorId: message.author.id, action: 'warn', reason }).catch(() => {});
      }
      await t.member.send(`⚠️ You were warned in **${message.guild.name}**: ${reason}`).catch(() => {});
      return `Warned ${tag(t.member)} (${reason}).`;
    },
  },

  view_warnings: {
    def: {
      description: 'View warning and punishment history for a member, or clear their warnings.',
      parameters: {
        type: 'object',
        properties: {
          user: userProp,
          clear: { type: 'boolean', description: 'true = clear all active warnings for this user' },
        },
        required: ['user'],
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.ModerateMembers)) return 'Denied: Moderate Members permission required.';
      const r = await H.resolveMember(message, args.user);
      if (r.error) return r.error;
      if (mongoose.connection.readyState !== 1) return 'Database is not connected.';
      if (args.clear) {
        await Punish.updateMany({ userId: r.member.id, guildId: message.guild.id }, { active: false });
        await Member.findOneAndUpdate({ userId: r.member.id, guildId: message.guild.id }, { warningCount: 0 });
        return `Cleared all warnings for ${tag(r.member)}.`;
      }
      const list = await Punish.find({ userId: r.member.id, guildId: message.guild.id }).sort({ createdAt: -1 }).limit(10).lean();
      if (!list.length) return `${tag(r.member)} has no punishment history.`;
      return list.map((w, i) => `${i + 1}. ${w.action}: ${w.reason}`).join('\n');
    },
  },

  quarantine_member: {
    def: {
      description: 'Quarantine a member (strips roles and isolates them) or release them from quarantine.',
      parameters: {
        type: 'object',
        properties: {
          user: userProp,
          release: { type: 'boolean', description: 'true = release from quarantine and restore roles' },
          minutes: { type: 'integer', minimum: 1, maximum: 1440 },
        },
        required: ['user'],
      },
    },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.ModerateMembers, 'Moderate Members');
      if (t.error) return t.error;
      if (!H.botCan(message.guild, P.ManageRoles)) return 'I lack Manage Roles permission.';
      const gId = message.guild.id;

      if (args.release) {
        const d = mongoose.connection.readyState === 1
          ? await Member.findOne({ userId: t.member.id, guildId: gId }).lean()
          : null;
        if (d?.savedRoles?.length) await t.member.roles.set(d.savedRoles, H.auditReason(message)).catch(() => {});
        if (mongoose.connection.readyState === 1) {
          await Member.findOneAndUpdate({ userId: t.member.id, guildId: gId }, { quarantined: false }).catch(() => {});
        }
        return `Released ${tag(t.member)} from quarantine.`;
      }

      const gCfg = mongoose.connection.readyState === 1 ? await Guild.findOne({ guildId: gId }).lean() : null;
      const qRole = message.guild.roles.cache.find(r => r.name === 'Quarantined' || r.id === gCfg?.quarantineRoleId);
      if (!qRole) return 'No "Quarantined" role found in this server. Create one or run /setup first.';
      const mins = Math.min(1440, Math.max(1, num(args.minutes) || 10));
      const saved = t.member.roles.cache.map(r => r.id).filter(id => id !== gId);
      await t.member.roles.set([qRole.id], H.auditReason(message));
      if (mongoose.connection.readyState === 1) {
        await Member.findOneAndUpdate(
          { userId: t.member.id, guildId: gId },
          { quarantined: true, savedRoles: saved, quarantineEnd: new Date(Date.now() + mins * 60_000), quarantineExtended: false },
          { upsert: true }
        ).catch(() => {});
      }
      return `Quarantined ${tag(t.member)} for ${mins} minute(s).`;
    },
  },

  shadowban_member: {
    def: {
      description: 'Silently shadow-ban or un-shadowban a member (their messages become hidden to everyone else).',
      parameters: {
        type: 'object',
        properties: {
          user: userProp,
          unban: { type: 'boolean', description: 'true = remove shadow ban' },
          reason: reasonProp,
        },
        required: ['user'],
      },
    },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.Administrator, 'Administrator');
      if (t.error) return t.error;
      if (args.unban) {
        await ShadowBan.shadowUnban(t.member.id, message.guild, message.author);
        return `Removed shadow ban from ${tag(t.member)}.`;
      }
      await ShadowBan.shadowBan(t.member, message.guild, message.author, str(args.reason, 200) || 'Shadowbanned via Nova');
      return `Shadow-banned ${tag(t.member)}.`;
    },
  },

  // ---- Trust, Risk & Threat Intel ----------------------------------------
  inspect_member_risk: {
    def: {
      description: 'Check a member full AI trust score, risk score, threat database status, warnings, and shadowban state.',
      parameters: { type: 'object', properties: { user: userProp }, required: ['user'] },
    },
    async run({ message, client, args }) {
      if (!H.speakerCan(message, P.ModerateMembers)) return 'Denied: Moderate Members permission required.';
      const r = await H.resolveMember(message, args.user);
      if (r.error) return r.error;
      const m = r.member;
      const gId = message.guild.id;
      const trust = mongoose.connection.readyState === 1 ? await TrustRisk.getTrust(m.id, gId, client.state).catch(() => 50) : 50;
      const risk = mongoose.connection.readyState === 1
        ? await TrustRisk.getRisk(m, gId, client.state).catch(() => ({ score: 0, flags: [], threatLevel: 'safe' }))
        : { score: 0, flags: [], threatLevel: 'safe' };
      const threat = mongoose.connection.readyState === 1 ? await ThreatDB.checkUser(m.id).catch(() => null) : null;
      return JSON.stringify({
        user: m.user.tag,
        trust_score: trust,
        risk_score: risk.score,
        threat_level: risk.threatLevel,
        risk_flags: risk.flags,
        shadow_banned: ShadowBan.isShadowBanned(gId, m.id),
        global_threat: threat ? { type: threat.type, confirmed: threat.confirmed, reason: threat.reason } : null,
      });
    },
  },

  report_threat: {
    def: {
      description: 'Report a dangerous user (raider, scammer, phisher, nuker, spammer) to the Threat Database.',
      parameters: {
        type: 'object',
        properties: {
          user: userProp,
          type: { type: 'string', enum: ['raider', 'scammer', 'phisher', 'nuker', 'spammer'] },
          reason: reasonProp,
        },
        required: ['user', 'type'],
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.Administrator)) return 'Denied: Administrator permission required.';
      if (mongoose.connection.readyState !== 1) return 'Database is not connected.';
      const r = await H.resolveMember(message, args.user);
      if (r.error) return r.error;
      await ThreatDB.reportUser(r.member.id, r.member.user.tag, args.type, str(args.reason, 200) || 'Reported via Nova', message.guild.id);
      return `Reported ${tag(r.member)} as ${args.type} in the threat database.`;
    },
  },

  // ---- Security, Lockdown, Time Machine & Backups ------------------------
  server_lockdown: {
    timeoutMs: SLOW,
    def: {
      description: 'Lock or unlock the entire server (all text channels). Locking asks for confirmation first.',
      parameters: {
        type: 'object',
        properties: {
          lock: { type: 'boolean', description: 'true = lock entire server, false = unlock server' },
          reason: reasonProp,
        },
        required: ['lock'],
      },
    },
    async run({ message, client, args }) {
      if (!H.speakerCan(message, P.Administrator)) return 'Denied: Administrator permission required.';
      if (!H.botCan(message.guild, P.ManageChannels)) return 'I lack Manage Channels permission.';
      if (args.lock) {
        if (!(await H.confirmAction(message, `🔒 Lock **ALL** channels in **${message.guild.name}**?`))) {
          return 'Cancelled: lockdown not confirmed.';
        }
        await RaidEngine.triggerLockdown(message.guild, { score: 100, prediction: 'manual', signals: [str(args.reason, 120) || `Nova lockdown by ${message.author.tag}`] }, client);
        return `Server ${message.guild.name} is now LOCKED.`;
      }
      await RaidEngine.unlockServer(message.guild, client);
      return `Server ${message.guild.name} has been UNLOCKED.`;
    },
  },

  security_config: {
    def: {
      description: 'View or toggle server security modules (antiraid, antinuke, automod, antispam, antilinks, antiphish, ghostmode) or add/remove a banned word.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'toggle', 'add_badword', 'remove_badword'] },
          module: { type: 'string', enum: ['antiraid', 'antinuke', 'automod', 'antispam', 'antilinks', 'antiphish', 'ghostmode'] },
          enabled: { type: 'boolean' },
          word: { type: 'string' },
        },
        required: ['action'],
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.Administrator)) return 'Denied: Administrator permission required.';
      if (mongoose.connection.readyState !== 1) return 'Database is not connected.';
      const gId = message.guild.id;

      if (args.action === 'status') {
        const g = (await Guild.findOne({ guildId: gId }).lean()) || {};
        return JSON.stringify({
          antiRaid: g.antiRaid?.enabled !== false,
          locked: !!g.antiRaid?.locked,
          antiNuke: g.antiNuke?.enabled !== false,
          automod: g.automod?.enabled !== false,
          antiSpam: g.automod?.antiSpam !== false,
          antiLinks: !!g.automod?.antiLinks,
          antiPhish: g.automod?.antiPhish !== false,
          ghostMode: !!g.ghostMode,
          badWordsCount: g.automod?.badWords?.length || 0,
        });
      }

      if (args.action === 'toggle') {
        const map = {
          antiraid: 'antiRaid.enabled',
          antinuke: 'antiNuke.enabled',
          automod: 'automod.enabled',
          antispam: 'automod.antiSpam',
          antilinks: 'automod.antiLinks',
          antiphish: 'automod.antiPhish',
          ghostmode: 'ghostMode',
        };
        const pathKey = map[args.module];
        if (!pathKey) return 'Unknown security module.';
        await Guild.findOneAndUpdate({ guildId: gId }, { $set: { [pathKey]: !!args.enabled } }, { upsert: true });
        invalidateGuildConfig(gId);
        return `Set ${args.module} to ${args.enabled ? 'ENABLED' : 'DISABLED'}.`;
      }

      const w = str(args.word, 60).toLowerCase();
      if (!w) return 'Provide a word.';
      const op = args.action === 'add_badword'
        ? { $addToSet: { 'automod.badWords': w } }
        : { $pull: { 'automod.badWords': w } };
      await Guild.findOneAndUpdate({ guildId: gId }, op, { upsert: true });
      invalidateGuildConfig(gId);
      return `${args.action === 'add_badword' ? 'Added' : 'Removed'} "${w}" in bad-word filter.`;
    },
  },

  security_timeline: {
    def: {
      description: 'View recent security/attack events recorded by Time Machine.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 20 },
          type: { type: 'string', description: 'Optional event type filter (ban, kick, raid, nuke, phish, spam)' },
        },
      },
    },
    async run({ message, client, args }) {
      if (!H.speakerCan(message, P.ModerateMembers)) return 'Denied: Moderate Members permission required.';
      const events = await TimeMachine.getTimeline(message.guild.id, Math.min(20, Math.max(1, num(args.limit) || 10)), args.type || null, client);
      if (!events.length) return 'No security events recorded.';
      return events.map(e => `${e.type} (${e.severity || 'info'}) by ${e.snapshot?.executorTag || 'unknown'}${e.snapshot?.targetTag ? ` -> ${e.snapshot.targetTag}` : ''}`).join('\n');
    },
  },

  server_backup: {
    timeoutMs: SLOW,
    def: {
      description: 'Take a server backup snapshot, list saved backups, or restore the latest backup (restore asks confirmation).',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['take', 'list', 'restore'] },
          label: { type: 'string', description: 'Optional backup label' },
        },
        required: ['action'],
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.Administrator)) return 'Denied: Administrator permission required.';
      if (mongoose.connection.readyState !== 1) return 'Database is not connected.';
      if (args.action === 'take') {
        const res = await BackupEngine.takeBackup(message.guild, str(args.label, 40) || 'nova');
        return `Backup saved (${res.channels} channels, ${res.roles} roles, ${res.emojis} emojis).`;
      }
      if (args.action === 'list') {
        const list = await BackupEngine.listBackups(message.guild.id, 5);
        return list.length
          ? list.map((b, i) => `${i + 1}. ${b.label || 'auto'} (${new Date(b.createdAt).toISOString().slice(0, 16)})`).join('\n')
          : 'No backups found yet.';
      }
      if (!H.isGuildOwner(message) && !H.isBotOwner(message.author.id)) {
        return 'Denied: only the server owner or bot owner can restore backups.';
      }
      if (!(await H.confirmAction(message, `🔄 Restore latest backup for **${message.guild.name}**?`))) {
        return 'Cancelled: restore not confirmed.';
      }
      const res = await BackupEngine.fullRestore(message.guild);
      return res.success
        ? `Restored ${res.rolesRestored} role(s) and ${res.channelsRestored} channel(s) from backup "${res.label}".`
        : `Failed: ${res.reason}`;
    },
  },

  // ---- Channel & Role Creation / Deletion --------------------------------
  manage_channel: {
    timeoutMs: SLOW,
    def: {
      description: 'Create or delete a text, voice, or category channel.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'delete'] },
          name: { type: 'string', description: 'Channel name or ID' },
          kind: { type: 'string', enum: ['text', 'voice', 'category'] },
        },
        required: ['action', 'name'],
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.ManageChannels)) return 'Denied: Manage Channels permission required.';
      if (!H.botCan(message.guild, P.ManageChannels)) return 'I lack Manage Channels permission.';
      if (args.action === 'create') {
        const type = args.kind === 'voice' ? ChannelType.GuildVoice : args.kind === 'category' ? ChannelType.GuildCategory : ChannelType.GuildText;
        const ch = await message.guild.channels.create({ name: str(args.name, 90), type, reason: H.auditReason(message) });
        return `Created channel #${ch.name} (${ch.id}).`;
      }
      const r = H.resolveChannel(message.guild, args.name, 'any');
      if (r.error) return r.error;
      if (!(await H.confirmAction(message, `🗑️ Delete channel **#${r.channel.name}**?`))) return 'Cancelled.';
      const chName = r.channel.name;
      await r.channel.delete(H.auditReason(message));
      return `Deleted channel #${chName}.`;
    },
  },

  manage_role: {
    timeoutMs: SLOW,
    def: {
      description: 'Create or delete a server role.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'delete'] },
          name: { type: 'string', description: 'Role name or ID' },
          color: { type: 'string', description: 'Optional hex color like #9D6BFF' },
        },
        required: ['action', 'name'],
      },
    },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.ManageRoles)) return 'Denied: Manage Roles permission required.';
      if (!H.botCan(message.guild, P.ManageRoles)) return 'I lack Manage Roles permission.';
      if (args.action === 'create') {
        const color = /^#[0-9a-f]{6}$/i.test(args.color || '') ? args.color : undefined;
        const role = await message.guild.roles.create({ name: str(args.name, 80), color, reason: H.auditReason(message) });
        return `Created role "${role.name}".`;
      }
      const r = H.resolveRole(message.guild, args.name);
      if (r.error) return r.error;
      const block = H.roleBlock(message, r.role);
      if (block) return `Denied: ${block}`;
      if (!(await H.confirmAction(message, `🗑️ Delete role **${r.role.name}**?`))) return 'Cancelled.';
      const rName = r.role.name;
      await r.role.delete(H.auditReason(message));
      return `Deleted role "${rName}".`;
    },
  },

  // ---- Advanced Music & VC Power Controls --------------------------------
  music_advanced: {
    def: {
      description: 'Advanced music controls: view queue, set loop mode, shuffle, audio filter, seek seconds, toggle autoplay or 24/7, or clear queue.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['queue', 'loop', 'shuffle', 'filter', 'seek', 'autoplay', '247', 'clear'] },
          loop_mode: { type: 'string', enum: ['off', 'track', 'queue'] },
          filter: { type: 'string', enum: Object.keys(VM.AUDIO_FILTERS) },
          seconds: { type: 'integer', minimum: 0 },
        },
        required: ['action'],
      },
    },
    async run({ message, args }) {
      const gId = message.guild?.id;
      if (!gId) return 'No server selected.';
      const q = VM.getQueue(gId);
      if (!q) return 'No active music session in this server.';
      if (args.action === 'queue') {
        if (!q.tracks.length) return 'Queue is empty.';
        return q.tracks.slice(0, 10).map((t, i) => `${i === 0 ? 'Now:' : `${i}.`} ${t.title} [${t.duration}]`).join('\n');
      }
      if (args.action === 'loop') return `Loop set to: ${VM.toggleLoop(gId, args.loop_mode || null)}.`;
      if (args.action === 'shuffle') return VM.shuffleQueue(gId) ? 'Shuffled the queue.' : 'Need at least 3 tracks in queue to shuffle.';
      if (args.action === 'autoplay') return `Autoplay is now ${VM.toggleAutoplay(gId) ? 'ON' : 'OFF'}.`;
      if (args.action === '247') return `24/7 mode is now ${VM.toggle247(gId) ? 'ON' : 'OFF'}.`;
      if (args.action === 'clear') return `Cleared ${VM.clearQueue(gId)} upcoming track(s).`;
      if (args.action === 'seek') {
        const res = await VM.seekTrack(gId, num(args.seconds) || 0);
        return res.error ? res.error : `Seeked to ${res.position}.`;
      }
      if (args.action === 'filter') {
        const res = await VM.setFilter(gId, args.filter || 'off');
        return res.error ? res.error : `Audio filter set to ${res.filter.label}.`;
      }
      return 'Unknown music action.';
    },
  },

  vc_mod_power: {
    def: {
      description: 'Advanced VC moderation: sticky VC mute/unmute, server deafen/undeafen, mute/unmute everyone in a VC, summon all VC users to your VC, swap two VCs, or drag a role into VC.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['sticky_mute', 'sticky_unmute', 'deafen', 'undeafen', 'mute_all', 'unmute_all', 'summon_all', 'swap_channels', 'drag_role'] },
          user: userProp,
          channel: { type: 'string', description: 'Primary voice channel name or ID' },
          channel2: { type: 'string', description: 'Second voice channel (for swap_channels)' },
          role: { type: 'string', description: 'Role name or ID (for drag_role)' },
          minutes: { type: 'integer', minimum: 1, maximum: 1440 },
        },
        required: ['action'],
      },
    },
    async run({ message, client, args }) {
      const guild = message.guild;
      if (!guild) return 'No server selected.';
      const actor = message.member || guild.members.cache.get(message.author.id)
        || await guild.members.fetch(message.author.id).catch(() => null)
        || { id: message.author.id, user: message.author, roles: { highest: guild.roles.everyone } };
      const a = args.action;

      if (['sticky_mute', 'sticky_unmute', 'deafen', 'undeafen'].includes(a)) {
        const perm = a.includes('deafen') ? P.DeafenMembers : P.MuteMembers;
        const t = await getTarget(message, args.user, perm, a.includes('deafen') ? 'Deafen Members' : 'Mute Members');
        if (t.error) return t.error;
        if (a === 'sticky_mute') {
          const r = await VCMod.applyVcMute(guild, actor, t.member, { sticky: true, durationMs: args.minutes ? num(args.minutes) * 60_000 : null }, client);
          return r.success ? `Sticky VC-muted ${tag(t.member)}.` : r.error;
        }
        if (a === 'sticky_unmute') {
          const r = await VCMod.removeVcMute(guild, actor, t.member, null, client);
          return r.success ? `VC-unmuted ${tag(t.member)}.` : r.error;
        }
        if (!t.member.voice?.channel) return `${tag(t.member)} is not in a voice channel.`;
        await t.member.voice.setDeaf(a === 'deafen', H.auditReason(message));
        return `${a === 'deafen' ? 'Deafened' : 'Undeafened'} ${tag(t.member)}.`;
      }

      if (a === 'mute_all' || a === 'unmute_all') {
        if (!H.speakerCan(message, P.MuteMembers)) return 'Denied: Mute Members permission required.';
        const vc = args.channel ? H.resolveChannel(guild, args.channel, 'voice').channel : actor?.voice?.channel;
        if (!vc) return 'Specify a voice channel or join one.';
        const mute = a === 'mute_all';
        let count = 0;
        for (const [, m] of vc.members) {
          if (m.user.bot || m.id === message.author.id) continue;
          await m.voice.setMute(mute, H.auditReason(message)).then(() => count++).catch(() => {});
        }
        return `${mute ? 'Muted' : 'Unmuted'} ${count} member(s) in ${vc.name}.`;
      }

      if (!H.speakerCan(message, P.MoveMembers)) return 'Denied: Move Members permission required.';
      if (a === 'summon_all') {
        const vc = args.channel ? H.resolveChannel(guild, args.channel, 'voice').channel : actor?.voice?.channel;
        if (!vc) return 'Specify a destination voice channel or join one.';
        const r = await VCMod.summonAll(guild, actor, vc, true, client);
        return r.error ? r.error : `Summoned ${r.moved} member(s) to ${vc.name}.`;
      }
      if (a === 'swap_channels') {
        const c1 = H.resolveChannel(guild, args.channel, 'voice');
        const c2 = H.resolveChannel(guild, args.channel2, 'voice');
        if (c1.error) return c1.error;
        if (c2.error) return c2.error;
        const r = await VCMod.swapChannels(guild, actor, c1.channel, c2.channel, client);
        return r.error ? r.error : `Swapped ${r.moved} member(s) between ${c1.channel.name} and ${c2.channel.name}.`;
      }
      if (a === 'drag_role') {
        const roleRes = H.resolveRole(guild, args.role);
        if (roleRes.error) return roleRes.error;
        const vc = args.channel ? H.resolveChannel(guild, args.channel, 'voice').channel : actor?.voice?.channel;
        if (!vc) return 'Specify a destination voice channel or join one.';
        const r = await VCMod.dragByRole(guild, actor, roleRes.role, vc, client);
        return r.error ? r.error : `Dragged ${r.moved} member(s) with role ${roleRes.role.name} to ${vc.name}.`;
      }
      return 'Unknown VC action.';
    },
  },

  // ---- OwO GIF Reactions from Jarvis ------------------------------------
  send_gif_reaction: {
    silent: true,
    def: {
      description: 'Send an OwO-style anime GIF reaction in chat (hug, pat, kiss, slap, cry, dance, blush, bonk, etc.).',
      parameters: {
        type: 'object',
        properties: {
          reaction: { type: 'string', description: 'Reaction name like hug, pat, slap, kiss, cry, dance' },
          user: userProp,
        },
        required: ['reaction'],
      },
    },
    async run({ message, client, args }) {
      const sub = str(args.reaction, 30).toLowerCase();
      const cfg = GifCmd.REACTIONS[sub];
      if (!cfg) return `Unknown reaction "${sub}".`;
      let target = null;
      if (!cfg.solo) {
        if (!args.user && (message._repliedMessage?.author || message.mentions?.repliedUser)) {
          target = message._repliedMessage?.author || message.mentions.repliedUser;
        } else {
          const r = await H.resolveMember(message, args.user || '');
          if (r.error) return r.error;
          target = r.member.user;
        }
      }
      const payload = await GifCmd.buildReactionPayload({
        sub,
        sender: message.author,
        target,
        guildId: message.guild?.id,
        client,
      });
      await message.channel.send(payload).catch(() => {});
      return `Sent ${sub} GIF.`;
    },
  },
};

module.exports = { TOOLS };
