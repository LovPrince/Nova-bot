/**
 * ╔══════════════════════════════════════════════════════════╗
 *  LAYER 5 — Data Storage Schemas
 *  Collections: members, guilds, punishments, raid_logs,
 *               trust_scores, backups, threat_db
 * ╚══════════════════════════════════════════════════════════╝
 */
const { Schema, model, models } = require('mongoose');

// ══════════════════════════════════════════════════════════
//  MEMBER SCHEMA — Full user security profile
// ══════════════════════════════════════════════════════════
const memberSchema = new Schema({
  userId:   { type: String, required: true },
  guildId:  { type: String, required: true },

  // Trust Score inputs
  activeDays:       { type: Number, default: 0 },
  messageCount:     { type: Number, default: 0 },
  voiceMinutes:     { type: Number, default: 0 },
  warningCount:     { type: Number, default: 0 },
  spamFlags:        { type: Number, default: 0 },
  suspiciousLinks:  { type: Number, default: 0 },
  reportedCount:    { type: Number, default: 0 },
  helpfulActions:   { type: Number, default: 0 },
  serverStayDays:   { type: Number, default: 0 },

  // Risk inputs
  rejoinCount:      { type: Number,  default: 0 },
  vcHopCount:       { type: Number,  default: 0 },
  firstMsgWasLink:  { type: Boolean, default: false },
  hasPostedFirst:   { type: Boolean, default: false },
  lastJoinTime:     Date,

  // Computed
  trustScore:  { type: Number, default: 50 },
  riskScore:   { type: Number, default: 0  },
  threatLevel: { type: String, enum: ['safe','low','medium','high','critical'], default: 'safe' },

  // Behaviour fingerprint
  fingerprint: {
    avgTypingSpeed:  { type: Number, default: 0 },
    activHours:      [Number],          // 0-23
    prefChannels:    [String],
    msgPattern:      { type: String },  // hash of behaviour signature
    lastUpdated:     Date,
  },

  // Shadow ban
  shadowBanned: { type: Boolean, default: false },

  // Quarantine
  quarantined:       { type: Boolean, default: false },
  savedRoles:        [String],
  quarantineEnd:     Date,
  quarantineExtended:{ type: Boolean, default: false },

  // Extra Owner
  extraOwner:   { type: String, enum: ['trusted','normal',null], default: null },
  whitelisted:  { type: Boolean, default: false },

  // Alt detection
  possibleAltOf: String,

  // Invite tracking
  invitedBy: String,

  // Activity timeout
  lastActivity: { type: Date, default: Date.now },
  verifiedAt:   Date,

  // Join history
  joinHistory: [{ timestamp: Date, ip_hash: String }],

  firstSeen:    { type: Date, default: Date.now },
  lastSeen:     { type: Date, default: Date.now },
  lastActiveDay:Date,

}, { timestamps: true });

memberSchema.index({ userId: 1, guildId: 1 }, { unique: true });

