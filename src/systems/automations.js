/**
 * automations - "when X happens, do Y" rules that Nova creates from plain chat.
 *
 *   "Nova greet anyone who joins a voice channel"
 *   "Nova every day at 9am say good morning in #general"
 *   "Nova if someone says discord.gg delete it and timeout them for 10 minutes"
 *
 * Rules are saved in MongoDB (so they survive restarts) and run by listeners that
 * attach once at startup (init). Triggers and actions are limited to a safe set:
 * no kick/ban automations, no mass pings, per-rule cooldowns and a per-server rate limit.
 */
const { PermissionFlagsBits: P } = require('discord.js');
const mongoose = require('mongoose');
const H = require('./novaHelpers');

const MAX_RULES = 25;
const MAX_ACTIONS = 3;
const GUILD_RUNS_PER_MIN = 40;

const TRIGGERS = ['vc_join', 'vc_leave', 'member_join', 'member_leave', 'message_keyword', 'every_minutes', 'daily_at'];
const EVENT_ACTIONS = ['send_message', 'dm_user', 'add_role', 'remove_role', 'timeout'];
const MESSAGE_ACTIONS = [...EVENT_ACTIONS, 'delete_message', 'react'];
const SCHEDULE_ACTIONS = ['send_message'];

// ---- Storage (MongoDB, swappable for tests) ----------------------------

let Automation = null;
function model() {
  if (Automation) return Automation;
  const { Schema, models, model: mk } = mongoose;
  const action = new Schema({ kind: String, text: String, channelId: String, roleId: String, minutes: Number }, { _id: false });
  const schema = new Schema({
    guildId: { type: String, required: true, index: true },
    n: Number,
    description: String,
    createdBy: String,
    originChannelId: String,
    enabled: { type: Boolean, default: true },
    trigger: {
      kind: String, channelId: String, keywords: [String],
      everyMinutes: Number, atTime: String, timezone: String,
    },
    actions: [action],
    cooldownSec: { type: Number, default: 15 },
    exemptStaff: { type: Boolean, default: true },
    runCount: { type: Number, default: 0 },
    lastRunAt: Date,
  }, { timestamps: true });
  Automation = models.Automation || mk('Automation', schema);
  return Automation;
}

const mongoStore = {
  ready: () => mongoose.connection.readyState === 1,
  all: () => model().find({ enabled: true }).lean(),
  list: (guildId) => model().find({ guildId }).sort({ n: 1 }).lean(),
  async create(doc) { return (await model().create(doc)).toObject(); },
  async update(id, patch) { await model().updateOne({ _id: id }, patch); },
  async remove(id) { await model().deleteOne({ _id: id }); },
  async nextN(guildId) {
    const last = await model().findOne({ guildId }).sort({ n: -1 }).select('n').lean();
    return (last?.n || 0) + 1;
  },
};
let store = mongoStore;

// ---- State -------------------------------------------------------------

const cache = new Map();        // guildId -> enabled rules
let loaded = false;
let client = null;
let started = false;
const lastRun = new Map();      // ruleId:userId -> timestamp
const guildWindow = new Map();  // guildId -> { start, count }
const dayRan = new Map();       // ruleId -> 'YYYY-MM-DD' (daily rules)

async function ensureLoaded() {
  if (loaded) return true;
  if (!store.ready()) return false;
  try {
    const all = await store.all();
    cache.clear();
    for (const r of all) {
      if (!cache.has(r.guildId)) cache.set(r.guildId, []);
      cache.get(r.guildId).push(r);
    }
    loaded = true;
    console.log(`[Automations] loaded ${all.length} rule(s)`);
    return true;
  } catch (e) {
    console.error('[Automations] load failed:', e.message);
    return false;
  }
}

async function reloadGuild(guildId) {
  const list = await store.list(guildId);
  cache.set(guildId, list.filter(r => r.enabled));
}

// ---- Text helpers ------------------------------------------------------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function sanitize(text) {
  return String(text ?? '').replace(/@(everyone|here)/gi, '@\u200b$1').slice(0, 1500);
}

