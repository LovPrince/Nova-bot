/**
 * /help — Royal Purple Pookie interactive command browser
 * Built specifically to align cleanly on BOTH Mobile & PC:
 *  - No thumbnail squeezing description text on phones
 *  - Clean single-column directory lines (zero jagged pairing)
 *  - Exact 3x3 Home category buttons with short labels (<= 7 chars)
 *  - Exact 3x2 Command buttons per page (<= 9 chars) + crisp 4-button nav
 */
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  MessageFlags, AttachmentBuilder,
} = require('discord.js');
const fs   = require('fs');
const path = require('path');
const theme     = require('../../ui/theme');
const CATALOGUE = require('../../ui/helpCatalogue');

const PER_PAGE = 6;

const BANNER_NAME = 'help-banner.png';
const BANNER_PATH = path.join(__dirname, '..', '..', '..', 'assets', BANNER_NAME);
const BANNER_URL  = process.env.HELP_BANNER_URL || null;
const hasBanner   = () => !!BANNER_URL || fs.existsSync(BANNER_PATH);

const BUTTON_META = {
  voice:      { label: 'Music',  blurb: 'Player, queue, filters & 24/7'   },
  security:   { label: 'Safety', blurb: 'Anti-raid, anti-nuke & automod'  },
  moderation: { label: 'Mod',    blurb: 'Warn, mute, kick, ban & purge'   },
  community:  { label: 'Social', blurb: 'Nova AI, XP, levels & giveaways' },
  trust:      { label: 'Trust',  blurb: 'Risk scores, shadowban & trust'  },
  admin:      { label: 'Admin',  blurb: 'Backups, timelines & threat DB'  },
  voicemod:   { label: 'Voice',  blurb: 'Sticky mute, drag, swap & split' },
  gifs:       { label: 'GIFs',   blurb: 'OwO hugs, pats, slaps & emotes'  },
  utility:    { label: 'Tools',  blurb: 'Ping, doctor, join & info'       },
  more:       { label: 'Extras', blurb: 'Additional server commands'      },
};

function headerEmbed() {
  return new EmbedBuilder()
    .setColor(theme.COLORS.brand)
    .setImage(BANNER_URL || `attachment://${BANNER_NAME}`);
}
const bannerFiles = () => (!BANNER_URL && fs.existsSync(BANNER_PATH)) ? [new AttachmentBuilder(BANNER_PATH, { name: BANNER_NAME })] : [];

function getCatalogue(client) {
  const cat = { ...CATALOGUE };
  const documented = new Set();
  for (const c of Object.values(CATALOGUE)) for (const cmd of c.commands) documented.add(cmd.name.split(' ')[0].slice(1));
  const missing = [...(client?.commands?.keys() || [])].filter(n => !documented.has(n));
  if (missing.length) {
    cat.more = {
      emoji: '🪷', label: 'Extras', color: theme.COLORS.plum, permission: 'Varies',
      commands: missing.map(n => ({ name: `/${n}`, desc: client.commands.get(n).data?.description || '—' })),
    };
  }
  return cat;
}