// ══════════════════════════════════════════════════════════
//  GUILD SCHEMA — Server config & stats
// ══════════════════════════════════════════════════════════
const guildSchema = new Schema({
  guildId:  { type: String, required: true, unique: true },
  prefix:   { type: String, default: '!' },

  // Channels
  logChannel:    String,
  alertChannel:  String,
  ghostAlertDM:  String,  // owner DM for ghost mode

  // Whitelist / Extra Owners
  whitelist:   [String],
  extraOwners: { trusted: [String], normal: [String] },
  trustedRoles:[String],

  // Anti-Nuke
  antiNuke: {
    enabled: { type: Boolean, default: true },
    limits:  { bans: Number, channelDelete: Number, roleDelete: Number, channelCreate: Number },
    honeypotRoleId: String,
    honeypotEnabled:{ type: Boolean, default: false },
  },

  // Anti-Raid
  antiRaid: {
    enabled:        { type: Boolean, default: true },
    joinThreshold:  { type: Number, default: 8 },
    autoLockdown:   { type: Boolean, default: true },
    locked:         { type: Boolean, default: false },
    predictive:     { type: Boolean, default: true },
  },

  // AutoMod
  automod: {
    enabled:       { type: Boolean, default: true },
    antiSpam:      { type: Boolean, default: true },
    antiLinks:     { type: Boolean, default: true },
    antiPhish:     { type: Boolean, default: true },
    antiCaps:      { type: Boolean, default: true },
    antiMention:   { type: Boolean, default: true },
    badWords:      [String],
    linkWhitelist: [String],
    ignoredRoles:  [String],
    ignoredChs:    [String],
  },

  // Activity timeout
  activityTimeout: {
    enabled:    { type: Boolean, default: false },
    daysLimit:  { type: Number, default: 3 },
    kickNew:    { type: Boolean, default: true },
  },

  // Shadow ban tracking
  shadowBannedUsers: [String],

  // Quarantine role
  quarantineRoleId: String,

  // Ghost mode
  ghostMode: { type: Boolean, default: false },

  // Invite intelligence
  inviteTracking: { type: Boolean, default: true },
  inviterPunishThreshold: { type: Number, default: 3 },

  // Voice Spy
  quarantineVCId: String,
  vcSpy: {
    enabled:      { type: Boolean, default: true },
    muteLimitMins:{ type: Number, default: 30 },
    hopLimit:     { type: Number, default: 5 },
  },

  // Captcha Verification
  captcha: {
    enabled:        { type: Boolean, default: false },
    pendingRoleId:  String,
    memberRoleId:   String,
    verifyChannel:  String,
  },

  // Community & AI features
  confessionsChannelId: String,
  aiChatChannelId:      String,
  aiMoodDetection:      { type: Boolean, default: false },
  ghostPingDetection:   { type: Boolean, default: true },
  ghostPingAutoPunish:  { type: Boolean, default: true },

  // Hydra-style Music System
  music: {
    channelId:       String,
    controllerMsgId: String,
    djRoleId:        String,
    twentyFourSeven: { type: Boolean, default: false },
    defaultVolume:   { type: Number, default: 80 },
    autoplay:        { type: Boolean, default: false },
  },

  // Stats
  stats: {
    totalMessages:  { type: Number, default: 0 },
    totalJoins:     { type: Number, default: 0 },
    raidAttempts:   { type: Number, default: 0 },
    nukeAttempts:   { type: Number, default: 0 },
    phishBlocked:   { type: Number, default: 0 },
    spamBlocked:    { type: Number, default: 0 },
    shadowBans:     { type: Number, default: 0 },
    joinHistory:    [{ date: Date, count: Number }],
  },

}, { timestamps: true });

// ══════════════════════════════════════════════════════════
//  PUNISHMENT SCHEMA
// ══════════════════════════════════════════════════════════
const punishSchema = new Schema({
  userId:      { type: String, required: true },
  guildId:     { type: String, required: true },
  moderatorId: { type: String, required: true },
  action:      { type: String, enum: ['warn','mute_5m','mute_30m','kick','ban','shadowban','quarantine'], required: true },
  reason:      { type: String, default: 'No reason' },
  automated:   { type: Boolean, default: false },
  active:      { type: Boolean, default: true },
}, { timestamps: true });

punishSchema.index({ userId: 1, guildId: 1 });

// ══════════════════════════════════════════════════════════
//  RAID LOG SCHEMA — Attack timeline for Time Machine
// ══════════════════════════════════════════════════════════
const raidLogSchema = new Schema({
  guildId:    { type: String, required: true },
  type:       { type: String, required: true },  // raid, nuke, phish, spam, etc.
  severity:   { type: String, enum: ['low','medium','high','critical'] },
  data:       { type: Schema.Types.Mixed },       // full event snapshot
  executorId: String,
  executorTag:String,
  resolved:   { type: Boolean, default: false },
  timestamp:  { type: Date, default: Date.now },
});

raidLogSchema.index({ guildId: 1, timestamp: -1 });

// ══════════════════════════════════════════════════════════
//  BACKUP SCHEMA — Server structure snapshot
// ══════════════════════════════════════════════════════════
const backupSchema = new Schema({
  guildId:   { type: String, required: true },
  label:     { type: String, default: 'auto' },
  data: {
    channels:    { type: Schema.Types.Mixed },
    roles:       { type: Schema.Types.Mixed },
    emojis:      { type: Schema.Types.Mixed },
    guildInfo:   { type: Schema.Types.Mixed },
  },
  createdAt: { type: Date, default: Date.now },
});

// ══════════════════════════════════════════════════════════
//  THREAT DATABASE — Global known bad actors
// ══════════════════════════════════════════════════════════
const threatSchema = new Schema({
  userId:    { type: String, required: true, unique: true },
  username:  String,
  reason:    String,
  type:      { type: String, enum: ['raider','scammer','phisher','nuker','spammer'] },
  reportedBy:[String],  // guild IDs that reported
  confirmed: { type: Boolean, default: false },
  addedAt:   { type: Date, default: Date.now },
});

