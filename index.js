/**
 * ╔══════════════════════════════════════════════════════════════════╗
 *   GUARDIAN ANGEL — Security • Moderation • Music • Community
 *   Nine protection layers, AI trust scoring, live dashboard.
 * ╚══════════════════════════════════════════════════════════════════╝
 */
require('dotenv').config();

console.log("Groq key loaded:", !!process.env.GROQ_API_KEY);
console.log("Groq key prefix:",
    process.env.GROQ_API_KEY?.slice(0, 4)
);
const { execFile } = require('child_process');

if (process.env.YTDLP_PATH) {
  execFile(
    process.env.YTDLP_PATH,
    ['--version'],
    (error, stdout, stderr) => {
      console.log('YTDLP VERSION:', stdout?.trim() || 'Unavailable');
      console.log('YTDLP ERROR:', error?.message || 'None');
      console.log('YTDLP STDERR:', stderr?.trim() || '');
    }
  );
} else {
  console.log('ℹ️  YTDLP_PATH is not set — skipping optional yt-dlp version check.');
}
console.log("MONGO_URI detected:", !!process.env.MONGO_URI);
const fs = require('fs');

console.log("FILE CHECK:", {
  root: fs.existsSync('/yt-dlp'),
  container: fs.existsSync('/home/container/yt-dlp')
});
const dns = require('node:dns');
const http = require('node:http');
const { Client, GatewayIntentBits, Partials, Collection, Options } = require('discord.js');
const mongoose = require('mongoose');

const theme = require('./src/ui/theme');
theme.installBranding();

// ── Environment check (fail fast with a clear message) ───────
if (!process.env.TOKEN) {
  console.error('❌ TOKEN is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
if (!process.env.MONGO_URI) console.warn('⚠️  MONGO_URI is missing — database features will not work.');

// Some hosts can't resolve MongoDB SRV records; set USE_CUSTOM_DNS=false to skip this.
if (process.env.USE_CUSTOM_DNS !== 'false') {
  try { dns.setServers(['1.1.1.1', '8.8.8.8']); } catch (e) { console.warn('⚠️  Could not set custom DNS:', e.message); }
}

// ── Keep-alive / health endpoint (optional) ──────────────────
// Needed on platforms that ping a web port (Railway/Render). Panel hosts such as
// Pterodactyl-style ones don't need it — set DISABLE_HEALTH_SERVER=true there.
if (process.env.DASHBOARD !== 'true' && process.env.DISABLE_HEALTH_SERVER !== 'true') {
  const port = process.env.PORT || process.env.SERVER_PORT || 3000;
  const srv = http.createServer((req, res) => {
    const ready = client?.isReady?.();
    res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: ready ? 'ok' : 'starting', uptime: Math.floor(process.uptime()) }));
  });
  srv.on('error', (e) => console.warn(`⚠️  [Health] Could not open port ${port} (${e.code}) — continuing without it. Set DISABLE_HEALTH_SERVER=true to silence this.`));
  srv.listen(port, () => console.log(`🩺 [Health] Listening on :${port}`));
}

const SecurityDecisionEngine = require('./src/core/decisionEngine');
const PermissionEngine       = require('./src/core/permissionEngine');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildWebhooks,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.Reaction],
  allowedMentions: { parse: ['users'], repliedUser: false }, // never let the bot ping @everyone / roles by accident
  // Low-RAM friendly (free hosts give ~512 MB): small message cache, no presence cache, periodic sweeps
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 50,
    PresenceManager: 0,
  }),
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: { interval: 300, lifetime: 900 },
  },
});
theme.setClient(client);

// ══════════════════════════════════════════════════════════════
//  RUNTIME STATE — The Bot's Brain Memory
// ══════════════════════════════════════════════════════════════
client.state = {
  // Collections
  commands:       new Collection(),
  prefixCommands: new Collection(),
  cooldowns:      new Collection(),

  // Layer 2: Threat Detection
  spamMap:        new Map(),   // guildId:userId → [timestamps]
  channelMsgMap:  new Map(),   // guildId:userId:channelId → [timestamps]
  raidJoins:      new Map(),   // guildId → [{ts, ageDays, hasAvatar}]
  nukeTracker:    new Map(),   // guildId:userId:type → [timestamps]
  inviteTracker:  new Map(),   // guildId:inviteCode → {uses, inviterId, joinedUsers:[]}
  inviteSpike:    new Map(),   // guildId → [timestamps]
  phishHistory:   new Map(),   // userId → count

  // Layer 3: Identity & Trust
  trustCache:     new Map(),   // userId:guildId → score
  riskCache:      new Map(),   // userId:guildId → score
  fingerprintMap: new Map(),   // userId → behaviourFingerprint
  altSuspects:    new Map(),   // guildId → Set(userId)

  // Layer 4: Protection
  shadowBanned:   new Map(),   // guildId → Set(userId)
  quarantined:    new Map(),   // guildId → Map(userId → {end, savedRoles})
  lockdownState:  new Set(),   // guildIds in lockdown
  honeypotRoles:  new Map(),   // guildId → roleId

  // Layer 5: Monitoring
  ghostAlerts:    new Set(),   // guildIds with ghost mode on
  vcSpy:          new Map(),   // userId → {joinTime, hops:[channelIds], muteTime}
  activityTimeout:new Map(),   // guildId:userId → timeoutRef

  // Layer 6: Intelligence / Time Machine
  timeMachine:    new Map(),   // guildId → [eventLog entries]

  // Layer 8: Backup
  backupStore:    new Map(),   // guildId → {channels, roles, emojis, timestamp}

  // Prediction
  predictRaid:    new Map(),   // guildId → {score, signals:[]}
};

