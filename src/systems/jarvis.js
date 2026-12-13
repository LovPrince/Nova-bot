/**
 * jarvis - lets the AI DO things from normal chat.
 *
 * Flow: message -> AI decides if a tool is needed -> tool runs as the SPEAKER
 *       (their real Discord permissions) -> AI answers in a Jarvis voice.
 *
 * Add your own tools in TOOLS below. Each tool has:
 *   def:    what the AI sees (name, description, parameters)
 *   silent: true when the tool already posts its own reply (music commands)
 *   run:    async ({ message, client, args }) => string   (the result the AI reads)
 */
const { PermissionFlagsBits } = require('discord.js');
const AI = require('./aiEngine');
const OA = require('./ownerAssistant');

const MAX_TOOL_CALLS = 5;
const MAX_TOOL_ROUNDS = 5;
const TOOL_TIMEOUT_MS = 25_000;
const USER_COOLDOWN_MS = 2500;
const MAX_REMINDERS_PER_USER = 5;

const lastUse = new Map();
const reminders = new Map(); // userId -> count of active reminders (non-owner fallback)

// For the user's own message we keep @mentions (Nova needs them to know who you mean).
const cleanUser = (t, n = 1500) => String(t ?? '').replace(/@(everyone|here)/gi, '@\u200b$1').slice(0, n).trim();
const clean = (t, n = 300) => String(t ?? '').replace(/@(everyone|here)/gi, '@\u200b$1').replace(/<@[&!]?\d+>/g, '').slice(0, n).trim();
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('That took too long')), ms))]);

// -- Tools ----------------------------------------------------
const MUSIC_ACTIONS = ['skip', 'stop', 'pause', 'resume', 'previous', 'queue', 'nowplaying', 'leave'];