// Keep command button labels <= 9 chars so 3 buttons fit on one row on mobile
function shortCmdLabel(rawName, idx) {
  const tokens = rawName
    .replace(/^\/(?:mod|sec|trust|am|bk|tl|th|vcmod|vc|ai|gif|music|profile|level|rep|giveaway)\s+/i, '')
    .replace(/^\//, '')
    .trim()
    .split(/\s+/);
  const word = tokens.length > 1 ? tokens[tokens.length - 1] : tokens[0];
  const clean = word.length > 6 ? word.slice(0, 6) : word;
  return `${idx + 1}. ${clean}`;
}

function overview(client) {
  const cat = getCatalogue(client);
  const total = Object.values(cat).reduce((n, c) => n + c.commands.length, 0);
  const prefix = process.env.PREFIX || '!';

  const order = ['voice', 'security', 'moderation', 'community', 'trust', 'admin', 'voicemod', 'gifs', 'utility', 'more']
    .filter(k => !!cat[k]);

  const lines = order.map(k => {
    const c = cat[k];
    const m = BUTTON_META[k] || { label: c.label, blurb: c.permission };
    return `${c.emoji} **${m.label}** (\`${c.commands.length}\`) — *${m.blurb}*`;
  });

  return new EmbedBuilder()
    .setColor(theme.COLORS.primary)
    .setAuthor({ name: `${theme.ICONS.crown} ${theme.BRAND} • Royal Command Salon`, iconURL: client.user.displayAvatarURL() })
    .setDescription(
      `${theme.ICONS.bow} *Tap any button below to explore commands* ${theme.ICONS.star}\n` +
      `${theme.SUBLINE}\n` +
      `${lines.join('\n')}\n` +
      `${theme.SUBLINE}\n` +
      `🎧 \`/play\` • 🛡️ \`/sec\` • ⚔️ \`/mod\` • 🎀 \`owo hug\``
    )
    .setFooter({
      text: `${theme.ICONS.crown} ${total} commands • Prefix ${prefix} • Royal Purple Edition`,
      iconURL: client.user.displayAvatarURL(),
    });
}

function categoryView(client, key, page = 0) {
  const cat = getCatalogue(client)[key];
  if (!cat) return null;
  const pages = theme.chunk(cat.commands, PER_PAGE);
  page = Math.max(0, Math.min(page, pages.length - 1));
  const slice = pages[page];
  const lines = slice.map((c, i) => `**${i + 1}.** \`${c.name}\`\n╰ *${c.desc}*`).join('\n');

  const embed = new EmbedBuilder()
    .setColor(cat.color || theme.COLORS.primary)
    .setAuthor({ name: `${cat.emoji} ${cat.label}`, iconURL: client?.user?.displayAvatarURL?.() })
    .setDescription(
      `🔑 **Access:** ${cat.permission}\n` +
      `${theme.SUBLINE}\n` +
      `${theme.clip(lines, 3800)}`
    )
    .setFooter({
      text: `${theme.ICONS.bow} Page ${page + 1} of ${pages.length} • Tap 1–${slice.length} for details`,
      iconURL: client?.user?.displayAvatarURL?.(),
    });
  return { embed, page, pages: pages.length, slice };
}

function extractOptionsHint(client, cmdName) {
  const parts = cmdName.slice(1).split(/\s+/);
  const cmd = client?.commands?.get(parts[0]);
  const json = cmd?.data?.toJSON ? cmd.data.toJSON() : cmd?.data;
  if (!json?.options) return null;

  let opts = json.options;
  if (parts[1]) {
    const sub = opts.find(o => o.name === parts[1]);
    if (sub?.options) {
      opts = sub.options;
      if (parts[2]) {
        const sub2 = opts.find(o => o.name === parts[2]);
        if (sub2?.options) opts = sub2.options;
      }
    }
  }
  const params = opts.filter(o => o.type !== 1 && o.type !== 2);
  if (!params.length) return null;
  return params.map(o => (o.required ? `\`<${o.name}>\`` : `\`[${o.name}]\``)).join(' ');
}

function commandDetailView(client, key, page, index) {
  const cat = getCatalogue(client)[key];
  if (!cat) return null;
  const pages = theme.chunk(cat.commands, PER_PAGE);
  const safePage = Math.max(0, Math.min(page, pages.length - 1));
  const cmd = pages[safePage]?.[index];
  if (!cmd) return null;

  const prefix = process.env.PREFIX || '!';
  const opts = extractOptionsHint(client, cmd.name);

  const lines = [
    `*${cmd.desc}*`,
    `${theme.SUBLINE}`,
    `🪄 **Slash:** \`${cmd.name}\`${opts ? ` ${opts}` : ''}`,
    `⌨️ **Prefix:** \`${prefix}${cmd.name.slice(1)}\``,
    `🔑 **Access:** ${cat.permission}`,
  ];

  if (key === 'gifs') {
    const react = cmd.name.replace('/gif ', '').trim();
    lines.push(`🎀 **OwO:** \`owo ${react} @user\` • \`uwu ${react}\` *(or reply!)*`);
  }

  const embed = new EmbedBuilder()
    .setColor(cat.color || theme.COLORS.primary)
    .setAuthor({ name: `${cat.emoji} ${cat.label} • Command Details`, iconURL: client?.user?.displayAvatarURL?.() })
    .setTitle(`${theme.ICONS.spark} ${cmd.name}`)
    .setDescription(lines.join('\n'))
    .setFooter({
      text: `${theme.ICONS.crown} ${theme.BRAND} • Royal Purple Edition`,
      iconURL: client?.user?.displayAvatarURL?.(),
    });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`help_page_${key}_${safePage}`).setLabel('Back').setEmoji('⬅️').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('help_home').setLabel('Home').setEmoji('🏠').setStyle(ButtonStyle.Secondary),
  );

  return { embed, components: [row] };
}

// 3 buttons per row with <= 6-char labels -> stays aligned 3x3 on Mobile & PC
function homeButtonRows(client) {
  const cat = getCatalogue(client);
  const orderedKeys = [
    'voice', 'security', 'moderation',
    'community', 'trust', 'admin',
    'voicemod', 'gifs', 'utility',
    'more',
  ].filter(k => !!cat[k]);

  const rows = [];
  for (let i = 0; i < orderedKeys.length && rows.length < 4; i += 3) {
    const slice = orderedKeys.slice(i, i + 3);
    rows.push(
      new ActionRowBuilder().addComponents(
        slice.map(k =>
          new ButtonBuilder()
            .setCustomId(`help_jump_${k}`)
            .setLabel(BUTTON_META[k]?.label || cat[k].label.slice(0, 7))
            .setEmoji(cat[k].emoji)
            .setStyle(k === 'voice' || k === 'gifs' ? ButtonStyle.Primary : ButtonStyle.Secondary)
        )
      )
    );
  }
  return rows;
}

