/**
 * messageCreate — Master Event Handler
 * Flow: Shadow Ban → Music Request Channel → AI Chat → BadWords/Phish/Links/Spam → Fingerprint → Reactions → Commands
 */
const { isShadowBanned, processShadowMessage } = require('../protection/shadowBan');
const { checkSpam }                            = require('../detection/spamDetector');
const { scanMessage }                          = require('../detection/linkScanner');
const { recordMessage }                        = require('../identity/fingerprint');
const { Guild, Member }                        = require('../storage/schemas');
const Ghost                                    = require('../monitoring/ghostMode');
const TimeMachine                              = require('../intelligence/timeMachine');
const config                                   = require('../../config.json');
const AI                                       = require('../systems/aiEngine');
const OA                                       = require('../systems/ownerAssistant');
const OwnerGuardian                            = require('../systems/ownerGuardian');
const { trackMessage }                         = require('../detection/ghostPing');
const { grantMessageXP }                       = require('../commands/community/community');

const mongoose = require('mongoose');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { REACTIONS: GOD_REACTIONS, buildReactionPayload } = require('../commands/fun/gif');
const { getCachedGuildConfig, queueMessageStats } = require('../core/cache');

const URL_MATCH_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+|discord\.gg\/[^\s]+)/i;

// ── Nova (Jarvis mode) + normal AI-channel chat ─────────────
const WAKE_WORD = (process.env.WAKE_WORD || 'nova').trim().toLowerCase();
const WAKE_RE = new RegExp(`^\\s*(?:(?:hey|hi|hello|yo|ok|okay)[\\s,]+)?${WAKE_WORD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s,:!.\\-]*(.*)$`, 'is');

/** Returns the text after the wake word ('' if only the name), or null if it isn't a wake-word message. */
function matchWake(content) {
  const m = WAKE_RE.exec(content || '');
  return m ? m[1].trim() : null;
}

const { isBotOwner, ownerIds } = require('../systems/novaHelpers');
const novaAllowed = (message) => process.env.NOVA_OWNER_ONLY !== 'true' || isBotOwner(message.author.id);

// Owner-only mode ignores other people silently in Discord, but explains itself once in the console.
const _warned = new Set();
function _explainIgnored(message) {
  if (_warned.has(message.author.id)) return;
  _warned.add(message.author.id);
  console.warn(`[Nova] Ignored "${message.author.username}" (user ID ${message.author.id}): NOVA_OWNER_ONLY is on and this ID is not an owner. To allow this user, add ${message.author.id} to NOVA_OWNERS in .env (separate several IDs with commas), or remove NOVA_OWNER_ONLY.`);
}
if (process.env.NOVA_OWNER_ONLY === 'true' && ownerIds().size === 0) {
  console.warn('[Nova] NOVA_OWNER_ONLY is on but no owner IDs are set, so Nova will ignore everyone. Set OWNER_ID (and optionally NOVA_OWNERS) to Discord user IDs.');
}

if (process.env.NOVA_OWNER_ONLY === 'true' && !process.env.OWNER_ID) {
  console.warn('[Nova] NOVA_OWNER_ONLY is on but OWNER_ID is not set, so Nova will ignore everyone. Set OWNER_ID to your Discord user ID.');
}

// Normal chat: used in the AI chat channel. No actions, just a friendly conversation.
async function _channelChat(message, text) {
  const reply = await AI.chatReply(message.guild.id, message.author.id, message.author.username, text, process.env.AI_CHANNEL_MODE || 'friend');
  if (reply) await message.reply(reply).catch(() => {});
}

// Nova: the Jarvis-style assistant that can do things (music, reminders, info...).
async function _novaRespond(message, client, text) {
  if (!novaAllowed(message)) return _channelChat(message, text || 'hi');
  if (!text) return void await message.reply('At your service. What do you need?').catch(() => {});
  await message.channel.sendTyping().catch(() => {});
  if (AI.supportsTools()) return require('../systems/jarvis').respond(message, client, text);
  const reply = await AI.chatReply(message.guild.id, message.author.id, message.author.username, text, 'jarvis');
  if (reply) await message.reply(reply).catch(() => {});
}

