/**
 * /doctor — one-glance health check for the things that most often break:
 * Node version, voice libraries (incl. DAVE encryption), ffmpeg, yt-dlp,
 * the Message Content intent (prefix commands), database, and voice permissions.
 */
const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const mongoose = require('mongoose');
const theme = require('../../ui/theme');
const media = require('../../systems/mediaTools');
const { getCachedGuildConfig } = require('../../core/cache');

function voiceReport() {
  try {
    const txt = require('@discordjs/voice').generateDependencyReport();
    const grab = (re) => (txt.match(re) || [])[1];
    return {
      voice: grab(/- @discordjs\/voice: (\S+)/),
      dave:  grab(/- @snazzah\/davey: (\S+)/),
      opus:  /@discordjs\/opus: (?!not found)\S+/.test(txt) || /opusscript: (?!not found)\S+/.test(txt),
      crypto: /aes-256-gcm: yes/.test(txt) || /libsodium-wrappers: (?!not found)\S+/.test(txt) || /sodium-native: (?!not found)\S+/.test(txt),
    };
  } catch { return { voice: null }; }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('doctor')
    .setDescription('🩺 Diagnose music, voice, prefix and database problems')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction, client) {
    const isOwner = interaction.user.id === process.env.OWNER_ID;
    if (!isOwner && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ embeds: [theme.error('Only administrators can run this.')], flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const rows = [];       // [icon, name, detail]
    const fixes = [];
    const add = (ok, name, detail, fix) => { rows.push([ok === true ? '✅' : ok === false ? '❌' : '⚠️', name, detail]); if (ok !== true && fix) fixes.push(fix); };

    // Node
    const [maj, min] = process.versions.node.split('.').map(Number);
    const nodeOk = maj > 22 || (maj === 22 && min >= 12);
    add(nodeOk, 'Node.js', process.version, 'Voice needs **Node 22.12+** — upgrade Node (Termux: `pkg upgrade nodejs`).');

    // Voice libs
    const v = voiceReport();
    const voiceOk = !!v.voice && parseFloat(v.voice.split('.').slice(0, 2).join('.')) >= 0.19;
    add(voiceOk, '@discordjs/voice', v.voice || 'not loaded', 'Run `npm install @discordjs/voice@latest @snazzah/davey` — older versions cannot join voice (Discord E2EE/DAVE).');
    add(!!v.dave, 'DAVE encryption', v.dave ? `davey ${v.dave}` : 'missing', 'Run `npm install @snazzah/davey`.');
    add(v.opus && v.crypto, 'Opus + crypto', `${v.opus ? 'opus ✓' : 'opus ✗'} • ${v.crypto ? 'crypto ✓' : 'crypto ✗'}`, 'Run `npm install opusscript libsodium-wrappers`.');

    // Media tools
    const m = media.status();
    add(m.ffmpeg.ok, 'ffmpeg', m.ffmpeg.ok ? `${m.ffmpeg.from}` : 'not runnable', 'Install ffmpeg (`pkg install ffmpeg` / `apt install ffmpeg`) or set `FFMPEG_PATH`.');
    add(m.ytdlp.ok, 'yt-dlp', m.ytdlp.ok ? `${m.ytdlp.version} (${m.ytdlp.from})` : 'not runnable', 'Install yt-dlp (`pkg install yt-dlp` / `pip install yt-dlp`) or set `YTDLP_PATH`.');
    rows.push([m.cookies ? '✅' : 'ℹ️', 'YouTube cookies', m.cookies ? 'configured' : 'not set (only needed if YouTube blocks the host)']);

    // Intents / prefix
    let gCfg = {};
    try { gCfg = await getCachedGuildConfig(interaction.guild.id); } catch {}
    const prefix = gCfg?.prefix || process.env.PREFIX || '!';
    let contentOk = null;
    try {
      await client.application.fetch();
      const f = client.application.flags;
      contentOk = f.has('GatewayMessageContent') || f.has('GatewayMessageContentLimited');
    } catch {}
    add(contentOk, 'Message Content intent', contentOk === null ? 'could not check' : contentOk ? 'enabled' : 'DISABLED in the Developer Portal',
      'Developer Portal → your app → **Bot** → enable **Message Content Intent**, then restart. Prefix commands cannot read messages without it.');
    rows.push(['ℹ️', 'Prefix', `\`${prefix}\` (e.g. \`${prefix}play\`, \`${prefix}join\`)`]);

    // Database
    const dbOk = mongoose.connection.readyState === 1;
    add(dbOk, 'MongoDB', dbOk ? 'connected' : 'NOT connected', 'Check `MONGO_URI` and that your Atlas Network Access allows your host\'s IP (or 0.0.0.0/0).');

    // Voice channel permissions for the invoker
    const vc = interaction.member?.voice?.channel;
    if (vc) {
      const p = vc.permissionsFor(interaction.guild.members.me);
      const missing = ['ViewChannel', 'Connect', 'Speak'].filter(n => !p?.has(PermissionFlagsBits[n]));
      add(missing.length === 0, `Perms in #${vc.name}`, missing.length ? `missing ${missing.join(', ')}` : 'View / Connect / Speak ✓', `Give the bot **${missing.join(', ')}** in that voice channel.`);
    } else {
      rows.push(['ℹ️', 'Voice permissions', 'join a voice channel and re-run to test it']);
    }

    const bad = rows.filter(r => r[0] === '❌' || r[0] === '⚠️').length;
    const embed = new EmbedBuilder()
      .setColor(bad ? theme.COLORS.danger : theme.COLORS.success)
      .setTitle(bad ? `🩺 ${bad} problem${bad > 1 ? 's' : ''} found` : '🩺 All systems healthy')
      .setDescription(rows.map(([i, n, d]) => `${i} **${n}** — ${d}`).join('\n'));
    if (fixes.length) embed.addFields({ name: '🔧 How to fix', value: theme.clip([...new Set(fixes)].map((f, i) => `**${i + 1}.** ${f}`).join('\n'), 1000) });
    embed.addFields({ name: '🧪 Still stuck?', value: 'Set `DEBUG_VOICE=true` and watch the console for `[Voice]` state changes — a connection stuck at **connecting** usually means the host blocks UDP.' });
    return interaction.editReply({ embeds: [embed] });
  },
};