// 3 buttons per row (3x2 grid) with <= 9-char labels -> stays aligned on Mobile & PC
function commandButtonRows(key, page, slice) {
  const rows = [];
  for (let i = 0; i < slice.length; i += 3) {
    const chunk = slice.slice(i, i + 3);
    rows.push(
      new ActionRowBuilder().addComponents(
        chunk.map((c, j) =>
          new ButtonBuilder()
            .setCustomId(`help_cmd_${key}_${page}_${i + j}`)
            .setLabel(shortCmdLabel(c.name, i + j))
            .setStyle(ButtonStyle.Secondary)
        )
      )
    );
  }
  return rows;
}

function navRow(key, page, pages) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('help_home').setLabel('Home').setEmoji('🏠').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`help_page_${key}_${page - 1}`).setEmoji('◀️').setStyle(ButtonStyle.Primary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId('help_noop').setLabel(`${page + 1}/${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`help_page_${key}_${page + 1}`).setEmoji('▶️').setStyle(ButtonStyle.Primary).setDisabled(page >= pages - 1),
  );
}

function payloadFor(client, guild, key, page = 0, withFiles = false) {
  const view = key ? categoryView(client, key, page) : null;
  const main = view ? view.embed : overview(client);
  const embeds = hasBanner() ? [headerEmbed(), main] : [main];
  const components = view
    ? [...commandButtonRows(key, view.page, view.slice), navRow(key, view.page, view.pages)]
    : homeButtonRows(client);
  const payload = { embeds, components };
  if (withFiles) payload.files = bannerFiles();
  return payload;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function loadingEmbed(client, pct, headline, subline) {
  return new EmbedBuilder()
    .setColor(theme.COLORS.brand)
    .setAuthor({ name: `${theme.ICONS.crown} ${theme.BRAND} • Loading…`, iconURL: client?.user?.displayAvatarURL?.() })
    .setDescription(
      `${headline}\n` +
      `${theme.bar(pct, 100)} \`${pct}%\`\n` +
      `*${subline}*`
    )
    .setFooter({ text: `${theme.ICONS.bow} Royal Purple Edition`, iconURL: client?.user?.displayAvatarURL?.() });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('🎀 Browse every NOVA command in Royal Purple style')
    .addStringOption(o => o.setName('category').setDescription('Jump straight to a category').setAutocomplete(true)),

  async autocomplete(interaction) {
    const focus = interaction.options.getFocused().toLowerCase();
    const cat = getCatalogue(interaction.client);
    await interaction.respond(
      Object.entries(cat)
        .filter(([k, c]) => c.label.toLowerCase().includes(focus) || k.includes(focus))
        .slice(0, 25)
        .map(([k, c]) => ({ name: `${c.emoji} ${c.label}`, value: k }))
    );
  },

  async execute(interaction, client) {
    const key = interaction.options.getString('category');
    if (process.env.HELP_ANIMATION === 'false') {
      return interaction.reply({ ...payloadFor(client, interaction.guild, key, 0, true), flags: MessageFlags.Ephemeral });
    }

    await interaction.reply({
      embeds: [loadingEmbed(client, 20, `${theme.ICONS.bow} Summoning **${theme.BRAND}**…`, 'Warming up royal modules ⋆｡°✩')],
      flags: MessageFlags.Ephemeral,
    });

    try {
      await sleep(420);
      await interaction.editReply({
        embeds: [loadingEmbed(client, 70, `🪄 Styling your command salon…`, 'Revealing banner & buttons 💜')],
      });
      await sleep(420);
      return await interaction.editReply(payloadFor(client, interaction.guild, key, 0, true));
    } catch { /* user dismissed ephemeral message early */ }
  },

  async handleComponent(interaction) {
    const client = interaction.client;
    const id = interaction.customId;
    if (id === 'help_home') return interaction.update(payloadFor(client, interaction.guild));
    if (id === 'help_select') return interaction.update(payloadFor(client, interaction.guild, interaction.values[0], 0));
    if (id.startsWith('help_jump_')) {
      const key = id.replace('help_jump_', '');
      return interaction.update(payloadFor(client, interaction.guild, key, 0));
    }
    if (id.startsWith('help_cmd_')) {
      const [, , key, page, idx] = id.split('_');
      const detail = commandDetailView(client, key, parseInt(page, 10) || 0, parseInt(idx, 10) || 0);
      if (detail) {
        const embeds = hasBanner() ? [headerEmbed(), detail.embed] : [detail.embed];
        return interaction.update({ embeds, components: detail.components });
      }
    }
    if (id.startsWith('help_page_')) {
      const [, , key, page] = id.split('_');
      return interaction.update(payloadFor(client, interaction.guild, key, parseInt(page, 10) || 0));
    }
    return interaction.update(payloadFor(client, interaction.guild));
  },

  _payloadFor: payloadFor,
  _commandDetailView: commandDetailView,
};