module.exports = {
  async execute(message, client) {
    if (message.author.bot) return;

    const isOwner = !!process.env.OWNER_ID && message.author.id === process.env.OWNER_ID;
    if (isOwner) OA.recordOwnerActivity(client, message).catch(() => {});

    // ── DM Remote Command Center (OWNER_ID only) ───────────────
    if (!message.guild) {
      if (!isOwner) return;
      const raw = (message.content || '').trim();
      if (!raw) return;
      const wake = matchWake(raw);
      const query = wake !== null ? (wake || 'At your service.') : raw;
      await message.channel.sendTyping().catch(() => {});
      const targetGuild = OA.resolveTargetGuild(client);
      if (AI.supportsTools()) {
        return require('../systems/jarvis').respond(message, client, query, { targetGuild });
      }
      const reply = await AI.chatReply(targetGuild?.id || 'dm', message.author.id, message.author.username, query, 'jarvis');
      if (reply) await message.reply(reply).catch(() => {});
      return;
    }

    const { guild, member, channel, author, content } = message;
    const gId = guild.id;
    const uId = author.id;

    // ── 1. Shadow Ban Check (FIRST — highest priority) ───────
    if (isShadowBanned(gId, uId)) {
      await processShadowMessage(message);
      return; // stop ALL further processing for shadow banned
    }

    // ── Track pings for ghost ping detection ─────────────────
    trackMessage(message);

    // ── Grant message XP (with 1 min cooldown) ───────────────
    grantMessageXP(uId, gId, guild).catch(() => {});

    // ── Load cached guild config (instant RAM lookup) ─────────
    const gCfg = await getCachedGuildConfig(gId);
    const am   = gCfg?.automod;

    // ── 2. Hydra-style Music Request Channel ──────────────────
    if (gCfg?.music?.channelId && channel.id === gCfg.music.channelId) {
      const vm = require('../systems/voiceManager');
      await vm.handleMusicChannelMessage(message, client).catch(err => {
        console.error('[MusicChannel]', err.message);
      });
      return;
    }

    // ── 3. AI Auto-Channel (PRIORITY — before security checks) ─
    if (gCfg?.aiChatChannelId && channel.id === gCfg.aiChatChannelId) {
      await message.channel.sendTyping().catch(() => {});
      await _channelChat(message, content);
      return;
    }

    // Determine whether this user/channel/role bypasses automod filters
    const isAdminOrOwner = uId === guild.ownerId || uId === process.env.OWNER_ID ||
      member?.permissions?.has(PermissionFlagsBits.Administrator);
    const isWhitelisted = isAdminOrOwner || gCfg?.whitelist?.includes(uId);
    const isIgnored     = isWhitelisted ||
      am?.ignoredRoles?.some(r => member?.roles?.cache?.has(r)) ||
      am?.ignoredChs?.includes(channel.id);

    // ── Security & AutoMod Pipeline (skip for whitelisted/ignored) ─
    try {
    if (!isIgnored && am?.enabled !== false) {
      // Track first message (for risk profiling)
      const mData = mongoose.connection.readyState === 1
        ? await Member.findOne({ userId: uId, guildId: gId }).catch(() => null)
        : null;
      if (mData && !mData.hasPostedFirst) {
        const hasLink = /(https?:\/\/|www\.)/i.test(content);
        await Member.findOneAndUpdate(
          { userId: uId, guildId: gId },
          { hasPostedFirst: true, firstMsgWasLink: hasLink },
          { upsert: true }
        ).catch(() => {});
      }

      // Bad words filter
      if (am?.badWords?.length) {
        const lower = content.toLowerCase();
        const hit = am.badWords.find(w => w && lower.includes(w));
        if (hit) {
          await message.delete().catch(() => {});
          const warnMsg = await channel.send(`🚫 ${author} — That word is not allowed here.`).catch(() => null);
          if (warnMsg) setTimeout(() => warnMsg.delete().catch(() => {}), 5000);
          return;
        }
      }

      // Phishing scan
      if (am?.antiPhish !== false) {
        const phish = scanMessage(message);
        if (phish.detected) {
          await message.delete().catch(() => {});
          await Member.findOneAndUpdate({ userId: uId, guildId: gId }, { $inc: { suspiciousLinks: 1 } }, { upsert: true }).catch(() => {});
          await Guild.findOneAndUpdate({ guildId: gId }, { $inc: { 'stats.phishBlocked': 1 } }).catch(() => {});
          TimeMachine.record(gId, 'phish', { executor: author, extra: phish }, client);

          if (phish.severity === 'critical') {
            await member?.ban({ reason: `🎣 Phishing: ${phish.reason}` }).catch(() => {});
            channel.send(`🎣 **${author.tag}** banned for posting a phishing link.`).then(m => setTimeout(() => m.delete().catch(() => {}), 8000)).catch(() => {});
            return;
          }
          await member?.timeout(10 * 60 * 1000, `Phishing: ${phish.reason}`).catch(() => {});
          channel.send(`⚠️ ${author} — Suspicious link removed! **${phish.reason}**`).then(m => setTimeout(() => m.delete().catch(() => {}), 6000)).catch(() => {});
          return;
        }
      }

      // Anti-Links check (respects linkWhitelist, ignores music links if in voice channel context? no, general text)
      if (am?.antiLinks === true && URL_MATCH_REGEX.test(content)) {
        const whitelist = am.linkWhitelist || [];
        const urls = content.match(/(https?:\/\/[^\s]+|www\.[^\s]+)/gi) || [];
        const hasDisallowed = urls.some(u => !whitelist.some(w => u.toLowerCase().includes(w.toLowerCase())));
        if (hasDisallowed || /discord\.gg\//i.test(content)) {
          await message.delete().catch(() => {});
          const reply = await channel.send(`🔗 ${author} — External links are not allowed here.`).catch(() => null);
          if (reply) setTimeout(() => reply.delete().catch(() => {}), 5000);
          return;
        }
      }

      // Spam Detection (respects guild automod toggles)
      if (am?.antiSpam !== false || am?.antiCaps !== false || am?.antiMention !== false) {
        const spam = checkSpam(message, client.state, am || {});
        if (spam.detected) {
          await message.delete().catch(() => {});
          await Member.findOneAndUpdate({ userId: uId, guildId: gId }, { $inc: { spamFlags: 1 } }, { upsert: true }).catch(() => {});
          await Guild.findOneAndUpdate({ guildId: gId }, { $inc: { 'stats.spamBlocked': 1 } }).catch(() => {});
          TimeMachine.record(gId, 'spam', { executor: author, extra: spam }, client);

          const totalSpam  = (mData?.spamFlags || 0) + 1;
          const result     = await client.security.escalate(member, guild, spam.reason, totalSpam - 1);
          const reply      = await channel.send(`⚠️ ${author} — **${spam.reason}** | Action: **${result.action}** (${result.detail})`).catch(() => null);
          if (reply) setTimeout(() => reply.delete().catch(() => {}), 6000);
          return;
        }
      }
    }
    } catch (e) {
      // A database/pipeline hiccup must never block commands from running
      console.error('[Security pipeline]', e.message);
    }

    // ── 5. Activity + Fingerprint (High-speed batched) ────────
    queueMessageStats(gId, uId);
    recordMessage(message).catch(() => {});

    // ── 6. Ghost Mode: track admin commands ───────────────────
    if (content.startsWith(process.env.PREFIX || config.prefix || '!') && member?.permissions?.has(PermissionFlagsBits.Administrator)) {
      // fire-and-forget: logging must never delay the command itself
      Promise.resolve(Ghost.onAdminCommand(guild, author, content.split(' ')[0], null, client)).catch(() => {});
    }

    // ── 7. OwO / UwU / God Reaction Triggers (e.g. "owo hug @user") ─
    const owoMatch = /^(?:owo|uwu|god)\s+([a-z]+)/i.exec(content);
    if (owoMatch && GOD_REACTIONS[owoMatch[1].toLowerCase()]) {
      await _handleGodReaction(message, client);
      return;
    }

    // ── 8. Mention Prefix (@Bot hug @user or @Bot chat) ──────
    const mentionPrefix     = `<@${client.user.id}>`;
    const mentionPrefixNick = `<@!${client.user.id}>`;
    if (content.startsWith(mentionPrefix) || content.startsWith(mentionPrefixNick)) {
      const withoutMention = content
        .replace(mentionPrefixNick, '')
        .replace(mentionPrefix, '')
        .trim();

      const mentionOwo = /^(?:owo|uwu|god)\s+([a-z]+)/i.exec(withoutMention);
      if (mentionOwo && GOD_REACTIONS[mentionOwo[1].toLowerCase()]) {
        await _handleGodReaction(message, client, withoutMention, true);
        return;
      }

      const firstWord = withoutMention.split(/\s+/)[0]?.toLowerCase();
      if (firstWord && GOD_REACTIONS[firstWord]) {
        await _handleGodReaction(message, client, `owo ${withoutMention}`, true);
        return;
      }

      if (withoutMention) {
        const lower = withoutMention.toLowerCase().trim();

        if (lower.startsWith('roast me') || lower.startsWith('roast ')) {
          await message.channel.sendTyping().catch(() => {});
          const targetName = lower.replace(/^roast (me)?/, '').trim() || author.username;
          const reply = await AI.roast(gId, targetName || author.username);
          return message.reply(reply).catch(() => {});
        }

        if (lower.startsWith('motivate me') || lower.startsWith('motivate ')) {
          await message.channel.sendTyping().catch(() => {});
          const reply = await AI.motivate(gId, author.username);
          return message.reply(reply).catch(() => {});
        }

        if (lower === 'who am i' || lower === 'whoami') {
          await message.channel.sendTyping().catch(() => {});
          const reply = await AI.whoAmI(gId, member || { user: author, roles: { cache: [] } });
          return message.reply(reply).catch(() => {});
        }

        await message.channel.sendTyping().catch(() => {});
        return _novaRespond(message, client, withoutMention);
      }

      const theme = require('../ui/theme');
      const helpEmbed = new EmbedBuilder()
        .setColor(theme.COLORS.primary)
        .setTitle('🎀 Hey there, cutie! ⋆｡°✩')
        .setDescription(
          `${theme.LINE}\n` +
          'Use **slash commands** (`/`), or quick prefix ones like `!play`, `!skip`, `!vcmute`!\n' +
          'Tap `/help` to open the **Royal Command Salon** 💜\n\n' +
          `💬 Chat with me: \`@${client.user.username} how are you?\`\n` +
          `🪄 Or say: \`Nova play a song\``
        )
        .setFooter({ text: `${theme.ICONS.crown} ${theme.BRAND} • Royal Purple Edition` });
      await message.reply({ embeds: [helpEmbed] }).catch(() => {});
      return;
    }

    // ── 9. !reaction prefix (e.g. !hug @user, !dance, !cry) ────
    const prefix = gCfg?.prefix || process.env.PREFIX || config.prefix || '!';
    if (content.startsWith(prefix)) {
      const withoutPrefix = content.slice(prefix.length).trim();
      const firstWord     = withoutPrefix.split(' ')[0]?.toLowerCase();
      if (firstWord && Object.keys(GOD_REACTIONS).includes(firstWord)) {
        await _handleGodReaction(message, client, `god ${withoutPrefix}`);
        return;
      }
    }

    // ── 9b. Wake word: "Nova play sahana", "hey nova remind me..." ─
    if (!content.startsWith(prefix)) {
      const wakeText = matchWake(content);
      if (wakeText !== null) {
        if (!novaAllowed(message)) {
          _explainIgnored(message);                    // owner-only mode: tell the CONSOLE why
        } else {
          try {
            await _novaRespond(message, client, wakeText);
          } catch (e) {
            console.error('[Nova] failed:', e);
            await message.reply('Nova hit an error. The details are in the bot console.').catch(() => {});
          }
          return;
        }
      }
    }

    // ── 9c. Owner Bodyguard: defend boss mentions / AFK screening ─
    if (!content.startsWith(prefix)) {
      if (await OwnerGuardian.handleMessage(message, client)) return;
    }

    // ── 10. Mood Detection (only when explicitly enabled) ──────
    if (gCfg?.aiMoodDetection === true && AI.isReady()) {
      const mood = AI.detectMood(content);
      if (mood === 'hype') {
        const hypeEmojis = ['🔥', '💯', '🚀', '👑', '⚡'];
        await message.react(hypeEmojis[Math.floor(Math.random() * hypeEmojis.length)]).catch(() => {});
      } else if (mood === 'toxic' && !isIgnored) {
        const reply = await AI.moodReply(gId, content).catch(() => null);
        if (reply) await message.reply(reply).catch(() => {});
      }
    }

    // ── 11. Prefix Command dispatch ───────────────────────────
    await _handleCommand(message, client, prefix);
  },
};

