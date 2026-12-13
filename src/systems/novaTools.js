/**
 * novaTools - moderation + automation tools for Nova (see jarvis.js for how tools are used).
 *
 * Every tool runs with the SPEAKER's real Discord permissions, never the AI's judgement:
 *  - the speaker needs the matching permission, and so does the bot
 *  - the speaker cannot act on someone with an equal or higher role
 *  - kick / ban ask for a typed "yes" first
 *  - everything is written to the server audit log with "Nova: requested by ..."
 */
const { PermissionFlagsBits: P } = require('discord.js');
const H = require('./novaHelpers');
const A = require('./automations');
const OA = require('./ownerAssistant');
const VA = require('./voiceAnnouncer');

const SLOW = 45000; // tools that wait for a confirmation get more time

/** Checks permissions, resolves the member and applies hierarchy rules. */
async function getTarget(message, user, flag, label) {
  if (!H.speakerCan(message, flag)) return { error: `Denied: you do not have the ${label} permission.` };
  if (!H.botCan(message.guild, flag)) return { error: `I do not have the ${label} permission in this server.` };
  const r = await H.resolveMember(message, user);
  if (r.error) return { error: r.error, id: r.id };
  const block = H.moderationBlock(message, r.member);
  if (block) return { error: `Denied: ${block}` };
  return { member: r.member };
}

const tag = (m) => m.displayName || m.user.username;
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const num = (v) => Math.round(Number(v));

const userProp = { type: 'string', description: 'The member: an @mention, user ID, or exact name' };
const reasonProp = { type: 'string', description: 'Short reason (optional)' };

