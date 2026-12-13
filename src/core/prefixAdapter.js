/**
 * prefixAdapter — lets EVERY slash command also run as a prefix command:
 *
 *     !command [subcommand] <args...>        e.g.  !mod warn @user spamming
 *
 * It parses the text into the same options the slash command declares, then runs the
 * command's normal execute() with a stand-in "interaction", so no command needs rewriting.
 *
 * Rules:
 *  - Arguments are positional, in the order shown in the usage line.
 *  - The LAST text argument takes the rest of the line. Earlier text arguments are one word;
 *    use "double quotes" for several words.   e.g.  !giveaway start "Discord Nitro" 60 1
 *  - Users / channels / roles accept a mention or an ID (channels and roles also a name).
 *  - Booleans accept on/off, true/false, yes/no, enable/disable.
 *  - Commands that Discord restricts with default permissions are enforced here too.
 */

const T = { SUB: 1, GROUP: 2, STRING: 3, INTEGER: 4, BOOLEAN: 5, USER: 6, CHANNEL: 7, ROLE: 8, MENTIONABLE: 9, NUMBER: 10, ATTACHMENT: 11 };
const EPHEMERAL_BIT = 64;
const EPHEMERAL_TTL_MS = 20_000;
const COOLDOWN_MS = 1500;
const cooldowns = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [k, t] of cooldowns) if (now - t > 60_000) cooldowns.delete(k);
}, 120_000).unref?.();

class UsageError extends Error {}
class UnsupportedError extends Error {}

// ── Parsing helpers ───────────────────────────────────────────

function tokenize(str) {
  const tokens = [];
  const re = /"([^"]*)"|\u201c([^\u201d]*)\u201d|(\S+)/g;
  let m;
  while ((m = re.exec(str))) {
    tokens.push({ text: m[1] ?? m[2] ?? m[3], start: m.index, quoted: m[3] === undefined });
  }
  return tokens;
}

function parseBool(text) {
  const t = text.toLowerCase();
  if (['true', 'yes', 'y', 'on', 'enable', 'enabled', '1'].includes(t)) return true;
  if (['false', 'no', 'n', 'off', 'disable', 'disabled', '0'].includes(t)) return false;
  return null;
}

async function resolveUser(client, guild, text) {
  const id = text.match(/^<@!?(\d{15,22})>$/)?.[1] || (/^\d{15,22}$/.test(text) ? text : null);
  if (id) { try { return await client.users.fetch(id); } catch { return null; } }
  const name = text.replace(/^@/, '').toLowerCase();
  const m = guild.members.cache.find(x => x.user.username.toLowerCase() === name || x.displayName.toLowerCase() === name);
  return m ? m.user : null;
}