function fmt(template, ctx) {
  const g = ctx.guild;
  const map = {
    user: ctx.user ? `<@${ctx.user.id}>` : '',
    username: ctx.member?.displayName || ctx.user?.username || '',
    server: g?.name || '',
    channel: ctx.channel?.name || '',
    membercount: String(g?.memberCount ?? ''),
    time: new Date().toUTCString().slice(17, 22) + ' UTC',
  };
  return sanitize(String(template ?? '').replace(/\{(user|username|server|channel|membercount|time)\}/gi, (_, k) => map[k.toLowerCase()]));
}

const DEFAULT_TEXT = {
  vc_join: 'Welcome to {channel}, {user}!',
  vc_leave: '{username} left {channel}.',
  member_join: 'Welcome to {server}, {user}!',
  member_leave: '{username} left the server.',
  message_keyword: '{user}, please keep it friendly.',
  every_minutes: 'Reminder from Nova.',
  daily_at: 'Good day, everyone.',
};

function keywordHit(text, keyword) {
  const k = String(keyword).toLowerCase().trim();
  if (!k) return false;
  if (/^[\p{L}\p{N}_ ]+$/u.test(k)) return new RegExp(`(^|[^\\p{L}\\p{N}_])${esc(k)}($|[^\\p{L}\\p{N}_])`, 'u').test(text);
  return text.includes(k);
}

function validTimezone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

function nowIn(tz) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date());
  const g = (t) => parts.find(p => p.type === t).value;
  return { hm: `${g('hour')}:${g('minute')}`, day: `${g('year')}-${g('month')}-${g('day')}` };
}

// ---- Describing rules --------------------------------------------------

function describeTrigger(rule, guild) {
  const t = rule.trigger;
  const ch = t.channelId ? guild?.channels?.cache?.get(t.channelId)?.name : null;
  switch (t.kind) {
    case 'vc_join': return `someone joins ${ch ? `voice channel "${ch}"` : 'a voice channel'}`;
    case 'vc_leave': return `someone leaves ${ch ? `voice channel "${ch}"` : 'a voice channel'}`;
    case 'member_join': return 'someone joins the server';
    case 'member_leave': return 'someone leaves the server';
    case 'message_keyword': return `a message contains ${(t.keywords || []).map(k => `"${k}"`).join(' or ')}${ch ? ` in #${ch}` : ''}`;
    case 'every_minutes': return `every ${t.everyMinutes} minutes`;
    case 'daily_at': return `every day at ${t.atTime} (${t.timezone})`;
    default: return t.kind;
  }
}

function describeAction(a, guild) {
  switch (a.kind) {
    case 'send_message': return `send "${a.text}"${a.channelId ? ` in #${guild?.channels?.cache?.get(a.channelId)?.name || 'a channel'}` : ''}`;
    case 'dm_user': return `DM "${a.text}"`;
    case 'add_role': return `give role ${guild?.roles?.cache?.get(a.roleId)?.name || a.roleId}`;
    case 'remove_role': return `remove role ${guild?.roles?.cache?.get(a.roleId)?.name || a.roleId}`;
    case 'timeout': return `timeout for ${a.minutes} min`;
    case 'delete_message': return 'delete the message';
    case 'react': return `react with ${a.text}`;
    default: return a.kind;
  }
}

function describe(rule, guild) {
  return `#${rule.n}${rule.enabled === false ? ' (paused)' : ''}: when ${describeTrigger(rule, guild)} -> ${rule.actions.map(a => describeAction(a, guild)).join(', then ')}`;
}

// ---- Running rules -----------------------------------------------------

function pickChannel(rule, action, ctx) {
  const guild = ctx.guild;
  let ch = null;
  if (action.channelId) ch = guild.channels.cache.get(action.channelId);
  else if (['vc_join', 'vc_leave', 'message_keyword'].includes(rule.trigger.kind)) ch = ctx.channel;
  if (!ch) ch = guild.channels.cache.get(rule.originChannelId);
  if (!ch || typeof ch.send !== 'function') return null;
  const me = guild.members.me;
  if (me && ch.permissionsFor && !ch.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages])) return null;
  return ch;
}

