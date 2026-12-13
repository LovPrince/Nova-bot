/**
 * ╔══════════════════════════════════════════════════════════════╗
 *  🤖 /ai — AI Command Suite
 *
 *  Subcommands:
 *  /ai chat      — Talk to the AI chatbot
 *  /ai roast     — Get roasted (or roast someone)
 *  /ai motivate  — Motivation for you or someone else
 *  /ai whoami    — AI reads your Discord identity (funny)
 *  /ai mode      — Set the bot's personality for this server
 *  /ai clear     — Wipe your conversation memory
 *  /ai mod       — AI moderation check on a message
 *  /ai status    — Show current AI config
 * ╚══════════════════════════════════════════════════════════════╝
 */

const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const AI = require('../../systems/aiEngine');
const { fetchMember } = require('../../core/guildHelpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ai')
    .setDescription('🤖 AI-powered features')

    // ── Chat ──
    .addSubcommand(s => s
      .setName('chat')
      .setDescription('💬 Chat with the AI — it remembers your conversation')
      .addStringOption(o => o.setName('message').setDescription('What do you want to say?').setRequired(true)))

    // ── Roast ──
    .addSubcommand(s => s
      .setName('roast')
      .setDescription('💀 Get roasted by the AI')
      .addUserOption(o => o.setName('user').setDescription('Who to roast? (leave blank = you)')))

    // ── Motivate ──
    .addSubcommand(s => s
      .setName('motivate')
      .setDescription('🔥 Get a motivational message')
      .addUserOption(o => o.setName('user').setDescription('Who needs motivation? (leave blank = you)')))

    // ── Who Am I ──
    .addSubcommand(s => s
      .setName('whoami')
      .setDescription('🎭 Let the AI read your Discord identity (funny)')
      .addUserOption(o => o.setName('user').setDescription('Analyze someone else? (leave blank = you)')))

    // ── Mode ──
    .addSubcommand(s => s
      .setName('mode')
      .setDescription('🎨 Set the bot\'s personality for this server')
      .addStringOption(o => o
        .setName('personality')
        .setDescription('Choose a personality')
        .setRequired(true)
        .addChoices(
          { name: '🤖 Assistant — helpful & smart',     value: 'assistant' },
          { name: '😂 Funny — jokes & memes',           value: 'funny'     },
          { name: '💀 Savage — roasts & no filter',     value: 'savage'    },
          { name: '🌸 Anime — weeb energy',             value: 'anime'     },
          { name: '🎩 Strict — formal & professional',  value: 'strict'    },
        )))

    // ── Clear Memory ──
    .addSubcommand(s => s
      .setName('clear')
      .setDescription('🧹 Wipe your AI conversation memory — fresh start'))

    // ── AI Mod Check ──
    .addSubcommand(s => s
      .setName('mod')
      .setDescription('🛡️ Run AI moderation check on a message (intent detection)')
      .addStringOption(o => o.setName('message').setDescription('Message to analyze').setRequired(true)))

    // ── Status ──
    .addSubcommand(s => s
      .setName('status')
      .setDescription('📊 Show current AI system status')),

  async execute(interaction, client) {
    const sub    = interaction.options.getSubcommand();
    const gId    = interaction.guild.id;
    const uId    = interaction.user.id;
    const uName  = interaction.user.username;

    // ── /ai chat ──────────────────────────────────────────────
    if (sub === 'chat') {
      await interaction.deferReply();
      const userMsg = interaction.options.getString('message');
      const reply   = await AI.chatReply(gId, uId, uName, userMsg);
      const mode    = AI.getPersonality(gId);

      const modeEmoji = { assistant:'🤖', funny:'😂', savage:'💀', anime:'🌸', strict:'🎩' };

      return interaction.editReply({ embeds: [
        new EmbedBuilder()
          .setColor('#5865F2')
          .setAuthor({ name: `${modeEmoji[mode] || '🤖'} Guardian Angel AI`, iconURL: interaction.client.user.displayAvatarURL() })
          .setDescription(reply)
          .setFooter({ text: `${uName} • Personality: ${mode} • /ai mode to change` })
          .setTimestamp(),
      ]});
    }

    // ── /ai roast ─────────────────────────────────────────────
    if (sub === 'roast') {
      await interaction.deferReply();
      const target  = interaction.options.getUser('user') || interaction.user;
      const reply   = await AI.roast(gId, target.username);

      return interaction.editReply({ embeds: [
        new EmbedBuilder()
          .setColor('#ED4245')
          .setAuthor({ name: '💀 Guardian Angel Roasts', iconURL: interaction.client.user.displayAvatarURL() })
          .setDescription(reply)
          .setThumbnail(target.displayAvatarURL({ size: 128 }))
          .setFooter({ text: `${interaction.user.username} requested this roast 👀` })
          .setTimestamp(),
      ]});
    }

    // ── /ai motivate ──────────────────────────────────────────
    if (sub === 'motivate') {
      await interaction.deferReply();
      const target  = interaction.options.getUser('user') || interaction.user;
      const reply   = await AI.motivate(gId, target.username);

      return interaction.editReply({ embeds: [
        new EmbedBuilder()
          .setColor('#57F287')
          .setAuthor({ name: '🔥 Guardian Angel Motivates', iconURL: interaction.client.user.displayAvatarURL() })
          .setDescription(reply)
          .setThumbnail(target.displayAvatarURL({ size: 128 }))
          .setFooter({ text: `Keep going, ${target.username}! 💪` })
          .setTimestamp(),
      ]});
    }

    // ── /ai whoami ────────────────────────────────────────────
    if (sub === 'whoami') {
      await interaction.deferReply();
      const targetUser   = interaction.options.getUser('user') || interaction.user;
      const targetMember = await fetchMember(interaction.guild, targetUser.id);
      const reply        = await AI.whoAmI(gId, targetMember || { user: targetUser, roles: { cache: [] } });

      return interaction.editReply({ embeds: [
        new EmbedBuilder()
          .setColor('#FEE75C')
          .setAuthor({ name: '🎭 AI Identity Reading', iconURL: interaction.client.user.displayAvatarURL() })
          .setTitle(`The AI sees ${targetUser.username} as...`)
          .setDescription(reply)
          .setThumbnail(targetUser.displayAvatarURL({ size: 128 }))
          .setTimestamp(),
      ]});
    }

    // ── /ai mode ──────────────────────────────────────────────
    if (sub === 'mode') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild))
        return interaction.reply({ content: '❌ You need **Manage Server** to change the AI personality.', flags: 64 });

      const personality = interaction.options.getString('personality');
      AI.setPersonality(gId, personality);

      const descriptions = {
        assistant: 'Helpful, smart, and friendly. Great for questions and tasks.',
        funny:     'Jokes, memes, Gen-Z energy. Will make the server laugh.',
        savage:    'Brutally honest, roasts on demand, no filter.',
        anime:     'Weeb mode activated. Sugoi desu ne~ 🌸',
        strict:    'Formal, professional, and precise. No jokes allowed.',
      };
      const emojis = { assistant:'🤖', funny:'😂', savage:'💀', anime:'🌸', strict:'🎩' };

      return interaction.reply({ embeds: [
        new EmbedBuilder()
          .setColor('#5865F2')
          .setTitle(`${emojis[personality]} Personality set to: ${personality.toUpperCase()}`)
          .setDescription(descriptions[personality])
          .setFooter({ text: `Changed by ${interaction.user.username}` })
          .setTimestamp(),
      ]});
    }

    // ── /ai clear ─────────────────────────────────────────────
    if (sub === 'clear') {
      AI.clearMemory(gId, uId);
      return interaction.reply({ content: '🧹 Your conversation memory has been wiped. Fresh start!', flags: 64 });
    }

    // ── /ai mod ───────────────────────────────────────────────
    if (sub === 'mod') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ModerateMembers))
        return interaction.reply({ content: '❌ Moderators only.', flags: 64 });

      await interaction.deferReply({ flags: 64 });
      const msg    = interaction.options.getString('message');
      const result = await AI.checkIntent(msg);

      const color    = result.safe ? '#57F287' : result.severity === 'high' ? '#ED4245' : '#FEE75C';
      const verdict  = result.safe ? '✅ SAFE' : `⚠️ FLAGGED (${result.severity?.toUpperCase() || 'UNKNOWN'})`;

      return interaction.editReply({ embeds: [
        new EmbedBuilder()
          .setColor(color)
          .setTitle(`🛡️ AI Moderation Result: ${verdict}`)
          .addFields(
            { name: '📝 Message Analyzed', value: `\`\`\`${msg.slice(0, 500)}\`\`\`` },
            { name: '🔍 Reason',           value: result.reason || '✅ No issues detected' },
            { name: '📊 Severity',         value: result.severity || 'N/A', inline: true },
            { name: '🤖 Provider',         value: AI.getProvider() || 'Not set', inline: true },
          )
          .setTimestamp(),
      ]});
    }

    // ── /ai status ────────────────────────────────────────────
    if (sub === 'status') {
      const mode     = AI.getPersonality(gId);
      const ready    = AI.isReady();
      const provider = AI.getProvider();
      const emojis   = { assistant:'🤖', funny:'😂', savage:'💀', anime:'🌸', strict:'🎩' };

      return interaction.reply({ flags: 64, embeds: [
        new EmbedBuilder()
          .setColor(ready ? '#57F287' : '#ED4245')
          .setTitle('🤖 AI System Status')
          .addFields(
            { name: '🔌 Status',        value: ready ? '✅ Online' : '❌ No API key set', inline: true },
            { name: '🧠 Provider',      value: provider ? provider.toUpperCase() : '⚠️ None', inline: true },
            { name: `${emojis[mode]} Personality`, value: mode.charAt(0).toUpperCase() + mode.slice(1), inline: true },
            { name: '⚙️ How to activate',
              value: ready
                ? 'AI is active and ready! Use `/ai chat` to talk.'
                : 'Add `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY` to your `.env` file, then restart.' },
          )
          .setTimestamp(),
      ]});
    }
  },
};