async function resolveChannel(guild, text) {
  const id = text.match(/^<#(\d{15,22})>$/)?.[1] || (/^\d{15,22}$/.test(text) ? text : null);
  if (id) return guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
  const name = text.replace(/^#/, '').toLowerCase();
  return guild.channels.cache.find(c => c.name?.toLowerCase() === name) || null;
}

async function resolveRole(guild, text) {
  const id = text.match(/^<@&(\d{15,22})>$/)?.[1] || (/^\d{15,22}$/.test(text) ? text : null);
  if (id) return guild.roles.cache.get(id) || await guild.roles.fetch(id).catch(() => null);
  const name = text.replace(/^@/, '').toLowerCase();
  return guild.roles.cache.find(r => r.name.toLowerCase() === name) || null;
}

function usageLine(prefix, cmdName, path, defs) {
  const parts = defs.map(d => d.type === T.ATTACHMENT
    ? (d.required ? '<attachment>' : '[attachment]')
    : (d.required ? `<${d.name}>` : `[${d.name}]`));
  return `${prefix}${[cmdName, ...path].join(' ')}${parts.length ? ' ' + parts.join(' ') : ''}`;
}

function chooseBranch(json, tokens, prefix, cmdName) {
  let defs = json.options || [];
  const branchy = defs.some(o => o.type === T.SUB || o.type === T.GROUP);
  if (!branchy) return { defs, sub: null, group: null, used: 0, path: [] };

  const names = defs.filter(o => o.type === T.SUB || o.type === T.GROUP).map(o => o.name);
  const first = tokens[0]?.text?.toLowerCase();
  const node = defs.find(o => (o.type === T.SUB || o.type === T.GROUP) && o.name === first);
  if (!node) throw new UsageError(`Pick one: \`${names.join('`, `')}\`\nUsage: \`${prefix}${cmdName} <${names.join('|')}> ...\``);

  if (node.type === T.SUB) return { defs: node.options || [], sub: node.name, group: null, used: 1, path: [node.name] };

  const subs = (node.options || []).filter(o => o.type === T.SUB);
  const second = tokens[1]?.text?.toLowerCase();
  const subNode = subs.find(o => o.name === second);
  if (!subNode) {
    const sn = subs.map(o => o.name);
    throw new UsageError(`Pick one: \`${sn.join('`, `')}\`\nUsage: \`${prefix}${cmdName} ${node.name} <${sn.join('|')}> ...\``);
  }
  return { defs: subNode.options || [], sub: subNode.name, group: node.name, used: 2, path: [node.name, subNode.name] };
}

async function parseValues(defs, tokens, startIdx, rest, ctx) {
  const { message, client, guild } = ctx;
  const values = new Map();
  const members = new Map();
  let p = startIdx;

  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];

    if (d.type === T.ATTACHMENT) {
      const a = message.attachments?.first?.() ?? null;
      if (!a && d.required) throw new UsageError(`Attach a file for **${d.name}**.`);
      if (a) values.set(d.name, { type: d.type, value: a });
      continue;
    }

    if (p >= tokens.length) {
      if (d.required) throw new UsageError(`Missing **${d.name}**.`);
      continue;
    }

    const tok = tokens[p];
    const isLast = i === defs.length - 1;
    let value;

    switch (d.type) {
      case T.STRING: {
        if (d.choices?.length) {
          const t = tok.text.toLowerCase();
          const hit = d.choices.find(c => String(c.value).toLowerCase() === t || String(c.name).toLowerCase() === t);
          if (!hit) throw new UsageError(`**${d.name}** must be one of: ${d.choices.map(c => `\`${c.value}\``).join(', ')}`);
          value = String(hit.value);
          p++;
        } else if (isLast) {
          value = (tok.quoted && p === tokens.length - 1) ? tok.text : rest.slice(tok.start).trim();
          p = tokens.length;
        } else {
          value = tok.text;
          p++;
        }
        break;
      }
      case T.INTEGER:
      case T.NUMBER: {
        const n = Number(tok.text);
        if (!Number.isFinite(n) || (d.type === T.INTEGER && !Number.isInteger(n))) {
          throw new UsageError(`**${d.name}** must be a ${d.type === T.INTEGER ? 'whole ' : ''}number.`);
        }
        if (d.min_value != null && n < d.min_value) throw new UsageError(`**${d.name}** must be at least ${d.min_value}.`);
        if (d.max_value != null && n > d.max_value) throw new UsageError(`**${d.name}** must be at most ${d.max_value}.`);
        value = n; p++;
        break;
      }
      case T.BOOLEAN: {
        const b = parseBool(tok.text);
        if (b === null) throw new UsageError(`**${d.name}** must be \`on\` or \`off\`.`);
        value = b; p++;
        break;
      }
      case T.USER: {
        const u = await resolveUser(client, guild, tok.text);
        if (!u) throw new UsageError(`I couldn't find that user for **${d.name}**. Use a mention or an ID.`);
        value = u; p++;
        members.set(d.name, await guild.members.fetch(u.id).catch(() => null));
        break;
      }
      case T.CHANNEL: {
        const c = await resolveChannel(guild, tok.text);
        if (!c) throw new UsageError(`I couldn't find that channel for **${d.name}**. Use #channel or an ID.`);
        value = c; p++;
        break;
      }
      case T.ROLE: {
        const r = await resolveRole(guild, tok.text);
        if (!r) throw new UsageError(`I couldn't find that role for **${d.name}**. Use @role or an ID.`);
        value = r; p++;
        break;
      }
      case T.MENTIONABLE: {
        const u = await resolveUser(client, guild, tok.text);
        const r = u ? null : await resolveRole(guild, tok.text);
        if (!u && !r) throw new UsageError(`I couldn't find that user or role for **${d.name}**.`);
        value = u || r; p++;
        break;
      }
      default:
        value = tok.text; p++;
    }
    values.set(d.name, { type: d.type, value });
  }
  return { values, members };
}