const TOOLS = {
  play_music: {
    silent: true,
    def: {
      description: 'Play a song or add it to the queue. The user must be in a voice channel.',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'Song name, artist, or a link' } }, required: ['query'] },
    },
    async run({ message, client, args }) {
      const q = clean(args.query, 200);
      if (!q) return 'No song was given.';
      await client.commands.get('play').prefixExecute(message, q.split(/\s+/), client);
      return `Asked the music system to play "${q}".`;
    },
  },

  music_control: {
    silent: true,
    def: {
      description: 'Control music that is already playing.',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: MUSIC_ACTIONS } }, required: ['action'] },
    },
    async run({ message, client, args }) {
      if (!MUSIC_ACTIONS.includes(args.action)) return 'Unknown music action.';
      await client.prefixCommands.get(args.action).prefixExecute(message, [], client);
      return `Ran music action: ${args.action}.`;
    },
  },

  set_volume: {
    silent: true,
    def: {
      description: 'Set the music volume from 0 to 150.',
      parameters: { type: 'object', properties: { level: { type: 'integer', minimum: 0, maximum: 150 } }, required: ['level'] },
    },
    async run({ message, client, args }) {
      const lvl = Math.round(Number(args.level));
      if (!Number.isFinite(lvl)) return 'Invalid volume.';
      await client.prefixCommands.get('volume').prefixExecute(message, [String(Math.min(150, Math.max(0, lvl)))], client);
      return `Set volume to ${lvl}.`;
    },
  },

  set_reminder: {
    def: {
      description: 'Set a reminder after some minutes (persisted to database for the boss, can deliver in channel or DM).',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'integer', minimum: 1, maximum: 43200, description: 'Minutes from now (1 to 43200)' },
          text: { type: 'string', description: 'What to remind them about' },
          deliver_to: { type: 'string', enum: ['channel', 'dm'], description: 'Where to send the reminder' },
        },
        required: ['minutes', 'text'],
      },
    },
    async run({ message, args }) {
      const uid = message.author.id;
      const text = clean(args.text, 250) || 'your reminder';
      if (process.env.OWNER_ID && uid === process.env.OWNER_ID) {
        const deliverTo = !message.channel?.guild || args.deliver_to === 'dm' ? 'dm' : 'channel';
        const res = await OA.addReminder({
          guildId: message.guild?.id || null,
          channelId: message.channel?.id || null,
          deliverTo,
          text,
          minutes: args.minutes,
        });
        if (res.error) return res.error;
        return `Persistent reminder set for ${res.minutes} minute(s) (${deliverTo}): "${text}".`;
      }
      const mins = Math.min(1440, Math.round(Number(args.minutes)));
      if (!Number.isFinite(mins) || mins < 1) return 'Minutes must be between 1 and 1440.';
      if ((reminders.get(uid) || 0) >= MAX_REMINDERS_PER_USER) return `Too many active reminders (limit ${MAX_REMINDERS_PER_USER}).`;
      reminders.set(uid, (reminders.get(uid) || 0) + 1);
      setTimeout(async () => {
        reminders.set(uid, Math.max(0, (reminders.get(uid) || 1) - 1));
        await message.channel.send({ content: `\u23F0 <@${uid}> reminder: ${text}`, allowedMentions: { users: [uid] } }).catch(() => {});
      }, mins * 60_000).unref?.();
      return `Reminder set for ${mins} minute(s) from now: "${text}".`;
    },
  },

  server_info: {
    def: { description: 'Get basic facts about this Discord server.', parameters: { type: 'object', properties: {} } },
    async run({ message }) {
      const g = message.guild;
      if (!g) return 'No server selected.';
      return JSON.stringify({
        name: g.name, members: g.memberCount, channels: g.channels.cache.size, roles: g.roles.cache.size,
        boosts: g.premiumSubscriptionCount ?? 0, created: g.createdAt?.toISOString().slice(0, 10),
      });
    },
  },

  bot_status: {
    def: { description: 'Get the bot status: latency, uptime, memory and server count.', parameters: { type: 'object', properties: {} } },
    async run({ client }) {
      return JSON.stringify({
        websocket_ping_ms: Math.round(client.ws.ping), uptime_minutes: Math.round(client.uptime / 60000),
        memory_mb: Math.round(process.memoryUsage().rss / 1048576), servers: client.guilds.cache.size,
      });
    },
  },

  purge_messages: {
    def: {
      description: 'Delete the most recent messages in this channel. Only works for people with Manage Messages.',
      parameters: { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 50 } }, required: ['count'] },
    },
    async run({ message, args }) {
      if (!message.channel?.guild) return 'Cannot bulk-delete messages inside DMs.';
      if (!message.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) return 'Denied: the user does not have Manage Messages.';
      const me = message.guild.members.me;
      if (!message.channel.permissionsFor(me)?.has(PermissionFlagsBits.ManageMessages)) return 'Denied: the bot lacks Manage Messages in this channel.';
      const n = Math.min(50, Math.max(1, Math.round(Number(args.count)) || 0));
      const done = await message.channel.bulkDelete(n, true);
      return `Deleted ${done.size} message(s). Messages older than 14 days cannot be removed.`;
    },
  },
};

// Moderation + automation tools live in novaTools.js
Object.assign(TOOLS, require('./novaTools').TOOLS);

const TOOL_DEFS = Object.entries(TOOLS).map(([name, t]) => ({ type: 'function', function: { name, ...t.def } }));

// -- Main entry -----------------------------------------------
async function buildContextMessage(message, targetGuild) {
  let replied = null;
  if (message.reference?.messageId) {
    replied = await message.fetchReference().catch(() => null);
  }
  if (message.guild || !targetGuild) {
    if (replied) message._repliedMessage = replied;
    return message;
  }
  const ownerMember = targetGuild.members.cache.get(message.author.id)
    || await targetGuild.members.fetch(message.author.id).catch(() => null);
  return Object.create(message, {
    guild: { value: targetGuild, configurable: true },
    member: { value: ownerMember, configurable: true },
    _repliedMessage: { value: replied, configurable: true },
  });
}