const PREFIX_ALIASES = {
  p:          'play',
  j:          'join',
  summon:     'join',
  np:         'nowplaying',
  q:          'queue',
  s:          'skip',
  prev:       'previous',
  vol:        'volume',
  dc:         'leave',
  disconnect: 'leave',
  vm:         'vcmute',
  vd:         'vcdrag',
  drag:       'vcdrag',
  mutevc:     'vcmute',
};

async function _handleCommand(message, client, prefix = config.prefix || '!') {
  const content = message.content;
  if (!content.startsWith(prefix)) return;

  const args    = content.slice(prefix.length).trim().split(/\s+/);
  const rawName = args.shift()?.toLowerCase();
  if (!rawName) return;

  const resolvedName = PREFIX_ALIASES[rawName] || rawName;
  const cmd = client.commands.get(resolvedName) || client.prefixCommands?.get(resolvedName);
  if (!cmd) return;

  // Commands with their own prefix handler keep using it; every other slash command
  // runs through the generic adapter so that ALL commands work with the prefix.
  if (!cmd.prefixExecute) {
    if (typeof cmd.execute !== 'function' || !cmd.data) return;
    const rest = content.slice(prefix.length).trim().slice(rawName.length).trim();
    try {
      await require('../core/prefixAdapter').runPrefixCommand(message, cmd, rest, client, prefix, resolvedName);
    } catch (e) {
      console.error(`[PREFIX CMD ERROR] ${prefix}${rawName}:`, e);
      message.reply('❌ Something went wrong running that command. It has been logged.').catch(() => {});
    }
    return;
  }

  try {
    await cmd.prefixExecute(message, args, client, resolvedName);
  } catch (e) {
    console.error(`[PREFIX CMD ERROR] ${prefix}${rawName}:`, e);
    message.reply('❌ Something went wrong running that command. It has been logged.').catch(() => {});
  }
}