async function runAction(rule, a, ctx) {
  const guild = ctx.guild;
  const me = guild.members.me;
  const reason = `Nova automation #${rule.n}`;
  switch (a.kind) {
    case 'send_message': {
      const ch = pickChannel(rule, a, ctx);
      if (!ch) return;
      await ch.send({ content: fmt(a.text || DEFAULT_TEXT[rule.trigger.kind], ctx), allowedMentions: { users: ctx.user ? [ctx.user.id] : [], roles: [] } });
      return;
    }
    case 'dm_user':
      if (ctx.user) await ctx.user.send(fmt(a.text || DEFAULT_TEXT[rule.trigger.kind], ctx)).catch(() => {});
      return;
    case 'add_role':
    case 'remove_role': {
      const role = guild.roles.cache.get(a.roleId);
      if (!role || !ctx.member || role.managed || me.roles.highest.comparePositionTo(role) <= 0) return;
      if (a.kind === 'add_role') await ctx.member.roles.add(role, reason);
      else await ctx.member.roles.remove(role, reason);
      return;
    }
    case 'timeout':
      if (ctx.member?.moderatable) await ctx.member.timeout(Math.min(1440, a.minutes || 5) * 60000, reason);
      return;
    case 'delete_message':
      if (ctx.message?.deletable) await ctx.message.delete().catch(() => {});
      return;
    case 'react':
      if (ctx.message && a.text) await ctx.message.react(a.text).catch(() => {});
      return;
    default:
  }
}

function allowedToRun(rule, ctx) {
  const now = Date.now();
  const key = `${rule._id}:${ctx.user?.id || '-'}`;
  if (now - (lastRun.get(key) || 0) < (rule.cooldownSec ?? 15) * 1000) return false;
  const w = guildWindow.get(rule.guildId);
  if (!w || now - w.start > 60000) guildWindow.set(rule.guildId, { start: now, count: 1 });
  else if (++w.count > GUILD_RUNS_PER_MIN) return false;
  lastRun.set(key, now);
  return true;
}

async function runRule(rule, ctx) {
  for (const a of rule.actions || []) {
    try { await runAction(rule, a, ctx); }
    catch (e) { console.error(`[Automations] #${rule.n} ${a.kind} failed:`, e.message); }
  }
  rule.runCount = (rule.runCount || 0) + 1;
  rule.lastRunAt = new Date();
  store.update(rule._id, { $set: { lastRunAt: rule.lastRunAt }, $inc: { runCount: 1 } }).catch(() => {});
}

function matches(rule, kind, ctx) {
  const t = rule.trigger;
  if (['vc_join', 'vc_leave', 'message_keyword'].includes(kind) && t.channelId && ctx.channel?.id !== t.channelId) return false;
  if (kind === 'message_keyword') {
    if (rule.exemptStaff && ctx.member?.permissions?.has(P.ManageMessages)) return false;
    const text = String(ctx.message?.content || '').toLowerCase();
    return (t.keywords || []).some(k => keywordHit(text, k));
  }
  return true;
}

async function fire(guild, kind, ctx) {
  if (!guild || !(await ensureLoaded())) return;
  const rules = cache.get(guild.id);
  if (!rules?.length) return;
  for (const rule of rules) {
    if (rule.trigger.kind !== kind || !matches(rule, kind, ctx) || !allowedToRun(rule, ctx)) continue;
    await runRule(rule, ctx);
  }
}

// ---- Event listeners ---------------------------------------------------

async function onVoice(oldS, newS) {
  const member = newS.member || oldS.member;
  if (!member || member.user.bot || oldS.channelId === newS.channelId) return;
  const guild = newS.guild || oldS.guild;
  if (oldS.channelId) {
    const channel = oldS.channel || guild.channels.cache.get(oldS.channelId);
    await fire(guild, 'vc_leave', { guild, member, user: member.user, channel });
  }
  if (newS.channelId) {
    const channel = newS.channel || guild.channels.cache.get(newS.channelId);
    await fire(guild, 'vc_join', { guild, member, user: member.user, channel });
  }
}

