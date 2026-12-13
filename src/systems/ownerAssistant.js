/**
 * ownerAssistant — Persistent personal-assistant brain for OWNER_ID:
 *  - Long-term facts & preferences (injected into Nova's prompt)
 *  - Persistent tasks/notes & scheduled reminders (MongoDB + memory fallback)
 *  - Auto-AFK tracking (activity-based + manual toggle + welcome-back summary)
 *  - Incident log & executive briefings ("catch me up")
 */
const mongoose = require('mongoose');

const DEFAULT_AUTO_AFK_MINS = Math.max(5, Number(process.env.OWNER_AUTO_AFK_MINS) || 30);
const TICK_MS = 30_000;

let models = null;
function getModels() {
  if (models) return models;
  const { Schema, models: reg, model } = mongoose;

  const profileSchema = new Schema({
    ownerId:            { type: String, required: true, unique: true },
    afk:                { type: Boolean, default: false },
    afkReason:          { type: String, default: '' },
    afkSince:           Date,
    autoAfkEnabled:     { type: Boolean, default: true },
    autoAfkMinutes:     { type: Number, default: DEFAULT_AUTO_AFK_MINS },
    activeGuildId:      String,
    lastSeenAt:         { type: Date, default: Date.now },
    guardianEnabled:    { type: Boolean, default: true },
    voiceAnnouncements: { type: Boolean, default: true },
    aliases:            { type: [String], default: [] },
  }, { timestamps: true });

  const memorySchema = new Schema({
    ownerId:   { type: String, required: true, index: true },
    n:         { type: Number, required: true },
    kind:      { type: String, enum: ['fact', 'note', 'task'], default: 'fact' },
    text:      { type: String, required: true },
    done:      { type: Boolean, default: false },
  }, { timestamps: true });

  const reminderSchema = new Schema({
    ownerId:   { type: String, required: true, index: true },
    guildId:   String,
    channelId: String,
    deliverTo: { type: String, enum: ['dm', 'channel'], default: 'channel' },
    text:      { type: String, required: true },
    remindAt:  { type: Date, required: true, index: true },
    fired:     { type: Boolean, default: false },
  }, { timestamps: true });

  const incidentSchema = new Schema({
    ownerId:    { type: String, required: true, index: true },
    guildId:    { type: String, required: true },
    channelId:  { type: String, required: true },
    messageId:  { type: String, required: true },
    authorId:   { type: String, required: true },
    authorTag:  String,
    content:    String,
    category:   { type: String, enum: ['hostile', 'question', 'praise', 'casual'], default: 'casual' },
    severity:   { type: String, enum: ['low', 'medium', 'high'], default: 'low' },
    botReply:   String,
    seen:       { type: Boolean, default: false },
    actionTaken:String,
  }, { timestamps: true });

  models = {
    Profile:  reg.OwnerProfile  || model('OwnerProfile',  profileSchema),
    Memory:   reg.OwnerMemory   || model('OwnerMemory',   memorySchema),
    Reminder: reg.OwnerReminder || model('OwnerReminder', reminderSchema),
    Incident: reg.OwnerIncident || model('OwnerIncident', incidentSchema),
  };
  return models;
}

const dbReady = () => mongoose.connection.readyState === 1;
const ownerId = () => (process.env.OWNER_ID || '').trim() || null;

// In-memory cache/fallback so everything keeps working smoothly even if DB is offline
const state = {
  profile: {
    afk: false,
    afkReason: '',
    afkSince: null,
    autoAfkEnabled: true,
    autoAfkMinutes: DEFAULT_AUTO_AFK_MINS,
    activeGuildId: process.env.GUILD_ID || null,
    lastSeenAt: Date.now(),
    guardianEnabled: true,
    voiceAnnouncements: true,
    aliases: [],
  },
  memories: [],   // fallback if DB offline
  reminders: [],  // fallback if DB offline
  incidents: [],  // fallback if DB offline
  loaded: false,
  welcomeNotifiedAt: 0,
};

let _client = null;
let _timer = null;