// ── Reply helpers ─────────────────────────────────────────────

function normalize(payload) {
  const p = typeof payload === 'string' ? { content: payload } : { ...(payload || {}) };
  let ephemeral = p.ephemeral === true;

  if (p.flags != null) {
    if (Array.isArray(p.flags)) {
      if (p.flags.includes('Ephemeral') || p.flags.includes(EPHEMERAL_BIT)) ephemeral = true;
      delete p.flags;
    } else {
      let f = 0;
      try { f = Number(p.flags?.bitfield ?? p.flags) || 0; } catch { f = 0; }
      if (f & EPHEMERAL_BIT) ephemeral = true;
      f &= ~EPHEMERAL_BIT;
      if (f) p.flags = f; else delete p.flags;
    }
  }
  delete p.ephemeral; delete p.fetchReply; delete p.withResponse;

  if (p.content === undefined && !p.embeds && !p.files && !p.components) p.content = '\u200b';
  return { body: p, ephemeral };
}

// ── Stand-in interaction ──────────────────────────────────────

class PrefixInteraction {
  constructor(message, cmdName, branch, parsed, client) {
    const { values, members } = parsed;
    this._src = message;
    this._msg = null;
    this._ephemeral = false;

    this.id = message.id;
    this.commandName = cmdName;
    this.client = client;
    this.guild = message.guild;
    this.guildId = message.guild.id;
    this.channel = message.channel;
    this.channelId = message.channel.id;
    this.user = message.author;
    this.member = message.member;
    this.memberPermissions = message.member?.permissions ?? null;
    this.createdTimestamp = message.createdTimestamp;
    this.createdAt = message.createdAt;
    this.deferred = false;
    this.replied = false;
    this.isPrefix = true;

    this.options = {
      data: [],
      getSubcommand: (required = true) => {
        if (!branch.sub && required) throw new Error('No subcommand');
        return branch.sub;
      },
      getSubcommandGroup: () => branch.group,
      get: (n) => values.get(n) ? { name: n, ...values.get(n) } : null,
      getString: (n) => values.get(n)?.value ?? null,
      getInteger: (n) => values.get(n)?.value ?? null,
      getNumber: (n) => values.get(n)?.value ?? null,
      getBoolean: (n) => values.get(n)?.value ?? null,
      getUser: (n) => values.get(n)?.value ?? null,
      getMember: (n) => members.get(n) ?? null,
      getChannel: (n) => values.get(n)?.value ?? null,
      getRole: (n) => values.get(n)?.value ?? null,
      getMentionable: (n) => values.get(n)?.value ?? null,
      getAttachment: (n) => values.get(n)?.value ?? null,
      getFocused: () => '',
    };
  }

  inGuild() { return true; }
  inCachedGuild() { return true; }
  isRepliable() { return true; }
  isCommand() { return true; }
  isChatInputCommand() { return true; }
  isAutocomplete() { return false; }
  isButton() { return false; }
  isStringSelectMenu() { return false; }
  isUserSelectMenu() { return false; }
  isChannelSelectMenu() { return false; }
  isAnySelectMenu() { return false; }
  isModalSubmit() { return false; }
  isMessageComponent() { return false; }