client.commands       = client.state.commands;
client.prefixCommands = client.state.prefixCommands;
client.security = new SecurityDecisionEngine(client);
client.perms    = new PermissionEngine(client);

// ══════════════════════════════════════════════════════════════
//  DATABASE  (auto-retry so a slow Atlas cluster doesn't leave the bot DB-less)
// ══════════════════════════════════════════════════════════════
async function connectDB(attempt = 1) {
  if (!process.env.MONGO_URI) return;
  try {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
    console.log('✅ [DB] MongoDB connected');
  } catch (e) {
    const wait = Math.min(30000, attempt * 5000);
    console.error(`❌ [DB] Connection failed (attempt ${attempt}): ${e.message} — retrying in ${wait / 1000}s`);
    setTimeout(() => connectDB(attempt + 1), wait);
  }
}
mongoose.connection.on('disconnected', () => console.warn('⚠️  [DB] MongoDB disconnected'));
mongoose.connection.on('reconnected',  () => console.log('✅ [DB] MongoDB reconnected'));
connectDB();

// ══════════════════════════════════════════════════════════════
//  HANDLERS
// ══════════════════════════════════════════════════════════════
const commandHandler = require('./src/handlers/commandHandler');
commandHandler(client);
require('./src/handlers/eventHandler')(client);

// ══════════════════════════════════════════════════════════════
//  READY
// ══════════════════════════════════════════════════════════════
const timers = [];
client.once('clientReady', async () => {
  const line = (t) => `║ ${t.padEnd(52)} ║`;
  console.log(`\n╔${'═'.repeat(54)}╗`);
  console.log(line(`🛡️  GUARDIAN ANGEL v${theme.VERSION} ONLINE`));
  console.log(line(`Logged in as ${client.user.tag}`));
  console.log(line(`Servers: ${client.guilds.cache.size}   Commands: ${client.commands.size}`));
  console.log(`╚${'═'.repeat(54)}╝\n`);

  await commandHandler.registerSlash(client);

  const rotate = [
    () => ({ name: `🛡️ ${client.guilds.cache.size} servers | /help`, type: 3 }),
    () => ({ name: '🎵 music • /play', type: 2 }),
    () => ({ name: '🔒 anti-raid • anti-nuke', type: 3 }),
  ];
  let i = 0;
  const setStatus = () => client.user.setActivity(rotate[i++ % rotate.length]());
  setStatus();
  timers.push(setInterval(setStatus, 60_000));

  const safe = (fn, label) => () => Promise.resolve().then(fn).catch(e => console.error(`[${label}]`, e.message));
  require('./src/protection/shadowBan').loadCache().catch(() => {});
  timers.push(require('./src/systems/recoveryScheduler').startRecoveryScheduler(client));
  timers.push(setInterval(safe(() => require('./src/detection/honeypot').auditHoneypots(client), 'honeypot'), 30 * 60 * 1000));
  timers.push(setInterval(safe(() => require('./src/protection/activityTimeout').checkAll(client), 'activity'), 5 * 60 * 1000));
  timers.push(setInterval(safe(() => require('./src/identity/threatDatabase').sync(client), 'threatDB'), 6 * 60 * 60 * 1000));
  safe(() => require('./src/identity/threatDatabase').sync(client), 'threatDB')();
  timers.push(setInterval(safe(() => require('./src/backup/backupEngine').autoBackupAll(client), 'backup'), 24 * 60 * 60 * 1000));
  timers.push(require('./src/core/janitor').start(client));

  if (process.env.DASHBOARD === 'true') require('./dashboard/server')(client);
});

client.on('error', (e) => console.error('⚠️ [Client]', e.message));
client.on('warn',  (m) => console.warn('⚠️ [Client]', m));
client.on('shardDisconnect', (ev, id) => console.warn(`⚠️ [Shard ${id}] disconnected (${ev.code})`));
client.on('shardReconnecting', (id) => console.log(`🔄 [Shard ${id}] reconnecting…`));

// ── Process safety net ───────────────────────────────────────
process.on('unhandledRejection', (err) => console.error('⚠️ [Unhandled Rejection]', err?.stack || err));
process.on('uncaughtException',  (err) => console.error('🔥 [Uncaught Exception]', err?.stack || err));

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 ${signal} received — shutting down cleanly…`);
  try {
    timers.forEach(t => t && clearInterval(t));
    await require('./src/core/cache').flush().catch(() => {});   // don't lose buffered message stats
    await client.destroy();
    await mongoose.disconnect().catch(() => {});
  } finally { process.exit(0); }
}
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(process.env.TOKEN)
  .then(() => console.log('✅ [Login] Authenticated with Discord'))
  .catch(err => { console.error('❌ [Login] Failed:', err.message); process.exit(1); });

module.exports = client;
