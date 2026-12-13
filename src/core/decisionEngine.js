/**
 * ╔══════════════════════════════════════════════════════════╗
 *  LAYER 1 — Security Decision Engine
 *  The central brain. All events flow through here.
 *  Decides: detect → assess → act → log → alert
 * ╚══════════════════════════════════════════════════════════╝
 */

const { EmbedBuilder } = require('discord.js');
// ✅ FIXED
const { Guild: GuildModel, Member: MemberModel, Punish: PunishModel } = require('../storage/schemas');
const TimeMachine = require('../intelligence/timeMachine');

class SecurityDecisionEngine {
  constructor(client) {
    this.client = client;
  }

  // ── Core Decision Flow ────────────────────────────────────
  // Event → Detect → Trust/Risk → Decide → Execute → Log → Alert
  async process(event, data) {
    const { guild, member, executor } = data;
    if (!guild) return;

    // Build context
    const ctx = {
      event,
      guild,
      member,
      executor,
      gCfg:    await GuildModel.findOne({ guildId: guild.id }),
      mData:   member ? await MemberModel.findOne({ userId: member.id, guildId: guild.id }) : null,
    };

    // Is executor whitelisted?
    if (executor && this._isWhitelisted(ctx.gCfg, executor.id)) {
      ctx.whitelisted = true;
    }

    // Log to Time Machine
    TimeMachine.record(guild.id, event, data, this.client);

    return ctx;
  }

  // ── Smart Escalation Engine ───────────────────────────────
  async escalate(member, guild, reason, currentOffences) {
    const PUNISH_FLOW = ['warn', 'mute_5m', 'mute_30m', 'kick', 'ban'];
    const step = Math.min(currentOffences, PUNISH_FLOW.length - 1);
    const action = PUNISH_FLOW[step];

    await PunishModel.create({
      userId:      member.id,
      guildId:     guild.id,
      moderatorId: this.client.user.id,
      action,
      reason,
      automated:   true,
    });

    switch (action) {
      case 'warn':
        return { action, detail: 'Warning issued' };
      case 'mute_5m':
        await member.timeout(5 * 60 * 1000, reason).catch(() => {});
        return { action, detail: 'Muted 5 minutes' };
      case 'mute_30m':
        await member.timeout(30 * 60 * 1000, reason).catch(() => {});
        return { action, detail: 'Muted 30 minutes' };
      case 'kick':
        await member.kick(reason).catch(() => {});
        return { action, detail: 'Kicked' };
      case 'ban':
        await member.ban({ reason }).catch(() => {});
        return { action, detail: 'Permanently banned' };
    }
  }

  // ── Immediate Ban (no escalation — nukes, raids etc.) ─────
  async immediateBan(member, reason) {
    if (!member?.bannable) return false;
    await member.ban({ reason: `🛡️ Security: ${reason}` }).catch(() => {});
    await PunishModel.create({
      userId: member.id, guildId: member.guild.id,
      moderatorId: this.client.user.id,
      action: 'ban', reason, automated: true,
    }).catch(() => {});
    return true;
  }

  // ── Revert Role Permission ────────────────────────────────
  async revertPermission(role, oldPermBitfield, reason) {
    await role.setPermissions(oldPermBitfield, reason).catch(() => {});
  }

  // ── Check Whitelist ───────────────────────────────────────
  _isWhitelisted(gCfg, userId) {
    return userId === process.env.OWNER_ID ||
           gCfg?.whitelist?.includes(userId);
  }

  isWhitelisted(gCfg, userId) {
    return this._isWhitelisted(gCfg, userId);
  }

  // ── Track nuke actions (10s window) ──────────────────────
  trackNuke(guildId, userId, type, limitSecs = 10) {
    const key = `${guildId}:${userId}:${type}`;
    const now = Date.now();
    const arr = (this.client.state.nukeTracker.get(key) || [])
      .filter(t => now - t < limitSecs * 1000);
    arr.push(now);
    this.client.state.nukeTracker.set(key, arr);
    return arr.length;
  }

  // ── Get audit log executor ────────────────────────────────
  async getAuditExec(guild, auditType, maxAgeMs = 5000) {
    try {
      const logs = await guild.fetchAuditLogs({ type: auditType, limit: 1 });
      const e = logs.entries.first();
      if (!e || Date.now() - e.createdTimestamp > maxAgeMs) return null;
      return e.executor;
    } catch { return null; }
  }
}

module.exports = SecurityDecisionEngine;
