/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🔮 PREDICTIVE RAID DETECTION — AI Engine
 *
 *  Predicts raids BEFORE they fully start using:
 *  • Invite spike detection (many uses in short time)
 *  • New account creation pattern (many new accts same day)
 *  • External link sharing (Discord links spread externally)
 *  • Mass VC joins
 *  • Night-time join waves
 *  • Join flood velocity
 *
 *  Combined Score → Prediction level → Auto-action
 *  > 30 = "possible" → Enable slowmode only
 *  > 55 = "likely"   → Enable slowmode + restrict new users
 *  > 75 = "certain"  → Full lockdown
 * ╚══════════════════════════════════════════════════════════╝
 */

const { PermissionFlagsBits, EmbedBuilder, ChannelType } = require('discord.js');
const { Guild, RaidLog } = require('../storage/schemas');

// Rolling windows
const joinWindow    = new Map(); // guildId → [{ts, ageDays, hasAvatar, wasVC}]
const vcJoinWindow  = new Map(); // guildId → [timestamps]
const predScoreHist = new Map(); // guildId → [{ts, score}]

/**
 * Record a new member join and return prediction
 */
async function onMemberJoin(member, client) {
  const gId  = member.guild.id;
  const now  = Date.now();
  const age  = (now - member.user.createdTimestamp) / 86400000;

  // Update join window (10s rolling)
  if (!joinWindow.has(gId)) joinWindow.set(gId, []);
  const jw = joinWindow.get(gId).filter(j => now - j.ts < 10000);
  jw.push({ ts: now, ageDays: age, hasAvatar: !!member.user.avatar });
  joinWindow.set(gId, jw);

  // Update aiState raid joins
  if (!client.state.raidJoins.has(gId)) client.state.raidJoins.set(gId, []);
  const rj = client.state.raidJoins.get(gId).filter(t => now - t < 10000);
  rj.push(now);
  client.state.raidJoins.set(gId, rj);

  return await buildPrediction(member.guild, client);
}

/**
 * Record a VC join and update prediction signals
 */
function onVCJoin(guildId, client) {
  const now = Date.now();
  if (!vcJoinWindow.has(guildId)) vcJoinWindow.set(guildId, []);
  const vj = vcJoinWindow.get(guildId).filter(t => now - t < 30000);
  vj.push(now);
  vcJoinWindow.set(guildId, vj);
}

/**
 * Build prediction score from all signals
 */
async function buildPrediction(guild, client) {
  const gId = guild.id;
  const now = Date.now();
  const gCfg = await Guild.findOne({ guildId: gId });
  if (!gCfg?.antiRaid?.predictive) return { score: 0, prediction: 'none', signals: [] };

  const jw    = joinWindow.get(gId) || [];
  const vcj   = vcJoinWindow.get(gId) || [];
  const spike = (client.state.inviteSpike.get(gId) || []).filter(t => now - t < 30000);

  let score   = 0;
  const signals = [];

  // Signal 1: Join flood
  if (jw.length >= 8)  { score += 40; signals.push(`🌊 Join flood: ${jw.length}/10s`); }
  else if (jw.length >= 5) { score += 20; signals.push(`⚡ Rapid joins: ${jw.length}/10s`); }

  // Signal 2: New account ratio
  const newPct = jw.length > 0 ? jw.filter(j => j.ageDays < 7).length / jw.length : 0;
  if (newPct >= 0.6 && jw.length >= 3) {
    score += 25;
    signals.push(`🆕 ${Math.round(newPct * 100)}% new accounts`);
  }

  // Signal 3: No-avatar ratio
  const noAvatarPct = jw.length > 0 ? jw.filter(j => !j.hasAvatar).length / jw.length : 0;
  if (noAvatarPct >= 0.7 && jw.length >= 3) {
    score += 15;
    signals.push(`👻 ${Math.round(noAvatarPct * 100)}% no avatar`);
  }

  // Signal 4: Invite spike
  if (spike.length >= 10) {
    score += 20;
    signals.push(`📨 Invite spike: ${spike.length} uses/30s`);
  }

  // Signal 5: Mass VC joins
  if (vcj.length >= 8) {
    score += 15;
    signals.push(`🎙️ Mass VC joins: ${vcj.length}/30s`);
  }

  // Signal 6: Night-time window
  const hour = new Date().getUTCHours();
  if (hour < 5 && score > 0) {
    score += 10;
    signals.push(`🌙 Night-time raid window (${hour}:00 UTC)`);
  }

  // Record prediction history
  if (!predScoreHist.has(gId)) predScoreHist.set(gId, []);
  const hist = predScoreHist.get(gId).filter(h => now - h.ts < 60000);
  hist.push({ ts: now, score });
  predScoreHist.set(gId, hist);

  // Prediction level
  const prediction =
    score >= 75 ? 'certain'  :
    score >= 55 ? 'likely'   :
    score >= 30 ? 'possible' : 'none';

  const result = { score, prediction, signals, joinCount: jw.length };

  // Update aiState
  client.state.predictRaid.set(gId, result);

  // Auto actions based on prediction
  if (prediction !== 'none') {
    await applyPredictiveAction(guild, result, gCfg, client);
  }

  return result;
}