// ── OwO / Reaction Handler (with Reply-Target Support) ────────

async function _resolveReactionTarget(message, client, tailArgs, ignoreBotMention) {
  // 1. Explicit @mention in the reaction arguments (works even when @Bot was the prefix)
  const rawTail = tailArgs.join(' ');
  const explicitId = rawTail.match(/<@!?(\d{15,22})>/)?.[1];
  if (explicitId) {
    return message.mentions?.users?.get(explicitId)
      || await client.users.fetch(explicitId).catch(() => null);
  }

  const mentioned = message.mentions?.users?.find(u => !ignoreBotMention || u.id !== client.user?.id);
  if (mentioned) return mentioned;

  // 2. Reply-Target Support (replying to someone's message and typing e.g. "owo hug" or "!pat")
  if (message.reference?.messageId) {
    if (message.mentions?.repliedUser) return message.mentions.repliedUser;
    const refMsg = await message.fetchReference().catch(() => null);
    if (refMsg?.author) return refMsg.author;
  }

  // 3. Name / nickname lookup if they typed "owo hug alice" without pinging
  const q = rawTail.replace(/^@/, '').trim();
  if (q && message.guild) {
    const low = q.toLowerCase();
    let m = message.guild.members.cache.find(
      mem => mem.user.username.toLowerCase() === low || mem.displayName.toLowerCase() === low
    );
    if (!m) {
      const found = await message.guild.members.fetch({ query: q, limit: 1 }).catch(() => null);
      m = found?.first?.() || null;
    }
    if (m) return m.user;
  }

  return null;
}

async function _handleGodReaction(message, client, overrideContent = null, ignoreBotMention = false) {
  const text   = overrideContent ?? message.content;
  const args   = text.trim().split(/\s+/);
  const sub    = args[1]?.toLowerCase();
  const cfg    = GOD_REACTIONS[sub];
  const sender = message.author;

  if (!cfg) return;

  const target = cfg.solo
    ? null
    : await _resolveReactionTarget(message, client, args.slice(2), ignoreBotMention);

  if (!cfg.solo && !target) {
    return message.reply(`🎀 Mention someone or reply to their message! Example: \`owo ${sub} @user\``).catch(() => {});
  }

  const payload = await buildReactionPayload({
    sub,
    sender,
    target,
    guildId: message.guild?.id,
    client,
  });
  if (!payload) return;

  return message.channel.send(payload).catch(() => {});
}

module.exports._matchWake = matchWake;
