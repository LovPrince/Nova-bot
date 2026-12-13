/**
 * ╔══════════════════════════════════════════════════════════╗
 *  🌐 GOD BOT — Web Dashboard Server
 *  Express.js | Real-time Stats | Full Admin Control
 * ╚══════════════════════════════════════════════════════════╝
 */

const express        = require('express');
const session        = require('express-session');
const path           = require('path');
const { Guild, Member, Punish, RaidLog } = require('../src/storage/schemas');

module.exports = (client) => {
  const app  = express();
  const PORT = process.env.DASHBOARD_PORT || process.env.PORT || 3000;

  // ── Security config ───────────────────────────────────────
  const crypto = require('crypto');
  if (!process.env.DASHBOARD_PASSWORD) {
    console.error('❌ [Dashboard] DASHBOARD_PASSWORD is not set — dashboard NOT started (refusing to run unprotected).');
    return;
  }
  // A missing secret used to fall back to a public hard-coded string; generate a random one instead.
  const sessionSecret = process.env.DASHBOARD_SECRET || crypto.randomBytes(32).toString('hex');
  if (!process.env.DASHBOARD_SECRET) console.warn('⚠️  [Dashboard] DASHBOARD_SECRET not set — using a random one (logins reset on restart).');
  app.set('trust proxy', 1); // behind Railway/Render proxies

  // ── Middleware ────────────────────────────────────────────
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));
  // index:false — otherwise express.static serves index.html at "/" BEFORE the auth check below.
  app.use(express.static(path.join(__dirname, 'public'), {
    index: false,
    setHeaders: () => {},
  }));
  app.use(session({
    name: 'ga.sid',
    secret: sessionSecret,
    resave: false, saveUninitialized: false,
    cookie: {
      maxAge: 24 * 60 * 60 * 1000,
      httpOnly: true,
      sameSite: 'lax',
      secure: 'auto',
    },
  }));

  // ── Auth Middleware ───────────────────────────────────────
  const requireAuth = (req, res, next) => {
    if (req.session?.authenticated) return next();
    res.redirect('/login');
  };

  // ══════════════════════════════════════════════════════════
  //  AUTH ROUTES
  // ══════════════════════════════════════════════════════════
  app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
  });

  // Simple in-memory brute-force limiter: 5 failures / 15 min per IP
  const attempts = new Map();
  setInterval(() => { const c = Date.now() - 15 * 60 * 1000; for (const [ip, a] of attempts) if (a.first < c) attempts.delete(ip); }, 60_000).unref();

  const safeEqual = (a, b) => {
    const ha = crypto.createHash('sha256').update(String(a)).digest();
    const hb = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(ha, hb);
  };

  app.post('/login', (req, res) => {
    const ip  = req.ip;
    const rec = attempts.get(ip) || { count: 0, first: Date.now() };
    if (rec.count >= 5 && Date.now() - rec.first < 15 * 60 * 1000) return res.status(429).send('Too many attempts. Try again in 15 minutes.');

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password && safeEqual(password, process.env.DASHBOARD_PASSWORD)) {
      attempts.delete(ip);
      return req.session.regenerate((err) => {
        if (err) return res.redirect('/login?error=1');
        req.session.authenticated = true;
        res.redirect('/');
      });
    }
    attempts.set(ip, { count: rec.count + 1, first: rec.first });
    res.redirect('/login?error=1');
  });

  app.get('/logout', (req, res) => {
    req.session.destroy(() => { res.clearCookie('ga.sid'); res.redirect('/login'); });
  });

  // ══════════════════════════════════════════════════════════
  //  MAIN DASHBOARD
  // ══════════════════════════════════════════════════════════
  app.get('/', requireAuth, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  // ══════════════════════════════════════════════════════════
  //  API — BOT OVERVIEW
  // ══════════════════════════════════════════════════════════
  app.get('/api/overview', requireAuth, async (req, res) => {
    try {
      const guildCount   = client.guilds.cache.size;
      const userCount    = client.guilds.cache.reduce((a, g) => a + g.memberCount, 0);
      const cmdCount     = client.commands.size;
      const uptime       = process.uptime();
      const memUsage     = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);
      const totalPunish  = await Punish.countDocuments();
      const totalRaidLogs= await RaidLog.countDocuments();
      const shadowBanned = await Member.countDocuments({ shadowBanned: true });

      res.json({
        bot: {
          tag:       client.user.tag,
          avatarURL: client.user.displayAvatarURL({ size: 128 }),
          guildCount, userCount, cmdCount,
          uptime:    formatUptime(uptime),
          memUsage:  `${memUsage} MB`,
          ping:      `${client.ws.ping}ms`,
        },
        stats: {
          totalPunish, totalRaidLogs, shadowBanned,
          raidMap:    client.state.raidJoins.size,
          lockdowns:  client.state.lockdownState.size,
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ══════════════════════════════════════════════════════════
  //  API — GUILDS LIST
  // ══════════════════════════════════════════════════════════
  app.get('/api/guilds', requireAuth, async (req, res) => {
    const guilds = client.guilds.cache.map(g => ({
      id:          g.id,
      name:        g.name,
      icon:        g.iconURL({ size: 64 }),
      memberCount: g.memberCount,
      owner:       g.ownerId,
    }));
    res.json(guilds);
  });

  // ══════════════════════════════════════════════════════════
  //  API — GUILD DETAIL
  // ══════════════════════════════════════════════════════════
  app.get('/api/guild/:guildId', requireAuth, async (req, res) => {
    const { guildId } = req.params;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return res.status(404).json({ error: 'Guild not found' });

    const gCfg   = await Guild.findOne({ guildId });
    const recent = await RaidLog.find({ guildId }).sort({ timestamp: -1 }).limit(10).lean();
    const topPunish = await Punish.find({ guildId }).sort({ createdAt: -1 }).limit(5).lean();

    // Join history for graph
    const joinHistory = await buildJoinHistory(guildId, 7);

    res.json({
      guild: {
        id:                guildId,
        name:              guild.name,
        icon:              guild.iconURL(),
        memberCount:       guild.memberCount,
        channels:          guild.channels.cache.size,
        roles:             guild.roles.cache.size,
        verificationLevel: guild.verificationLevel,
      },
      config:    gCfg || {},
      stats:     gCfg?.stats || {},
      recentLogs:recent,
      topPunish,
      joinHistory,
      security: {
        locked:     gCfg?.antiRaid?.locked || false,
        ghostMode:  gCfg?.ghostMode        || false,
        antiNuke:   gCfg?.antiNuke?.enabled !== false,
        antiRaid:   gCfg?.antiRaid?.enabled !== false,
        automod:    gCfg?.automod?.enabled  !== false,
        prediction: gCfg?.antiRaid?.predictive !== false,
      },
    });
  });

  // ══════════════════════════════════════════════════════════
  //  API — TOGGLE SECURITY MODULES
  // ══════════════════════════════════════════════════════════
  app.post('/api/guild/:guildId/toggle', requireAuth, async (req, res) => {
    const { guildId }     = req.params;
    const { module, value } = req.body;

    const allowed = [
      'antiNuke.enabled', 'antiRaid.enabled', 'automod.enabled',
      'antiRaid.autoLockdown', 'antiRaid.predictive',
      'automod.antiSpam', 'automod.antiLinks', 'automod.antiPhish',
      'automod.antiCaps', 'automod.antiMention', 'ghostMode',
      'inviteTracking', 'activityTimeout.enabled',
      'antiNuke.honeypotEnabled',
    ];

    if (!allowed.includes(module)) {
      return res.status(400).json({ error: 'Invalid module' });
    }

    await Guild.findOneAndUpdate(
      { guildId },
      { $set: { [module]: value } },
      { upsert: true }
    );
    res.json({ success: true, module, value });
  });

  // ══════════════════════════════════════════════════════════
  //  API — LOCKDOWN CONTROL
  // ══════════════════════════════════════════════════════════
  app.post('/api/guild/:guildId/lockdown', requireAuth, async (req, res) => {
    const { guildId } = req.params;
    const { action }  = req.body; // 'lock' or 'unlock'
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return res.status(404).json({ error: 'Guild not found' });

    if (action === 'lock') {
      const { triggerLockdown } = require('../src/detection/raidEngine');
      await triggerLockdown(guild, { raidScore: 100, prediction: 'certain', signals: ['Dashboard manual lock'] }, client);
    } else {
      const { unlockServer } = require('../src/detection/raidEngine');
      await unlockServer(guild, client);
    }
    res.json({ success: true });
  });

  // ══════════════════════════════════════════════════════════
  //  API — SECURITY LOGS
  // ══════════════════════════════════════════════════════════
  app.get('/api/guild/:guildId/logs', requireAuth, async (req, res) => {
    const { guildId }   = req.params;
    const { type, limit = 50, page = 1 } = req.query;
    const query = { guildId };
    if (type) query.type = type;

    const logs  = await RaidLog.find(query)
      .sort({ timestamp: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .lean();

    const total = await RaidLog.countDocuments(query);
    res.json({ logs, total, pages: Math.ceil(total / limit) });
  });

  // ══════════════════════════════════════════════════════════
  //  API — MEMBER SEARCH
  // ══════════════════════════════════════════════════════════
  app.get('/api/guild/:guildId/member/:userId', requireAuth, async (req, res) => {
    const { guildId, userId } = req.params;
    const guild  = client.guilds.cache.get(guildId);
    const member = guild?.members.cache.get(userId);
    const mData  = await Member.findOne({ userId, guildId });
    const punishments = await Punish.find({ userId, guildId }).sort({ createdAt: -1 }).limit(10);

    res.json({
      discordData: member ? {
        tag:       member.user.tag,
        avatar:    member.user.displayAvatarURL({ size: 128 }),
        roles:     member.roles.cache.map(r => ({ id: r.id, name: r.name, color: r.hexColor })),
        joinedAt:  member.joinedAt,
        createdAt: member.user.createdAt,
      } : null,
      securityData: mData,
      punishments,
    });
  });

  // ══════════════════════════════════════════════════════════
  //  API — TOP RISK LEADERBOARD
  // ══════════════════════════════════════════════════════════
  app.get('/api/guild/:guildId/risk-board', requireAuth, async (req, res) => {
    const { guildId } = req.params;
    const top = await Member.find({ guildId, riskScore: { $gt: 0 } })
      .sort({ riskScore: -1 })
      .limit(10)
      .select('userId riskScore threatLevel trustScore spamFlags warningCount');
    res.json(top);
  });

  // ══════════════════════════════════════════════════════════
  //  API — BACKUP MANAGEMENT
  // ══════════════════════════════════════════════════════════
  app.get('/api/guild/:guildId/backups', requireAuth, async (req, res) => {
    const { listBackups } = require('../src/backup/backupEngine');
    const backups = await listBackups(req.params.guildId, 10);
    res.json(backups);
  });

  app.post('/api/guild/:guildId/backup', requireAuth, async (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Not found' });
    const { takeBackup } = require('../src/backup/backupEngine');
    const backup = await takeBackup(guild, req.body.label || 'dashboard');
    res.json({ success: true, id: backup._id });
  });

  app.post('/api/guild/:guildId/restore', requireAuth, async (req, res) => {
    const guild = client.guilds.cache.get(req.params.guildId);
    if (!guild) return res.status(404).json({ error: 'Not found' });
    const { fullRestore } = require('../src/backup/backupEngine');
    const result = await fullRestore(guild);
    res.json(result);
  });

  // ══════════════════════════════════════════════════════════
  //  API — WHITELIST MANAGEMENT
  // ══════════════════════════════════════════════════════════
  app.get('/api/guild/:guildId/whitelist', requireAuth, async (req, res) => {
    const gCfg = await Guild.findOne({ guildId: req.params.guildId });
    const list = gCfg?.whitelist || [];
    const guild = client.guilds.cache.get(req.params.guildId);
    const enriched = list.map(id => {
      const m = guild?.members.cache.get(id);
      return { id, tag: m?.user.tag || 'Unknown' };
    });
    res.json(enriched);
  });

  app.post('/api/guild/:guildId/whitelist', requireAuth, async (req, res) => {
    const { userId, action } = req.body; // action: 'add' | 'remove'
    const { guildId } = req.params;
    if (action === 'add') {
      await Guild.findOneAndUpdate({ guildId }, { $addToSet: { whitelist: userId } }, { upsert: true });
    } else {
      await Guild.findOneAndUpdate({ guildId }, { $pull: { whitelist: userId } });
    }
    res.json({ success: true });
  });

  // ══════════════════════════════════════════════════════════
  //  API — THREAT DATABASE STATS
  // ══════════════════════════════════════════════════════════
  app.get('/api/threats', requireAuth, async (req, res) => {
    const { getStats } = require('../src/identity/threatDatabase');
    const stats = await getStats();
    res.json(stats);
  });

  // ══════════════════════════════════════════════════════════
  //  API — LIVE BOT STATS (polling)
  // ══════════════════════════════════════════════════════════
  app.get('/api/live', requireAuth, (req, res) => {
    res.json({
      ping:       client.ws.ping,
      memory:     (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2),
      uptime:     formatUptime(process.uptime()),
      lockdowns:  [...client.state.lockdownState],
      predictions:[...client.state.predictRaid.entries()].map(([gId, p]) => ({
        guildId: gId, guildName: client.guilds.cache.get(gId)?.name, ...p,
      })),
      raidActive: client.state.raidJoins.size > 0,
    });
  });

  // ── Start ─────────────────────────────────────────────────
  app.listen(PORT, () => {
    console.log(`🌐 [Dashboard] Running at http://localhost:${PORT}`);
  });
};

// ── Helpers ───────────────────────────────────────────────────
function formatUptime(s) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

async function buildJoinHistory(guildId, days) {
  const result = [];
  for (let i = days - 1; i >= 0; i--) {
    const start = new Date(); start.setDate(start.getDate() - i); start.setHours(0,0,0,0);
    const end   = new Date(start); end.setHours(23,59,59,999);
    const count = await RaidLog.countDocuments({ guildId, type: /join/, timestamp: { $gte: start, $lte: end } });
    result.push({ date: start.toLocaleDateString(), count });
  }
  return result;
}