async function onMember(member, kind) {
  if (!member?.guild || member.user?.bot) return;
  await fire(member.guild, kind, { guild: member.guild, member, user: member.user, channel: null });
}

async function onMessage(message) {
  if (!message.guild || message.author?.bot || message.webhookId || !message.content) return;
  if (!cache.get(message.guild.id)?.some(r => r.trigger.kind === 'message_keyword')) { await ensureLoaded(); if (!cache.get(message.guild.id)?.length) return; }
  await fire(message.guild, 'message_keyword', { guild: message.guild, member: message.member, user: message.author, channel: message.channel, message });
}

async function tick() {
  if (!(await ensureLoaded())) return;
  const now = Date.now();
  for (const [k, t] of lastRun) if (now - t > 600000) lastRun.delete(k);

  for (const rules of cache.values()) {
    for (const rule of rules) {
      const t = rule.trigger;
      if (t.kind !== 'every_minutes' && t.kind !== 'daily_at') continue;
      const guild = client?.guilds?.cache?.get(rule.guildId);
      if (!guild) continue;

      let due = false;
      if (t.kind === 'every_minutes') {
        const last = new Date(rule.lastRunAt || rule.createdAt || now).getTime();
        due = now - last >= t.everyMinutes * 60000;
      } else {
        const cur = nowIn(t.timezone || 'UTC');
        if (cur.hm === t.atTime && dayRan.get(String(rule._id)) !== cur.day) { dayRan.set(String(rule._id), cur.day); due = true; }
      }
      if (due) await runRule(rule, { guild, member: null, user: null, channel: null });
    }
  }
}

function init(discordClient) {
  if (started) return;
  started = true;
  client = discordClient;
  const safe = (name, fn) => (...a) => fn(...a).catch(e => console.error(`[Automations] ${name}:`, e.message));
  client.on('voiceStateUpdate', safe('voice', onVoice));
  client.on('guildMemberAdd', safe('join', (m) => onMember(m, 'member_join')));
  client.on('guildMemberRemove', safe('leave', (m) => onMember(m, 'member_leave')));
  client.on('messageCreate', safe('message', onMessage));
  setInterval(safe('tick', tick), 30000).unref?.();
  console.log('[Automations] engine started');
}

// ---- Creating and managing rules (called by Nova's tools) -------------------