// ══════════════════════════════════════════════════════════
//  PROFILE SCHEMA — Custom user profiles
// ══════════════════════════════════════════════════════════
const profileSchema = new Schema({
  userId:   { type: String, required: true },
  guildId:  { type: String, required: true },
  bio:      { type: String, default: '' },
  color:    { type: String, default: '#5865F2' },
  badges:   [{ name: String, emoji: String, earnedAt: Date }],
  level:    { type: Number, default: 1 },
  xp:       { type: Number, default: 0 },
  vcXp:     { type: Number, default: 0 },
  rep:      { type: Number, default: 0 },
  lastRepGiven: Date,
  lastDaily:    Date,
}, { timestamps: true });
profileSchema.index({ userId: 1, guildId: 1 }, { unique: true });

// ══════════════════════════════════════════════════════════
//  CONFESSION SCHEMA — Anonymous confessions
// ══════════════════════════════════════════════════════════
const confessionSchema = new Schema({
  guildId:    { type: String, required: true },
  authorHash: { type: String, required: true }, // hashed userId for anonymity
  content:    { type: String, required: true },
  messageId:  String, // Discord message ID in confessions channel
  approved:   { type: Boolean, default: true },
  reportCount:{ type: Number, default: 0 },
}, { timestamps: true });

// ══════════════════════════════════════════════════════════
//  GIVEAWAY SCHEMA
// ══════════════════════════════════════════════════════════
const giveawaySchema = new Schema({
  guildId:    { type: String, required: true },
  channelId:  { type: String, required: true },
  messageId:  String,
  hostId:     { type: String, required: true },
  prize:      { type: String, required: true },
  winnerCount:{ type: Number, default: 1 },
  entries:    [String], // userIds
  winners:    [String],
  endsAt:     { type: Date, required: true },
  ended:      { type: Boolean, default: false },
  active:     { type: Boolean, default: true },
}, { timestamps: true });

// ══════════════════════════════════════════════════════════
//  TEMP PERM SCHEMA — Time-based role access
// ══════════════════════════════════════════════════════════
const tempPermSchema = new Schema({
  guildId:   { type: String, required: true },
  userId:    { type: String, required: true },
  roleId:    { type: String, required: true },
  grantedBy: String,
  reason:    String,
  expiresAt: { type: Date, required: true },
  expired:   { type: Boolean, default: false },
}, { timestamps: true });

// ══════════════════════════════════════════════════════════
//  POLL SCHEMA
// ══════════════════════════════════════════════════════════
const pollSchema = new Schema({
  guildId:   { type: String, required: true },
  channelId: { type: String, required: true },
  messageId: String,
  hostId:    { type: String, required: true },
  question:  { type: String, required: true },
  options:   [{ label: String, votes: { type: Number, default: 0 }, voters: [String] }],
  endsAt:    Date,
  ended:     { type: Boolean, default: false },
}, { timestamps: true });

// ══════════════════════════════════════════════════════════
//  VC MUTE SCHEMA — Persistent / Timed / Sticky VC Server Mutes
// ══════════════════════════════════════════════════════════
const vcMuteSchema = new Schema({
  guildId:     { type: String, required: true },
  userId:      { type: String, required: true },
  moderatorId: { type: String, required: true },
  reason:      { type: String, default: 'VC server muted' },
  sticky:      { type: Boolean, default: true },
  expiresAt:   { type: Date, default: null },
  active:      { type: Boolean, default: true },
}, { timestamps: true });
vcMuteSchema.index({ guildId: 1, userId: 1 });

// ══════════════════════════════════════════════════════════
//  EXPORTS
// ══════════════════════════════════════════════════════════
const safe = (name, schema) => models[name] || model(name, schema);

module.exports = {
  Member:     safe('Member',     memberSchema),
  Guild:      safe('Guild',      guildSchema),
  Punish:     safe('Punish',     punishSchema),
  RaidLog:    safe('RaidLog',    raidLogSchema),
  Backup:     safe('Backup',     backupSchema),
  Threat:     safe('Threat',     threatSchema),
  Profile:    safe('Profile',    profileSchema),
  Confession: safe('Confession', confessionSchema),
  Giveaway:   safe('Giveaway',   giveawaySchema),
  TempPerm:   safe('TempPerm',   tempPermSchema),
  Poll:       safe('Poll',       pollSchema),
  VcMute:     safe('VcMute',     vcMuteSchema),
};
