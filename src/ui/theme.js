/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🎀 NOVA — Royal Purple Pookie Design System
 *  Classic, clean, cute royal-violet palette, icons & helpers
 *  shared across every Discord embed and button panel.
 * ╚══════════════════════════════════════════════════════════╝
 */
const { EmbedBuilder } = require('discord.js');

const VERSION = '3.2.1';
const BRAND   = 'NOVA';

// Royal Purple Pookie Theme — amethyst, soft lavender, velvet plum & orchid pink.
const COLORS = {
  primary: '#9D6BFF', // Royal Amethyst
  brand:   '#C59BFF', // Soft Lavender
  plum:    '#7C3AED', // Deep Velvet Purple
  pookie:  '#F4B8E4', // Soft Orchid Pink
  purple:  '#A855F7', // Classic Violet
  info:    '#D8BFFF', // Lilac Mist
  success: '#8CF0C4', // Pastel Mint
  warning: '#FCE48B', // Butter Gold
  danger:  '#FF7A9E', // Rose Coral
  dark:    '#241736', // Midnight Plum
};

const ICONS = {
  ok: '💜', fail: '💔', warn: '🩰', info: '🪷', lock: '🔒', shield: '🛡️',
  crown: '♛', gear: '⚙️', spark: '✦', clock: '⏰', db: '🗄️', ping: '🏓',
  bow: '🎀', heart: '💜', music: '🎧', wand: '🪄', star: '⋆｡°✩',
};

const LINE    = '✦ ┈┈┈┈┈┈ ♛ ┈┈┈┈┈┈ ✦';
const SUBLINE = '⋆｡°✩ ──────── ✩°｡⋆';

let _client = null;
const setClient = (c) => { _client = c; };

/** Brand footer + timestamp are added automatically to embeds that lack them. */
function installBranding() {
  if (EmbedBuilder.prototype.__gaBranded) return;
  const original = EmbedBuilder.prototype.toJSON;
  EmbedBuilder.prototype.toJSON = function patchedToJSON() {
    const json = original.call(this);
    if (!json.footer) {
      json.footer = { text: `${ICONS.crown} ${BRAND} • Royal Edition • v${VERSION}` };
      const icon = _client?.user?.displayAvatarURL?.();
      if (icon) json.footer.icon_url = icon;
    }
    if (!json.timestamp) json.timestamp = new Date().toISOString();
    if (json.color === undefined) json.color = parseInt(COLORS.primary.slice(1), 16);
    return json;
  };
  EmbedBuilder.prototype.__gaBranded = true;
}

// ── Quick embed factories ────────────────────────────────────
const base = (color, title, description) => {
  const e = new EmbedBuilder().setColor(color);
  if (title)       e.setTitle(String(title).slice(0, 256));
  if (description) e.setDescription(String(description).slice(0, 4096));
  return e;
};
const success = (d, t = `${ICONS.ok} All Done`) => base(COLORS.success, t, d);
const error   = (d, t = `${ICONS.fail} Oopsie`) => base(COLORS.danger, t, d);
const warn    = (d, t = `${ICONS.warn} Heads Up`) => base(COLORS.warning, t, d);
const info    = (d, t = `${ICONS.bow} Note`) => base(COLORS.brand, t, d);

// ── Formatting helpers ───────────────────────────────────────
function duration(ms) {
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h ${m % 60}m`;
  if (h > 0) return `${h}h ${m % 60}m ${s % 60}s`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}
function bar(value, max, size = 10) {
  const pct = Math.max(0, Math.min(1, max ? value / max : 0));
  const filled = Math.round(pct * size);
  return `✦ ${'▰'.repeat(filled)}${'▱'.repeat(size - filled)} ✦`;
}
const ts = (date, style = 'R') => `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>`;
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
const clip = (s, n = 1000) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

module.exports = {
  VERSION, BRAND, COLORS, ICONS, LINE, SUBLINE,
  setClient, installBranding,
  success, error, warn, info, base,
  duration, bar, ts, chunk, clip,
};