const TOOLS = {
  // ---- Moderation --------------------------------------------------------
  timeout_member: {
    def: {
      description: 'Time out (mute in text and voice) a member for some minutes.',
      parameters: { type: 'object', properties: { user: userProp, minutes: { type: 'integer', minimum: 1, maximum: 40320 }, reason: reasonProp }, required: ['user', 'minutes'] },
    },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.ModerateMembers, 'Timeout Members');
      if (t.error) return t.error;
      const mins = num(args.minutes);
      if (!Number.isFinite(mins) || mins < 1 || mins > 40320) return 'Minutes must be between 1 and 40320.';
      if (!t.member.moderatable) return 'I cannot time out that member.';
      await t.member.timeout(mins * 60000, H.auditReason(message, args.reason));
      return `Timed out ${tag(t.member)} for ${mins} minute(s).`;
    },
  },

  remove_timeout: {
    def: { description: 'Remove a timeout from a member.', parameters: { type: 'object', properties: { user: userProp }, required: ['user'] } },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.ModerateMembers, 'Timeout Members');
      if (t.error) return t.error;
      await t.member.timeout(null, H.auditReason(message));
      return `Removed the timeout from ${tag(t.member)}.`;
    },
  },

  kick_member: {
    timeoutMs: SLOW,
    def: { description: 'Kick a member from the server. Asks the user to confirm first.', parameters: { type: 'object', properties: { user: userProp, reason: reasonProp }, required: ['user'] } },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.KickMembers, 'Kick Members');
      if (t.error) return t.error;
      if (!t.member.kickable) return 'I cannot kick that member.';
      if (!(await H.confirmAction(message, `Kick **${tag(t.member)}**?`))) return 'Cancelled: the user did not confirm.';
      await t.member.kick(H.auditReason(message, args.reason));
      return `Kicked ${tag(t.member)}.`;
    },
  },

  ban_member: {
    timeoutMs: SLOW,
    def: {
      description: 'Ban a member (or a user ID) from the server. Asks the user to confirm first.',
      parameters: { type: 'object', properties: { user: userProp, reason: reasonProp, delete_days: { type: 'integer', minimum: 0, maximum: 7, description: 'Days of their messages to delete' } }, required: ['user'] },
    },
    async run({ message, args }) {
      const { guild } = message;
      const days = Math.min(7, Math.max(0, num(args.delete_days) || 0));
      let t = await getTarget(message, args.user, P.BanMembers, 'Ban Members');

      if (t.error && t.id) {
        // Not in the server: allow banning by ID (e.g. a raider who already left)
        if (!H.speakerCan(message, P.BanMembers) || !H.botCan(guild, P.BanMembers)) return t.error;
        if (t.id === message.author.id || t.id === guild.ownerId) return 'That user cannot be banned.';
        if (!(await H.confirmAction(message, `Ban user ID **${t.id}** (not currently in the server)?`))) return 'Cancelled: the user did not confirm.';
        await guild.members.ban(t.id, { reason: H.auditReason(message, args.reason), deleteMessageSeconds: days * 86400 });
        return `Banned user ID ${t.id}.`;
      }
      if (t.error) return t.error;
      if (!t.member.bannable) return 'I cannot ban that member.';
      if (!(await H.confirmAction(message, `Ban **${tag(t.member)}**?`))) return 'Cancelled: the user did not confirm.';
      await t.member.ban({ reason: H.auditReason(message, args.reason), deleteMessageSeconds: days * 86400 });
      return `Banned ${tag(t.member)}.`;
    },
  },

  unban_user: {
    def: { description: 'Unban a user by their user ID.', parameters: { type: 'object', properties: { user_id: { type: 'string' } }, required: ['user_id'] } },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.BanMembers)) return 'Denied: you do not have the Ban Members permission.';
      if (!H.botCan(message.guild, P.BanMembers)) return 'I do not have the Ban Members permission.';
      const id = str(args.user_id, 30);
      if (!/^\d{15,22}$/.test(id)) return 'That is not a valid user ID.';
      await message.guild.members.unban(id, H.auditReason(message));
      return `Unbanned user ID ${id}.`;
    },
  },

  give_role: {
    def: { description: 'Give a role to a member.', parameters: { type: 'object', properties: { user: userProp, role: { type: 'string', description: 'Role name or ID' } }, required: ['user', 'role'] } },
    async run({ message, args }) { return changeRole(message, args, true); },
  },

  take_role: {
    def: { description: 'Remove a role from a member.', parameters: { type: 'object', properties: { user: userProp, role: { type: 'string', description: 'Role name or ID' } }, required: ['user', 'role'] } },
    async run({ message, args }) { return changeRole(message, args, false); },
  },

  set_nickname: {
    def: { description: 'Change a member nickname. Empty text resets it.', parameters: { type: 'object', properties: { user: userProp, nickname: { type: 'string' } }, required: ['user'] } },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.ManageNicknames, 'Manage Nicknames');
      if (t.error) return t.error;
      if (!t.member.manageable) return 'I cannot change that member nickname.';
      await t.member.setNickname(str(args.nickname, 32) || null, H.auditReason(message));
      return `Nickname updated for ${t.member.user.username}.`;
    },
  },

  // ---- Channels ----------------------------------------------------------
  lock_channel: {
    def: { description: 'Stop everyone from sending messages in a channel (current channel if none given).', parameters: { type: 'object', properties: { channel: { type: 'string', description: 'Channel name or ID (optional)' } } } },
    async run({ message, args }) { return setLock(message, args, true); },
  },

  unlock_channel: {
    def: { description: 'Let everyone send messages in a channel again.', parameters: { type: 'object', properties: { channel: { type: 'string', description: 'Channel name or ID (optional)' } } } },
    async run({ message, args }) { return setLock(message, args, false); },
  },

  set_slowmode: {
    def: { description: 'Set slowmode in a text channel (0 turns it off).', parameters: { type: 'object', properties: { seconds: { type: 'integer', minimum: 0, maximum: 21600 }, channel: { type: 'string', description: 'Channel name or ID (optional)' } }, required: ['seconds'] } },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.ManageChannels)) return 'Denied: you do not have the Manage Channels permission.';
      if (!H.botCan(message.guild, P.ManageChannels)) return 'I do not have the Manage Channels permission.';
      const ch = await channelOrHere(message, args.channel, 'text');
      if (ch.error) return ch.error;
      const s = Math.min(21600, Math.max(0, num(args.seconds) || 0));
      await ch.channel.setRateLimitPerUser(s, H.auditReason(message));
      return s ? `Slowmode in #${ch.channel.name} set to ${s} second(s).` : `Slowmode in #${ch.channel.name} turned off.`;
    },
  },

  send_channel_message: {
    def: { description: 'Send a message as the bot in a channel.', parameters: { type: 'object', properties: { channel: { type: 'string', description: 'Channel name or ID' }, text: { type: 'string' } }, required: ['channel', 'text'] } },
    async run({ message, args }) {
      if (!H.speakerCan(message, P.ManageMessages)) return 'Denied: you need the Manage Messages permission to make me post.';
      const r = H.resolveChannel(message.guild, args.channel, 'any');
      if (r.error) return r.error;
      if (!r.channel.permissionsFor(message.guild.members.me)?.has([P.ViewChannel, P.SendMessages])) return 'I cannot send messages in that channel.';
      await r.channel.send({ content: str(args.text, 1500).replace(/@(everyone|here)/gi, '@\u200b$1'), allowedMentions: { parse: [] } });
      return `Posted in #${r.channel.name}.`;
    },
  },

  // ---- Voice -------------------------------------------------------------
  move_member_voice: {
    def: { description: 'Move a member who is in a voice channel to another voice channel.', parameters: { type: 'object', properties: { user: userProp, channel: { type: 'string', description: 'Voice channel name or ID' } }, required: ['user', 'channel'] } },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.MoveMembers, 'Move Members');
      if (t.error) return t.error;
      if (!t.member.voice.channel) return `${tag(t.member)} is not in a voice channel.`;
      const r = H.resolveChannel(message.guild, args.channel, 'voice');
      if (r.error) return r.error;
      await t.member.voice.setChannel(r.channel, H.auditReason(message));
      return `Moved ${tag(t.member)} to ${r.channel.name}.`;
    },
  },

  disconnect_member_voice: {
    def: { description: 'Disconnect a member from their voice channel.', parameters: { type: 'object', properties: { user: userProp }, required: ['user'] } },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.MoveMembers, 'Move Members');
      if (t.error) return t.error;
      if (!t.member.voice.channel) return `${tag(t.member)} is not in a voice channel.`;
      await t.member.voice.disconnect(H.auditReason(message));
      return `Disconnected ${tag(t.member)} from voice.`;
    },
  },

  mute_member_voice: {
    def: { description: 'Server-mute or unmute a member in voice.', parameters: { type: 'object', properties: { user: userProp, muted: { type: 'boolean' } }, required: ['user', 'muted'] } },
    async run({ message, args }) {
      const t = await getTarget(message, args.user, P.MuteMembers, 'Mute Members');
      if (t.error) return t.error;
      if (!t.member.voice.channel) return `${tag(t.member)} is not in a voice channel.`;
      await t.member.voice.setMute(!!args.muted, H.auditReason(message));
      return `${args.muted ? 'Muted' : 'Unmuted'} ${tag(t.member)} in voice.`;
    },
  },

  member_info: {
    def: { description: 'Show facts about a member: roles, join date, timeout state, voice channel.', parameters: { type: 'object', properties: { user: userProp }, required: ['user'] } },
    async run({ message, args }) {
      const r = await H.resolveMember(message, args.user);
      if (r.error) return r.error;
      const m = r.member;
      return JSON.stringify({
        name: tag(m), joined: m.joinedAt?.toISOString().slice(0, 10), account_created: m.user.createdAt.toISOString().slice(0, 10),
        top_role: m.roles.highest.name, roles: [...m.roles.cache.values()].filter(x => x.id !== message.guild.id).slice(0, 15).map(x => x.name),
        timed_out: !!(m.communicationDisabledUntilTimestamp && m.communicationDisabledUntilTimestamp > Date.now()),
        in_voice: m.voice.channel?.name || null, is_bot: m.user.bot,
      });
    },
  },

  // ---- Automations -------------------------------------------------------
  create_automation: {
    def: {
      description: 'Create an automation that runs by itself later, for example "greet people who join voice", "welcome new members", "delete messages with a banned word", or "say good morning every day at 9". Do not use this for one-time actions.',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'One short sentence describing the rule' },
          trigger: { type: 'string', enum: A.TRIGGERS, description: 'vc_join/vc_leave: someone joins/leaves a voice channel. member_join/member_leave: server join/leave. message_keyword: a message contains keywords. every_minutes / daily_at: a schedule.' },
          channel: { type: 'string', description: 'Optional filter: only this voice channel (vc triggers) or this text channel (message_keyword). Name or ID.' },
          keywords: { type: 'array', items: { type: 'string' }, description: 'For message_keyword: words or phrases to match' },
          minutes: { type: 'integer', description: 'For every_minutes: interval in minutes (5 to 1440)' },
          time: { type: 'string', description: 'For daily_at: 24-hour time HH:MM' },
          timezone: { type: 'string', description: 'For daily_at: IANA zone such as Asia/Kolkata (optional)' },
          actions: {
            type: 'array', minItems: 1, maxItems: 3,
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['send_message', 'dm_user', 'add_role', 'remove_role', 'timeout', 'delete_message', 'react'] },
                text: { type: 'string', description: 'Message text with placeholders {user} {username} {server} {channel} {membercount}. For react: the emoji.' },
                channel: { type: 'string', description: 'send_message only: channel name or ID. Leave empty to post where it happened.' },
                role: { type: 'string', description: 'Role name or ID for add_role / remove_role' },
                minutes: { type: 'integer', description: 'Timeout length in minutes' },
              },
              required: ['type'],
            },
          },
        },
        required: ['trigger', 'actions'],
      },
    },
    async run({ message, args }) {
      const r = await A.createRule(message, args);
      if (r.error) return `Failed: ${r.error}`;
      if (r.replaced) return `An automation for this already existed (#${r.replaced}), so I updated it instead of adding a second one. ${r.summary}`;
      return `Automation created. ${r.summary}${r.note ? ' ' + r.note : ''}`;
    },
  },

  list_automations: {
    def: { description: 'List this server automations.', parameters: { type: 'object', properties: {} } },
    async run({ message }) {
      const r = await A.listRules(message.guild);
      if (r.error) return r.error;
      return r.rules.length ? r.rules.map(x => `${x.summary} (ran ${x.runs} times)`).join('\n') : 'There are no automations yet.';
    },
  },

  stop_automation: {
    def: {
      description: 'STOP, remove or pause automations. Use this whenever the user says stop, do not, no more, turn off or disable something that happens automatically (for example "stop greeting people who join voice" -> trigger vc_join). Never create a new automation to stop one.',
      parameters: {
        type: 'object',
        properties: {
          number: { type: 'integer', description: 'The automation number, if the user gave one' },
          trigger: { type: 'string', enum: A.TRIGGERS, description: 'Stop every automation of this type, for example vc_join for voice greetings' },
          channel: { type: 'string', description: 'Optional: only automations tied to this channel' },
          keyword: { type: 'string', description: 'Optional: only keyword automations that use this word' },
          pause: { type: 'boolean', description: 'true = pause it (can be resumed); default is to delete it' },
          all: { type: 'boolean', description: 'true = stop ALL automations. Only if the user clearly says everything.' },
        },
      },
    },
    async run({ message, args }) {
      const r = await A.stopRules(message, args);
      if (r.error) return r.error;
      return `${r.paused ? 'Paused' : 'Deleted'} ${r.count} automation(s):\n${r.summaries.join('\n')}`;
    },
  },

  delete_automation: {
    def: { description: 'Delete an automation by its number.', parameters: { type: 'object', properties: { number: { type: 'integer' } }, required: ['number'] } },
    async run({ message, args }) {
      const r = await A.deleteRule(message, args.number);
      return r.error ? r.error : `Deleted automation ${r.summary}`;
    },
  },

  toggle_automation: {
    def: { description: 'Pause or resume an automation by its number.', parameters: { type: 'object', properties: { number: { type: 'integer' }, enabled: { type: 'boolean' } }, required: ['number', 'enabled'] } },
    async run({ message, args }) {
      const r = await A.toggleRule(message, args.number, args.enabled);
      return r.error ? r.error : `Updated automation ${r.summary}`;
    },
  },

  // ---- Personal Assistant & Boss Controls (OWNER_ID) ---------------------
  remember_fact: {
    def: {
      description: 'Save a persistent personal fact or preference about the boss so Nova always remembers it.',
      parameters: { type: 'object', properties: { text: { type: 'string', description: 'Fact or preference to remember' } }, required: ['text'] },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can save personal long-term memories.';
      const r = await OA.addMemory('fact', args.text);
      return r.error ? r.error : `Remembered [#${r.item.n}]: ${r.item.text}`;
    },
  },

  add_task: {
    def: {
      description: 'Add a personal task or note for the boss.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          kind: { type: 'string', enum: ['task', 'note'] },
        },
        required: ['text'],
      },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can manage personal tasks.';
      const r = await OA.addMemory(args.kind === 'note' ? 'note' : 'task', args.text);
      return r.error ? r.error : `Saved ${r.item.kind} [#${r.item.n}]: ${r.item.text}`;
    },
  },

  list_memories: {
    def: {
      description: 'List the boss saved facts, notes, or open tasks.',
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['all', 'fact', 'note', 'task'] } } },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can view personal memories.';
      const kind = !args.kind || args.kind === 'all' ? null : args.kind;
      const items = await OA.listMemories(kind, false);
      if (!items.length) return 'Nothing saved yet.';
      return items.map(i => `#${i.n} [${i.kind}]: ${i.text}`).join('\n');
    },
  },

  complete_task: {
    def: {
      description: 'Mark a personal task as completed by its number.',
      parameters: { type: 'object', properties: { number: { type: 'integer' } }, required: ['number'] },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can complete tasks.';
      const r = await OA.completeTask(args.number);
      return r.error ? r.error : `Completed task #${r.item.n}: ${r.item.text}`;
    },
  },

  forget_memory: {
    def: {
      description: 'Delete a saved fact, note, or task by number or keyword.',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'Number or matching keyword' } }, required: ['query'] },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can delete personal memories.';
      const r = await OA.removeMemory(args.query);
      return r.error ? r.error : `Removed ${r.deleted} item(s).`;
    },
  },

  owner_briefing: {
    def: {
      description: 'Give the boss an executive briefing: missed mentions/defense alerts, open tasks, reminders, and recent security events.',
      parameters: { type: 'object', properties: { hours: { type: 'integer', minimum: 1, maximum: 168 } } },
    },
    async run({ message, client, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can request the executive briefing.';
      const data = await OA.buildBriefing(client, message.guild?.id || null, args.hours || 24);
      return JSON.stringify(data);
    },
  },

  set_afk: {
    def: {
      description: 'Turn boss AFK mode on or off, or configure Auto-AFK idle minutes.',
      parameters: {
        type: 'object',
        properties: {
          afk: { type: 'boolean', description: 'true = set AFK, false = back online' },
          reason: { type: 'string', description: 'Optional AFK reason' },
          auto_afk_enabled: { type: 'boolean', description: 'Enable or disable automatic AFK on inactivity' },
          auto_afk_minutes: { type: 'integer', minimum: 5, maximum: 240, description: 'Minutes of inactivity before Auto-AFK triggers' },
        },
      },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can change AFK settings.';
      const patch = {};
      if (typeof args.auto_afk_enabled === 'boolean') patch.autoAfkEnabled = args.auto_afk_enabled;
      if (args.auto_afk_minutes != null) patch.autoAfkMinutes = Math.min(240, Math.max(5, num(args.auto_afk_minutes)));
      if (Object.keys(patch).length) await OA.saveProfile(patch);
      if (typeof args.afk === 'boolean') await OA.setAfk(args.afk, args.reason);
      const p = OA.getProfile();
      return `AFK is ${p.afk ? `ON (${p.afkReason || 'Away'})` : 'OFF'}. Auto-AFK: ${p.autoAfkEnabled ? `enabled (${p.autoAfkMinutes}m)` : 'disabled'}.`;
    },
  },

  configure_guardian: {
    def: {
      description: 'Configure Nova personal bodyguard (defending boss mentions), voice alerts, or boss name aliases.',
      parameters: {
        type: 'object',
        properties: {
          guardian_enabled: { type: 'boolean' },
          voice_announcements: { type: 'boolean' },
          add_alias: { type: 'string' },
          remove_alias: { type: 'string' },
        },
      },
    },
    async run({ message, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can configure the personal guardian.';
      const p = OA.getProfile();
      const aliases = new Set((p.aliases || []).map(a => a.toLowerCase()));
      if (args.add_alias) aliases.add(str(args.add_alias, 40).toLowerCase());
      if (args.remove_alias) aliases.delete(str(args.remove_alias, 40).toLowerCase());
      await OA.saveProfile({
        ...(typeof args.guardian_enabled === 'boolean' ? { guardianEnabled: args.guardian_enabled } : {}),
        ...(typeof args.voice_announcements === 'boolean' ? { voiceAnnouncements: args.voice_announcements } : {}),
        aliases: [...aliases],
      });
      const updated = OA.getProfile();
      return `Guardian: ${updated.guardianEnabled ? 'ON' : 'OFF'}, Voice alerts: ${updated.voiceAnnouncements ? 'ON' : 'OFF'}, Aliases: ${updated.aliases.join(', ') || 'none'}.`;
    },
  },

  announce_voice: {
    def: {
      description: 'Speak a short TTS voice announcement inside a voice channel (joins the speaker VC or specified VC if needed).',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What Nova should say aloud in voice' },
          channel: { type: 'string', description: 'Optional voice channel name or ID' },
        },
        required: ['text'],
      },
    },
    async run({ message, client, args }) {
      if (!message.guild) return 'No server selected.';
      if (!H.speakerCan(message, P.Speak) && !H.speakerCan(message, P.ManageGuild)) {
        return 'Denied: you need Speak or Manage Server permission.';
      }
      let vc = null;
      if (args.channel) {
        const r = H.resolveChannel(message.guild, args.channel, 'voice');
        if (r.error) return r.error;
        vc = r.channel;
      } else {
        vc = message.member?.voice?.channel || message.guild.members.me?.voice?.channel || null;
      }
      if (!vc) return 'Join a voice channel or tell me which voice channel to announce in.';
      const res = await VA.speakInVC(message.guild, vc, str(args.text, 450), client);
      return res.error ? `Failed: ${res.error}` : `Spoke announcement in ${vc.name}.`;
    },
  },

  list_servers: {
    def: { description: 'List Discord servers the bot is in (useful in DM command center).', parameters: { type: 'object', properties: {} } },
    async run({ message, client }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can list all servers.';
      const activeId = message.guild?.id;
      return [...client.guilds.cache.values()]
        .map(g => `${g.id === activeId ? '* ' : ''}${g.name} (${g.id}, ${g.memberCount} members)`)
        .join('\n') || 'No servers.';
    },
  },

  switch_server: {
    def: {
      description: 'Switch the active target server for DM commands.',
      parameters: { type: 'object', properties: { server: { type: 'string', description: 'Server name or ID' } }, required: ['server'] },
    },
    async run({ message, client, args }) {
      if (!H.isBotOwner(message.author.id)) return 'Only my boss (OWNER_ID) can switch target server.';
      const g = OA.resolveTargetGuild(client, args.server);
      if (!g) return `No server matching "${args.server}" found.`;
      await OA.saveProfile({ activeGuildId: g.id });
      return `Switched active server to **${g.name}** (${g.id}).`;
    },
  },
};