async function respond(message, client, text, options = {}) {
  const targetGuild = message.guild || options.targetGuild || null;
  const ctxMessage = await buildContextMessage(message, targetGuild);
  const gId = targetGuild?.id || 'dm';
  const uId = message.author.id;
  const name = ctxMessage.member?.displayName || message.author.globalName || message.author.username;

  const now = Date.now();
  if (now - (lastUse.get(uId) || 0) < USER_COOLDOWN_MS) return;
  lastUse.set(uId, now);

  await message.channel.sendTyping().catch(() => {});

  const callMe = process.env.JARVIS_CALL_ME;
  const inVC = !!ctxMessage.member?.voice?.channel;
  const ownerCtx = await OA.getPromptContext(uId, targetGuild).catch(() => '');
  const modeCtx = message.guild
    ? `The server is "${message.guild.name}". The user is ${inVC ? '' : 'NOT '}in a voice channel.`
    : `You are chatting privately in Direct Messages (DM Remote Command Center).${targetGuild ? ` Current target server is "${targetGuild.name}".` : ' Bot is not in any server.'}`;

  const ref = ctxMessage._repliedMessage;
  let replyCtx = '';
  if (ref) {
    const refText = cleanUser(ref.content, 300) || '[attachment/embed]';
    if (ref.author?.id === client.user?.id) {
      replyCtx = `\nReplying to Nova's earlier message: "${refText}"`;
    } else if (ref.author) {
      replyCtx = `\nReply target: ${ref.author.tag} (user ID ${ref.author.id}), who wrote: "${refText}" — if the speaker says "him/her/them/this guy/target", act on user ID ${ref.author.id}.`;
    }
  }

  const system = `${AI.getSystemPrompt(gId, 'jarvis')}\n\nContext: the current time is ${new Date().toUTCString()}. ${modeCtx}${callMe ? ` Address the user as "${callMe}".` : ''}${replyCtx}${ownerCtx ? `\n\n${ownerCtx}` : ''}`;

  const memKey = message.guild ? `${uId}:nova` : `${uId}:nova-dm`;
  AI.pushMemory(gId, memKey, 'user', `[${name}]: ${cleanUser(text)}`);
  const history = [...AI.getMemory(gId, memKey)];

  try {
    const convo = [{ role: 'system', content: system }, ...history];
    let lastMsg = null;
    const allResults = [];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const msg = await AI.rawChat(convo, { tools: TOOL_DEFS, maxTokens: 450 });
      lastMsg = msg;
      const calls = msg?.tool_calls?.slice(0, MAX_TOOL_CALLS) || [];
      if (!calls.length) break;

      convo.push(msg);
      for (const call of calls) {
        const tool = TOOLS[call.function?.name];
        let args = {};
        try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* keep {} */ }
        let result;
        try {
          result = tool
            ? await withTimeout(tool.run({ message: ctxMessage, client, args }), tool.timeoutMs || TOOL_TIMEOUT_MS)
            : 'Unknown tool.';
        } catch (e) {
          console.error(`[Jarvis] tool ${call.function?.name} failed:`, e.message);
          result = `Failed: ${e.message}`;
        }
        const clipped = String(result).slice(0, 1500);
        allResults.push({ call, tool, result: clipped });
        convo.push({ role: 'tool', tool_call_id: call.id, content: clipped });
      }

      // Music tools already post their own embed, so no extra follow-up round needed.
      if (round === 0 && allResults.every(r => r.tool?.silent && !/^Failed|Unknown/.test(r.result))) {
        AI.pushMemory(gId, memKey, 'assistant', `(${allResults.map(r => r.call.function.name).join(', ')} done)`);
        const spoken = msg.content?.trim();
        if (spoken) await message.reply(spoken).catch(() => {});
        return;
      }
    }

    let reply = lastMsg?.content?.trim();
    if (!reply && allResults.length) {
      const final = await AI.rawChat(convo, { maxTokens: 350 });
      reply = final?.content?.trim() || 'Done.';
    }
    if (!reply) throw new Error('empty reply');
    AI.pushMemory(gId, memKey, 'assistant', reply);
    await message.reply(reply).catch(() => {});
  } catch (e) {
    console.error('[Jarvis] error:', e.message);
    const hist = AI.getMemory(gId, memKey);
    if (hist.length && hist[hist.length - 1].role === 'user') hist.pop();
    await message.reply('My apologies, I seem to be having trouble reaching my systems. Do try again in a moment.').catch(() => {});
  }
}

module.exports = { respond, TOOLS };