async function createRule(message, spec) {
  const { guild } = message;
  if (!H.speakerCan(message, P.ManageGuild)) return { error: 'Only members with Manage Server can create automations.' };
  if (!store.ready()) return { error: 'The database is not connected right now, so I cannot save automations.' };

  const kind = String(spec.trigger || '');
  if (!TRIGGERS.includes(kind)) return { error: `Unknown trigger. Use one of: ${TRIGGERS.join(', ')}.` };

  const existing = await store.list(guild.id);
  if (existing.length >= MAX_RULES) return { error: `This server already has ${MAX_RULES} automations. Delete one first.` };

  const trigger = { kind };
  if (kind === 'vc_join' || kind === 'vc_leave') {
    if (spec.channel) {
      const r = H.resolveChannel(guild, spec.channel, 'voice');
      if (r.error) return { error: r.error };
      trigger.channelId = r.channel.id;
    }
  } else if (kind === 'message_keyword') {
    const kws = (Array.isArray(spec.keywords) ? spec.keywords : String(spec.keywords || '').split(','))
      .map(k => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 10);
    if (!kws.length || kws.some(k => k.length > 40)) return { error: 'Give 1 to 10 keywords, each up to 40 characters.' };
    trigger.keywords = kws;
    if (spec.channel) {
      const r = H.resolveChannel(guild, spec.channel, 'text');
      if (r.error) return { error: r.error };
      trigger.channelId = r.channel.id;
    }
  } else if (kind === 'every_minutes') {
    const m = Math.round(Number(spec.minutes));
    if (!Number.isFinite(m) || m < 5 || m > 1440) return { error: 'The interval must be between 5 and 1440 minutes.' };
    trigger.everyMinutes = m;
  } else if (kind === 'daily_at') {
    const t = String(spec.time || '').match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!t) return { error: 'Give the time as 24-hour HH:MM, for example 09:00.' };
    trigger.atTime = `${t[1].padStart(2, '0')}:${t[2]}`;
    const tz = spec.timezone || process.env.BOT_TIMEZONE || 'UTC';
    if (!validTimezone(tz)) return { error: `"${tz}" is not a valid time zone. Use a name like Asia/Kolkata.` };
    trigger.timezone = tz;
  }

  const allowed = kind === 'message_keyword' ? MESSAGE_ACTIONS : (kind === 'every_minutes' || kind === 'daily_at') ? SCHEDULE_ACTIONS : EVENT_ACTIONS;
  const rawActions = Array.isArray(spec.actions) ? spec.actions.slice(0, MAX_ACTIONS) : [];
  if (!rawActions.length) return { error: 'An automation needs at least one action.' };

  const actions = [];
  for (const a of rawActions) {
    const ak = String(a?.type || '');
    if (!allowed.includes(ak)) return { error: `The action "${ak}" is not allowed for the trigger "${kind}". Allowed: ${allowed.join(', ')}.` };
    const act = { kind: ak };
    if (ak === 'send_message' || ak === 'dm_user') {
      act.text = sanitize(a.text || DEFAULT_TEXT[kind]).slice(0, 500);
      if (ak === 'send_message' && a.channel) {
        const r = H.resolveChannel(guild, a.channel, 'any');
        if (r.error) return { error: r.error };
        act.channelId = r.channel.id;
      }
    } else if (ak === 'add_role' || ak === 'remove_role') {
      if (!H.speakerCan(message, P.ManageRoles)) return { error: 'Role automations need the Manage Roles permission.' };
      const r = H.resolveRole(guild, a.role);
      if (r.error) return { error: r.error };
      const block = H.roleBlock(message, r.role);
      if (block) return { error: block };
      act.roleId = r.role.id;
    } else if (ak === 'timeout') {
      if (!H.speakerCan(message, P.ModerateMembers)) return { error: 'Timeout automations need the Timeout Members permission.' };
      const m = Math.round(Number(a.minutes));
      if (!Number.isFinite(m) || m < 1 || m > 1440) return { error: 'Timeout minutes must be between 1 and 1440.' };
      act.minutes = m;
    } else if (ak === 'delete_message') {
      if (!H.speakerCan(message, P.ManageMessages)) return { error: 'Delete automations need the Manage Messages permission.' };
    } else if (ak === 'react') {
      act.text = String(a.text || '').trim().slice(0, 60);
      if (!act.text) return { error: 'Give an emoji to react with.' };
    }
    actions.push(act);
  }

  // Same trigger already automated? Update that rule instead of stacking a duplicate (double greetings).
  const sig = (t) => JSON.stringify([t.kind, t.channelId || '', [...(t.keywords || [])].sort(), t.everyMinutes || '', t.atTime || '', t.timezone || '']);
  const dup = existing.find(r => sig(r.trigger) === sig(trigger));
  if (dup) {
    const description = String(spec.description || '').slice(0, 200);
    await store.update(dup._id, { $set: { actions, description, enabled: true } });
    await reloadGuild(guild.id);
    const updated = { ...dup, actions, description, enabled: true };
    return { rule: updated, replaced: dup.n, summary: describe(updated, guild) };
  }
  const overlap = existing.find(r => r.enabled !== false && r.trigger.kind === trigger.kind && r.actions.some(a => a.kind === 'send_message')
    && actions.some(a => a.kind === 'send_message') && (!r.trigger.channelId || !trigger.channelId) && ['vc_join', 'vc_leave'].includes(kind));

  const doc = await store.create({
    guildId: guild.id,
    n: await store.nextN(guild.id),
    description: String(spec.description || '').slice(0, 200),
    createdBy: message.author.id,
    originChannelId: message.channel.id,
    enabled: true,
    trigger,
    actions,
    cooldownSec: kind === 'message_keyword' ? 3 : 15,
    exemptStaff: true,
    runCount: 0,
  });
  if (!cache.has(guild.id)) cache.set(guild.id, []);
  cache.get(guild.id).push(doc);
  return { rule: doc, summary: describe(doc, guild), note: overlap ? `Note: automation #${overlap.n} also sends a message for this event, so people may get two messages.` : undefined };
}