  async _send(payload, forceNew = false) {
    const { body, ephemeral } = normalize(payload);
    let msg;
    try { msg = await this._src.reply({ ...body, failIfNotExists: false }); }
    catch { msg = await this.channel.send(body); }
    if (ephemeral || this._ephemeral) setTimeout(() => msg.delete().catch(() => {}), EPHEMERAL_TTL_MS).unref?.();
    if (!forceNew) this._msg = msg;
    this.replied = true;
    return msg;
  }

  async deferReply(opts = {}) {
    this.deferred = true;
    const f = Number(opts?.flags?.bitfield ?? opts?.flags) || 0;
    if (opts?.ephemeral || (f & EPHEMERAL_BIT)) this._ephemeral = true;
    this.channel.sendTyping?.().catch(() => {});
    return opts?.fetchReply ? { createdTimestamp: Date.now() } : undefined;
  }

  async reply(payload) { return this._msg ? this.followUp(payload) : this._send(payload); }

  async editReply(payload) {
    if (!this._msg) return this._send(payload);
    const { body } = normalize(payload);
    try { return await this._msg.edit(body); }
    catch { return this._send(payload); }
  }

  async followUp(payload) { return this._send(payload, true); }
  async fetchReply() { return this._msg; }
  async deleteReply() { await this._msg?.delete().catch(() => {}); this._msg = null; }

  async showModal() { throw new UnsupportedError('modal'); }
  async update() {}
  async deferUpdate() {}
  async respond() {}
}

// ── Entry point ───────────────────────────────────────────────

/**
 * @param message  the Discord message that triggered the command
 * @param cmd      a command module with { data, execute }
 * @param rest     everything after the command name (raw text)
 */
async function runPrefixCommand(message, cmd, rest, client, prefix, cmdName) {
  const reply = (content) => message.reply({ content, failIfNotExists: false }).catch(() => message.channel.send(content).catch(() => {}));
  const json = cmd.data.toJSON ? cmd.data.toJSON() : cmd.data;

  // Discord hides restricted slash commands from members; with a prefix we must enforce it ourselves.
  if (json.default_member_permissions) {
    let need = null;
    try { need = BigInt(json.default_member_permissions); } catch { /* ignore */ }
    if (need && !message.member?.permissions?.has(need)) {
      return reply(`❌ You don't have permission to use \`${prefix}${cmdName}\`.`);
    }
  }

  const key = `${message.author.id}:${cmdName}`;
  const last = cooldowns.get(key) || 0;
  if (Date.now() - last < COOLDOWN_MS) return;
  cooldowns.set(key, Date.now());

  let branch, parsed;
  try {
    const tokens = tokenize(rest);
    branch = chooseBranch(json, tokens, prefix, cmdName);
    try {
      parsed = await parseValues(branch.defs, tokens, branch.used, rest, { message, client, guild: message.guild });
    } catch (e) {
      if (e instanceof UsageError) {
        throw new UsageError(`${e.message}\nUsage: \`${usageLine(prefix, cmdName, branch.path, branch.defs)}\``);
      }
      throw e;
    }
  } catch (e) {
    if (e instanceof UsageError) return reply(`❌ ${e.message}`);
    throw e;
  }

  const interaction = new PrefixInteraction(message, cmdName, branch, parsed, client);
  try {
    await cmd.execute(interaction, client);
  } catch (e) {
    if (e instanceof UnsupportedError) return reply(`❌ That command needs the slash version. Use \`/${cmdName}\`.`);
    throw e;
  }
}

module.exports = { runPrefixCommand, _internals: { tokenize, parseValues, chooseBranch, normalize, usageLine, UsageError } };