// ---- Shared implementations ---------------------------------------------

async function changeRole(message, args, add) {
  const { guild } = message;
  if (!H.speakerCan(message, P.ManageRoles)) return 'Denied: you do not have the Manage Roles permission.';
  if (!H.botCan(guild, P.ManageRoles)) return 'I do not have the Manage Roles permission.';
  const m = await H.resolveMember(message, args.user);
  if (m.error) return m.error;
  const r = H.resolveRole(guild, args.role);
  if (r.error) return r.error;
  const block = H.roleBlock(message, r.role);
  if (block) return `Denied: ${block}`;
  if (m.member.id !== message.author.id && !H.isGuildOwner(message) && !H.isBotOwner(message.author.id)
      && message.member.roles.highest.comparePositionTo(m.member.roles.highest) <= 0) return 'Denied: that member has an equal or higher role than you.';
  if (!m.member.manageable && m.member.id !== guild.members.me.id) return 'I cannot edit the roles of that member.';
  if (add) await m.member.roles.add(r.role, H.auditReason(message));
  else await m.member.roles.remove(r.role, H.auditReason(message));
  return `${add ? 'Gave' : 'Removed'} the role ${r.role.name} ${add ? 'to' : 'from'} ${tag(m.member)}.`;
}

async function channelOrHere(message, query, kind) {
  if (!query) {
    if (!message.channel?.guild) return { error: 'In DMs, specify which server channel name or ID.' };
    return { channel: message.channel };
  }
  return H.resolveChannel(message.guild, query, kind);
}

async function setLock(message, args, lock) {
  if (!H.speakerCan(message, P.ManageChannels)) return 'Denied: you do not have the Manage Channels permission.';
  if (!H.botCan(message.guild, P.ManageChannels)) return 'I do not have the Manage Channels permission.';
  const c = await channelOrHere(message, args.channel, 'text');
  if (c.error) return c.error;
  await c.channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: lock ? false : null }, { reason: H.auditReason(message) });
  return lock ? `Locked #${c.channel.name}. Nobody without a special role can send messages.` : `Unlocked #${c.channel.name}.`;
}

module.exports = { TOOLS: { ...TOOLS, ...require('./novaFullAccess').TOOLS } };
