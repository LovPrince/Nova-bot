/**
 * interactionCreate — Master dispatcher for slash commands, autocomplete, buttons & select menus.
 * Adds: server-only guard, per-user cooldown, friendly error embeds with an error ID,
 * and a graceful fallback for expired / unknown components.
 */
const { MessageFlags } = require('discord.js');
const theme = require('../ui/theme');

const COOLDOWN_MS = 1500;
const cooldowns = new Map(); // `${userId}:${command}` → timestamp

setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [k, t] of cooldowns) if (t < cutoff) cooldowns.delete(k);
}, 60_000).unref();

const EPHEMERAL = MessageFlags.Ephemeral;

async function safeReply(interaction, payload) {
  try {
    if (interaction.replied || interaction.deferred) return await interaction.followUp({ ...payload, flags: EPHEMERAL });
    return await interaction.reply({ ...payload, flags: EPHEMERAL });
  } catch { /* interaction expired — nothing more to do */ }
}

function errorId() { return Math.random().toString(36).slice(2, 8).toUpperCase(); }

async function reportError(interaction, scope, e) {
  const id = errorId();
  console.error(`[${scope}] #${id}`, e);
  await safeReply(interaction, {
    embeds: [theme.error(`That didn’t work — it’s been logged.\n\`Error ID: ${id}\``)],
  });
}

// Routes a component to a handler by its customId prefix.
const BUTTON_ROUTES = [
  { match: id => id.startsWith('guard:'),    run: (i, c) => require('../systems/ownerGuardian').handleGuardButton(i, c) },
  { match: id => id.startsWith('gif:'),      run: (i, c) => require('../commands/fun/gif').handleGifButton(i, c) },
  { match: id => id.startsWith('captcha:'),  run: (i, c) => require('../systems/captcha').handleCaptchaButton(i, c) },
  { match: id => id.startsWith('giveaway:'), run: (i, c) => require('../commands/automation/automation').handleGiveawayButton(i, c) },
  { match: id => id.startsWith('poll:'),     run: (i)    => require('../commands/automation/automation').handlePollButton(i) },
  { match: id => id.startsWith('help_'),     run: (i)    => require('../commands/utility/help').handleComponent(i) },
  { match: id => id.startsWith('music'),     run: (i, c) => require('../commands/voice/musicCmds').handleMusicComponent(i, c) },
  { match: id => id.startsWith('vcmod'),     run: (i, c) => require('../systems/vcModManager').handleVcModComponent(i, c) },
  { match: id => id.startsWith('vc_') || id.startsWith('vc:'), run: (i, c) => require('../commands/voice/vc').handleButton(i, c) },
];
const SELECT_ROUTES = [
  { match: id => id.startsWith('help_'),                          run: (i)    => require('../commands/utility/help').handleComponent(i) },
  { match: id => id.startsWith('music_') || id === 'vc_filter_select', run: (i, c) => require('../commands/voice/musicCmds').handleMusicComponent(i, c) },
  { match: id => id.startsWith('vcmod_'),                         run: (i, c) => require('../systems/vcModManager').handleVcModComponent(i, c) },
];

async function dispatchComponent(interaction, client, routes, scope) {
  const id = interaction.customId;
  const route = routes.find(r => r.match(id));
  if (!route) {
    // Unknown / expired component (e.g. after a restart) — tell the user instead of "interaction failed"
    return safeReply(interaction, { embeds: [theme.warn('This menu has expired. Please run the command again.', '⌛ Expired')] });
  }
  try { await route.run(interaction, client); }
  catch (e) { await reportError(interaction, scope, e); }
}

module.exports = {
  async execute(interaction, client) {
    // ── Autocomplete ──────────────────────────────────────────
    if (interaction.isAutocomplete()) {
      const cmd = client.commands.get(interaction.commandName);
      if (cmd?.autocomplete) {
        try { await cmd.autocomplete(interaction); } catch (e) { console.error('[AUTOCOMPLETE]', e.message); }
      }
      return;
    }

    // ── Slash Commands ─────────────────────────────────────────
    if (interaction.isChatInputCommand()) {
      const cmd = client.commands.get(interaction.commandName);
      if (!cmd) return safeReply(interaction, { embeds: [theme.error('That command no longer exists.')] });

      if (!interaction.inGuild()) {
        return safeReply(interaction, { embeds: [theme.warn('Guardian Angel commands only work inside a server.', '🏰 Server only')] });
      }

      const key = `${interaction.user.id}:${interaction.commandName}`;
      const last = cooldowns.get(key) || 0;
      if (Date.now() - last < COOLDOWN_MS) {
        return safeReply(interaction, { embeds: [theme.warn('Easy there — try again in a second.', '⏳ Slow down')] });
      }
      cooldowns.set(key, Date.now());

      try { await cmd.execute(interaction, client); }
      catch (e) { await reportError(interaction, `CMD /${interaction.commandName}`, e); }
      return;
    }

    // ── Buttons ────────────────────────────────────────────────
    if (interaction.isButton()) return dispatchComponent(interaction, client, BUTTON_ROUTES, 'BUTTON');

    // ── Select menus (string / user / channel / role) ──────────
    if (interaction.isAnySelectMenu?.() ||
        interaction.isStringSelectMenu() || interaction.isUserSelectMenu() || interaction.isChannelSelectMenu()) {
      return dispatchComponent(interaction, client, SELECT_ROUTES, 'SELECT');
    }
  },
};