async function listRules(guild) {
  if (!store.ready()) return { error: 'The database is not connected right now.' };
  const rules = await store.list(guild.id);
  return { rules: rules.map(r => ({ summary: describe(r, guild), runs: r.runCount || 0 })) };
}

async function findByNumber(message, n) {
  const rules = await store.list(message.guild.id);
  return rules.find(r => r.n === Math.round(Number(n)));
}

async function deleteRule(message, n) {
  if (!H.speakerCan(message, P.ManageGuild)) return { error: 'Only members with Manage Server can delete automations.' };
  if (!store.ready()) return { error: 'The database is not connected right now.' };
  const rule = await findByNumber(message, n);
  if (!rule) return { error: `There is no automation #${n}.` };
  await store.remove(rule._id);
  await reloadGuild(message.guild.id);
  return { summary: describe(rule, message.guild) };
}

/** Stop (delete or pause) automations by number, trigger type, channel or keyword. */
async function stopRules(message, spec) {
  const { guild } = message;
  if (!H.speakerCan(message, P.ManageGuild)) return { error: 'Only members with Manage Server can stop automations.' };
  if (!store.ready()) return { error: 'The database is not connected right now.' };

  const hasNumber = spec.number != null && spec.number !== '';
  if (!hasNumber && !spec.trigger && spec.all !== true) return { error: 'Say which automation to stop: its number, or what it does (for example greeting people who join voice).' };
  if (spec.trigger && !TRIGGERS.includes(spec.trigger)) return { error: `Unknown trigger. Use one of: ${TRIGGERS.join(', ')}.` };

  let matches = await store.list(guild.id);
  if (hasNumber) matches = matches.filter(r => r.n === Math.round(Number(spec.number)));
  else if (spec.all !== true) {
    matches = matches.filter(r => r.trigger.kind === spec.trigger);
    if (spec.channel) {
      const c = H.resolveChannel(guild, spec.channel, 'any');
      if (c.error) return { error: c.error };
      matches = matches.filter(r => r.trigger.channelId === c.channel.id);
    }
    if (spec.keyword) {
      const k = String(spec.keyword).toLowerCase();
      matches = matches.filter(r => (r.trigger.keywords || []).some(x => x.includes(k) || k.includes(x)));
    }
  }
  if (!matches.length) return { error: 'I found no matching automation.' };

  const summaries = [];
  for (const r of matches) {
    summaries.push(describe(r, guild));
    if (spec.pause) await store.update(r._id, { $set: { enabled: false } });
    else await store.remove(r._id);
  }
  await reloadGuild(guild.id);
  return { count: matches.length, paused: !!spec.pause, summaries };
}

async function toggleRule(message, n, enabled) {
  if (!H.speakerCan(message, P.ManageGuild)) return { error: 'Only members with Manage Server can change automations.' };
  if (!store.ready()) return { error: 'The database is not connected right now.' };
  const rule = await findByNumber(message, n);
  if (!rule) return { error: `There is no automation #${n}.` };
  await store.update(rule._id, { $set: { enabled: !!enabled } });
  await reloadGuild(message.guild.id);
  return { summary: describe({ ...rule, enabled: !!enabled }, message.guild) };
}

// Test hooks
function _setStore(s) { store = s; loaded = false; cache.clear(); lastRun.clear(); guildWindow.clear(); dayRan.clear(); }
function _attach(c) { client = c; }

module.exports = {
  init, createRule, listRules, deleteRule, stopRules, toggleRule, describe, TRIGGERS,
  _internals: { fire, tick, onVoice, onMember, onMessage, fmt, keywordHit, nowIn, _setStore, _attach, ensureLoaded },
};