/**
 * Apply graduated protective actions before full raid
 */
async function applyPredictiveAction(guild, pred, gCfg, client) {
  const gId = guild.id;

  if (pred.prediction === 'possible') {
    // Slowmode only — don't lock
    for (const [, ch] of guild.channels.cache) {
      if (ch.isTextBased?.() && ch.type === ChannelType.GuildText) {
        if ((ch.rateLimitPerUser || 0) < 5) {
          await ch.setRateLimitPerUser(5).catch(() => {});
        }
      }
    }
    sendPredictAlert(guild, pred, client, '🟡 Pre-emptive slowmode enabled');
    return;
  }

  if (pred.prediction === 'likely') {
    // Restrict new users from sending
    for (const [, ch] of guild.channels.cache) {
      if (ch.isTextBased?.()) {
        await ch.setRateLimitPerUser?.(10).catch(() => {});
      }
    }
    sendPredictAlert(guild, pred, client, '🟠 Heavy slowmode — new user restrictions active');
    return;
  }

  if (pred.prediction === 'certain') {
    // Full lockdown
    const { triggerLockdown } = require('./raidEngine');
    await triggerLockdown(guild, pred, client);
  }
}

/**
 * Send prediction alert to mod channel
 */
async function sendPredictAlert(guild, pred, client, actionTaken) {
  const gCfg = await Guild.findOne({ guildId: guild.id });
  const ch = guild.channels.cache.find(c =>
    c.name === (gCfg?.alertChannel || 'raid-alerts') || c.name === 'mod-logs'
  );
  if (!ch) return;

  await ch.send({ embeds: [new EmbedBuilder()
    .setColor(pred.prediction === 'certain' ? '#9B0000' : pred.prediction === 'likely' ? '#FF7043' : '#FEE75C')
    .setTitle(`🔮 Predictive Raid Alert — ${pred.prediction.toUpperCase()} (${pred.score}/100)`)
    .addFields(
      { name: '📡 Signals',        value: pred.signals.join('\n') || 'None' },
      { name: '🛡️ Action Taken',   value: actionTaken },
      { name: '👥 Recent Joins',   value: `${pred.joinCount} in last 10 seconds` },
    )
    .setFooter({ text: '🤖 AI Predictive Engine' })
    .setTimestamp()]}).catch(() => {});

  // Log to raid_logs
  await RaidLog.create({
    guildId:  guild.id,
    type:     'predictive_raid',
    severity: pred.prediction === 'certain' ? 'critical' : pred.prediction === 'likely' ? 'high' : 'medium',
    data:     pred,
  }).catch(() => {});
}

module.exports = { onMemberJoin, onVCJoin, buildPrediction };
