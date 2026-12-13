/**
 * ╔══════════════════════════════════════════════════════════╗
 *  ⚡ PERFORMANCE CACHE & BATCH ENGINE
 *  Ultra-fast in-memory caching for Guild configs,
 *  debounced batch updates for stats, activity, and trust.
 * ╚══════════════════════════════════════════════════════════╝
 */

const mongoose = require('mongoose');
const { Guild, Member } = require('../storage/schemas');

// ── In-Memory Guild Config Cache (TTL: 60s) ───────────────────
const guildConfigCache = new Map(); // guildId → { config, expiresAt }
const GUILD_CACHE_TTL  = 60 * 1000;

async function getCachedGuildConfig(guildId) {
  const cached = guildConfigCache.get(guildId);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.config;

  // Database down? Serve stale/empty config immediately instead of hanging ~10s on
  // Mongoose's command buffer (which used to make every message handler — and so every
  // prefix command — stall or crash).
  if (mongoose.connection.readyState !== 1) return cached?.config || {};

  try {
    const config = (await Guild.findOne({ guildId }).lean()) || {};
    guildConfigCache.set(guildId, { config, expiresAt: now + GUILD_CACHE_TTL });
    return config;
  } catch (e) {
    console.error('[Cache] Guild config lookup failed:', e.message);
    return cached?.config || {};
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of guildConfigCache) if (v.expiresAt < now) guildConfigCache.delete(k);
}, 5 * 60 * 1000).unref();

function invalidateGuildConfig(guildId) {
  guildConfigCache.delete(guildId);
}

// ── Message Activity & Stats Batching ─────────────────────────
// Instead of 5 separate DB roundtrips on every single message,
// buffer counters in RAM and flush every 10 seconds.
const messageCountBuffer = new Map(); // `${guildId}:${userId}` → count
const guildMsgBuffer     = new Map(); // guildId → count

function queueMessageStats(guildId, userId) {
  const memberKey = `${guildId}:${userId}`;
  messageCountBuffer.set(memberKey, (messageCountBuffer.get(memberKey) || 0) + 1);
  guildMsgBuffer.set(guildId, (guildMsgBuffer.get(guildId) || 0) + 1);
}

// Flush buffers every 10 seconds in the background
async function flush() {
  if (messageCountBuffer.size === 0 && guildMsgBuffer.size === 0) return;

  // Flush Member message counts
  if (messageCountBuffer.size > 0) {
    const entries = [...messageCountBuffer.entries()];
    messageCountBuffer.clear();

    for (const [key, count] of entries) {
      const [guildId, userId] = key.split(':');
      Member.findOneAndUpdate(
        { userId, guildId },
        {
          $inc: { messageCount: count },
          $set: { lastActivity: new Date(), lastSeen: new Date() },
          $setOnInsert: { userId, guildId },
        },
        { upsert: true }
      ).catch(() => {});
    }
  }

  // Flush Guild total message counts
  if (guildMsgBuffer.size > 0) {
    const entries = [...guildMsgBuffer.entries()];
    guildMsgBuffer.clear();

    for (const [guildId, count] of entries) {
      Guild.findOneAndUpdate(
        { guildId },
        { $inc: { 'stats.totalMessages': count } },
        { upsert: true }
      ).catch(() => {});
    }
  }
}
const flushTimer = setInterval(() => flush().catch(() => {}), 10000);
flushTimer.unref();

module.exports = {
  getCachedGuildConfig,
  invalidateGuildConfig,
  queueMessageStats,
  flush,
};