function parseEnvAliases() {
  return String(process.env.OWNER_ALIASES || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(s => s.length >= 2);
}

async function loadProfile() {
  const id = ownerId();
  if (!id || !dbReady()) return state.profile;
  try {
    const { Profile } = getModels();
    let doc = await Profile.findOne({ ownerId: id }).lean();
    if (!doc) {
      doc = (await Profile.create({
        ownerId: id,
        autoAfkMinutes: DEFAULT_AUTO_AFK_MINS,
        activeGuildId: process.env.GUILD_ID || null,
        aliases: parseEnvAliases(),
      })).toObject();
    }
    state.profile = {
      afk: !!doc.afk,
      afkReason: doc.afkReason || '',
      afkSince: doc.afkSince ? new Date(doc.afkSince).getTime() : null,
      autoAfkEnabled: doc.autoAfkEnabled !== false,
      autoAfkMinutes: doc.autoAfkMinutes || DEFAULT_AUTO_AFK_MINS,
      activeGuildId: doc.activeGuildId || state.profile.activeGuildId,
      lastSeenAt: doc.lastSeenAt ? new Date(doc.lastSeenAt).getTime() : Date.now(),
      guardianEnabled: doc.guardianEnabled !== false,
      voiceAnnouncements: doc.voiceAnnouncements !== false,
      aliases: Array.isArray(doc.aliases) ? doc.aliases : [],
    };
    state.loaded = true;
  } catch (e) {
    console.error('[OwnerAssistant] loadProfile error:', e.message);
  }
  return state.profile;
}

async function saveProfile(patch) {
  Object.assign(state.profile, patch);
  const id = ownerId();
  if (!id || !dbReady()) return state.profile;
  try {
    const { Profile } = getModels();
    await Profile.updateOne({ ownerId: id }, { $set: patch }, { upsert: true });
  } catch (e) {
    console.error('[OwnerAssistant] saveProfile error:', e.message);
  }
  return state.profile;
}

function getProfile() { return state.profile; }

function getAliases(client) {
  const set = new Set([...parseEnvAliases(), ...(state.profile.aliases || []).map(s => s.toLowerCase())]);
  const id = ownerId();
  if (id && client) {
    const u = client.users.cache.get(id);
    if (u?.username && u.username.length >= 3) set.add(u.username.toLowerCase());
    if (u?.globalName && u.globalName.length >= 3) set.add(u.globalName.toLowerCase());
    for (const g of client.guilds.cache.values()) {
      const m = g.members.cache.get(id);
      if (m?.displayName && m.displayName.length >= 3) set.add(m.displayName.toLowerCase());
    }
  }
  return [...set];
}

// ── AFK & Activity Tracking ──────────────────────────────────

async function setAfk(afk, reason = '') {
  const patch = {
    afk: !!afk,
    afkReason: afk ? String(reason || 'Away').slice(0, 200) : '',
    afkSince: afk ? new Date() : null,
  };
  await saveProfile({ ...patch, afkSince: afk ? Date.now() : null });
  return state.profile;
}

async function recordOwnerActivity(client, message) {
  const id = ownerId();
  if (!id || message.author?.id !== id) return;
  if (!state.loaded && dbReady()) await loadProfile();

  const wasAfk = state.profile.afk;
  const afkSince = state.profile.afkSince;
  const patch = { lastSeenAt: new Date() };
  if (message.guild?.id) patch.activeGuildId = message.guild.id;

  if (wasAfk) {
    patch.afk = false;
    patch.afkReason = '';
    patch.afkSince = null;
  }

  await saveProfile({
    lastSeenAt: Date.now(),
    ...(message.guild?.id ? { activeGuildId: message.guild.id } : {}),
    ...(wasAfk ? { afk: false, afkReason: '', afkSince: null } : {}),
  });

  if (wasAfk && client && Date.now() - state.welcomeNotifiedAt > 60_000) {
    state.welcomeNotifiedAt = Date.now();
    const missed = await getUnseenIncidentCount(afkSince);
    if (missed > 0) {
      const user = await client.users.fetch(id).catch(() => null);
      user?.send(`👋 **Welcome back.** You had **${missed}** mention/incident alert(s) while away. DM me \`catch me up\` for a full briefing.`).catch(() => {});
    }
  }
}

function resolveTargetGuild(client, explicitId = null) {
  const guilds = [...(client?.guilds?.cache?.values() || [])];
  if (!guilds.length) return null;
  if (explicitId) {
    const exact = client.guilds.cache.get(explicitId);
    if (exact) return exact;
    const byName = guilds.find(g => g.name.toLowerCase().includes(String(explicitId).toLowerCase()));
    if (byName) return byName;
  }
  const preferred = state.profile.activeGuildId || process.env.GUILD_ID;
  if (preferred && client.guilds.cache.has(preferred)) return client.guilds.cache.get(preferred);
  const id = ownerId();
  if (id) {
    const owned = guilds.find(g => g.ownerId === id) || guilds.find(g => g.members.cache.has(id));
    if (owned) return owned;
  }
  return guilds[0];
}

// ── Long-Term Memory, Notes & Tasks ──────────────────────────

async function addMemory(kind, text) {
  const clean = String(text || '').trim().slice(0, 400);
  if (!clean) return { error: 'Empty memory text.' };
  const id = ownerId() || 'default';

  if (dbReady()) {
    const { Memory } = getModels();
    const last = await Memory.findOne({ ownerId: id }).sort({ n: -1 }).select('n').lean();
    const n = (last?.n || 0) + 1;
    const doc = await Memory.create({ ownerId: id, n, kind, text: clean, done: false });
    return { item: doc.toObject() };
  }
  const n = (state.memories.at(-1)?.n || 0) + 1;
  const item = { n, kind, text: clean, done: false, createdAt: new Date() };
  state.memories.push(item);
  return { item };
}

async function listMemories(kind = null, includeDone = false) {
  const id = ownerId() || 'default';
  if (dbReady()) {
    const { Memory } = getModels();
    const q = { ownerId: id };
    if (kind) q.kind = kind;
    if (!includeDone) q.done = false;
    return Memory.find(q).sort({ n: 1 }).limit(40).lean();
  }
  return state.memories.filter(m => (!kind || m.kind === kind) && (includeDone || !m.done));
}

async function removeMemory(nOrKeyword) {
  const id = ownerId() || 'default';
  const raw = String(nOrKeyword || '').trim();
  const num = Number(raw);
  if (dbReady()) {
    const { Memory } = getModels();
    if (Number.isInteger(num) && num > 0) {
      const res = await Memory.deleteOne({ ownerId: id, n: num });
      return res.deletedCount ? { deleted: 1 } : { error: `No memory/task #${num} found.` };
    }
    const all = await Memory.find({ ownerId: id }).lean();
    const match = all.filter(m => m.text.toLowerCase().includes(raw.toLowerCase()));
    if (!match.length) return { error: `No saved memory matching "${raw}".` };
    await Memory.deleteMany({ _id: { $in: match.map(m => m._id) } });
    return { deleted: match.length };
  }
  const before = state.memories.length;
  state.memories = Number.isInteger(num)
    ? state.memories.filter(m => m.n !== num)
    : state.memories.filter(m => !m.text.toLowerCase().includes(raw.toLowerCase()));
  return before === state.memories.length ? { error: 'No matching memory found.' } : { deleted: before - state.memories.length };
}

async function completeTask(n) {
  const id = ownerId() || 'default';
  const num = Math.round(Number(n));
  if (!Number.isInteger(num) || num < 1) return { error: 'Provide a valid task number.' };
  if (dbReady()) {
    const { Memory } = getModels();
    const doc = await Memory.findOneAndUpdate({ ownerId: id, n: num }, { $set: { done: true } }, { new: true }).lean();
    return doc ? { item: doc } : { error: `No task #${num} found.` };
  }
  const item = state.memories.find(m => m.n === num);
  if (!item) return { error: `No task #${num} found.` };
  item.done = true;
  return { item };
}

// ── Persistent Reminders ─────────────────────────────────────

async function addReminder({ guildId, channelId, deliverTo = 'channel', text, minutes }) {
  const id = ownerId() || 'default';
  const mins = Math.min(43200, Math.max(1, Math.round(Number(minutes) || 0)));
  if (!mins) return { error: 'Minutes must be between 1 and 43200 (30 days).' };
  const cleanText = String(text || '').trim().slice(0, 300) || 'Reminder';
  const remindAt = new Date(Date.now() + mins * 60_000);

  if (dbReady()) {
    const { Reminder } = getModels();
    const count = await Reminder.countDocuments({ ownerId: id, fired: false });
    if (count >= 25) return { error: 'Too many active reminders (limit 25).' };
    const doc = await Reminder.create({ ownerId: id, guildId, channelId, deliverTo, text: cleanText, remindAt, fired: false });
    return { reminder: doc.toObject(), minutes: mins };
  }
  const rem = { _id: String(Date.now()), ownerId: id, guildId, channelId, deliverTo, text: cleanText, remindAt, fired: false };
  state.reminders.push(rem);
  return { reminder: rem, minutes: mins };
}

async function listReminders() {
  const id = ownerId() || 'default';
  if (dbReady()) {
    const { Reminder } = getModels();
    return Reminder.find({ ownerId: id, fired: false }).sort({ remindAt: 1 }).limit(20).lean();
  }
  return state.reminders.filter(r => !r.fired);
}

// ── Incidents & Executive Briefing ───────────────────────────

async function logIncident(data) {
  const id = ownerId() || 'default';
  const doc = { ownerId: id, ...data };
  if (dbReady()) {
    try {
      const { Incident } = getModels();
      return (await Incident.create(doc)).toObject();
    } catch (e) {
      console.error('[OwnerAssistant] logIncident error:', e.message);
    }
  }
  const memDoc = { _id: String(Date.now() + Math.random()), createdAt: new Date(), seen: false, ...doc };
  state.incidents.push(memDoc);
  if (state.incidents.length > 100) state.incidents.shift();
  return memDoc;
}

async function markIncidentAction(incidentId, actionTaken) {
  if (!incidentId) return;
  if (dbReady()) {
    try {
      const { Incident } = getModels();
      await Incident.updateOne({ _id: incidentId }, { $set: { seen: true, actionTaken } });
      return;
    } catch {}
  }
  const hit = state.incidents.find(i => String(i._id) === String(incidentId));
  if (hit) { hit.seen = true; hit.actionTaken = actionTaken; }
}

async function getUnseenIncidentCount(sinceMs = null) {
  const id = ownerId() || 'default';
  const since = sinceMs ? new Date(sinceMs) : new Date(Date.now() - 24 * 3600_000);
  if (dbReady()) {
    try {
      const { Incident } = getModels();
      return await Incident.countDocuments({ ownerId: id, seen: false, createdAt: { $gte: since } });
    } catch {}
  }
  return state.incidents.filter(i => !i.seen && new Date(i.createdAt) >= since).length;
}

async function buildBriefing(client, guildId = null, hours = 24) {
  const id = ownerId() || 'default';
  const since = new Date(Date.now() - Math.max(1, Math.min(168, hours)) * 3600_000);

  let incidents = [];
  if (dbReady()) {
    const { Incident } = getModels();
    incidents = await Incident.find({ ownerId: id, createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(15).lean();
    await Incident.updateMany({ ownerId: id, seen: false }, { $set: { seen: true } }).catch(() => {});
  } else {
    incidents = state.incidents.filter(i => new Date(i.createdAt) >= since).slice(-15).reverse();
    incidents.forEach(i => { i.seen = true; });
  }

  const tasks = await listMemories('task', false);
  const reminders = await listReminders();
  const tl = guildId ? (client?.state?.timeMachine?.get(guildId) || []).slice(-10) : [];

  return {
    afk: state.profile.afk,
    hostileCount: incidents.filter(i => i.category === 'hostile').length,
    questionCount: incidents.filter(i => i.category === 'question').length,
    incidents: incidents.slice(0, 8).map(i => ({
      when: new Date(i.createdAt).toISOString().slice(11, 16) + ' UTC',
      by: i.authorTag,
      type: i.category,
      said: String(i.content || '').slice(0, 140),
      replied: i.botReply ? String(i.botReply).slice(0, 100) : null,
      action: i.actionTaken || null,
    })),
    openTasks: tasks.map(t => `#${t.n}: ${t.text}`),
    upcomingReminders: reminders.slice(0, 6).map(r => `${r.text} (at ${new Date(r.remindAt).toISOString().slice(11, 16)} UTC)`),
    recentSecurityEvents: tl.map(e => `${e.type || e.event || 'event'}${e.executor?.tag ? ` by ${e.executor.tag}` : ''}`),
  };
}

async function getPromptContext(userId, guild) {
  const id = ownerId();
  if (!id || userId !== id) return '';
  if (!state.loaded && dbReady()) await loadProfile();

  const facts = await listMemories('fact', false);
  const lines = [];
  lines.push(`You are speaking directly to your creator/boss (OWNER_ID ${id}). Serve them proactively, loyally, and concisely.`);
  if (state.profile.afk) lines.push(`Owner AFK status: ON (${state.profile.afkReason || 'Away'}).`);
  if (guild) lines.push(`Active target server: "${guild.name}" (${guild.id}).`);
  if (facts.length) {
    lines.push('Saved facts & preferences about your boss:');
    for (const f of facts.slice(0, 20)) lines.push(`- [#${f.n}] ${f.text}`);
  }
  return lines.join('\n');
}

// ── Background Tick (Reminders + Auto-AFK) ───────────────────

async function tick(client) {
  const id = ownerId();
  if (!id) return;

  // 1. Auto-AFK check
  const p = state.profile;
  if (p.autoAfkEnabled && !p.afk && p.lastSeenAt) {
    const idleMs = Date.now() - p.lastSeenAt;
    if (idleMs >= (p.autoAfkMinutes || DEFAULT_AUTO_AFK_MINS) * 60_000) {
      await setAfk(true, `Auto-AFK after ${p.autoAfkMinutes || DEFAULT_AUTO_AFK_MINS}m inactivity`);
    }
  }

  // 2. Due reminders
  const now = new Date();
  let due = [];
  if (dbReady()) {
    try {
      const { Reminder } = getModels();
      due = await Reminder.find({ fired: false, remindAt: { $lte: now } }).limit(10).lean();
      if (due.length) {
        await Reminder.updateMany({ _id: { $in: due.map(d => d._id) } }, { $set: { fired: true } });
      }
    } catch (e) {
      console.error('[OwnerAssistant] reminder tick error:', e.message);
    }
  } else {
    due = state.reminders.filter(r => !r.fired && r.remindAt <= now);
    due.forEach(r => { r.fired = true; });
  }

  for (const r of due) {
    const content = `⏰ <@${r.ownerId}> **Reminder:** ${r.text}`;
    let sent = false;
    if (r.deliverTo === 'channel' && r.channelId) {
      const ch = client.channels.cache.get(r.channelId) || await client.channels.fetch(r.channelId).catch(() => null);
      if (ch?.send) {
        sent = await ch.send({ content, allowedMentions: { users: [r.ownerId] } }).then(() => true).catch(() => false);
      }
    }
    if (!sent) {
      const u = await client.users.fetch(r.ownerId).catch(() => null);
      await u?.send(`⏰ **Reminder:** ${r.text}`).catch(() => {});
    }
  }
}

function init(client) {
  _client = client;
  if (_timer) return;
  loadProfile().catch(() => {});
  _timer = setInterval(() => tick(client).catch(() => {}), TICK_MS);
  _timer.unref?.();
  console.log('🧠 [OwnerAssistant] Personal assistant, persistent reminders & Auto-AFK ready');
}

module.exports = {
  init,
  getProfile,
  saveProfile,
  loadProfile,
  getAliases,
  setAfk,
  recordOwnerActivity,
  resolveTargetGuild,
  addMemory,
  listMemories,
  removeMemory,
  completeTask,
  addReminder,
  listReminders,
  logIncident,
  markIncidentAction,
  buildBriefing,
  getPromptContext,
  _tick: tick,
};
