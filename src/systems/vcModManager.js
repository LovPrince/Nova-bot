/**
 * VC Moderation Manager — Sticky/Timed Server Mute, Deafen, Advanced Drag, Swap, Split & Interactive Panel
 */
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  UserSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
  PermissionFlagsBits,
} = require('discord.js');
const { Guild, VcMute } = require('../storage/schemas');
const TimeMachine = require('../intelligence/timeMachine');
const { fetchMember, findLogChannel, checkModHierarchy } = require('../core/guildHelpers');

// Active panel selections per moderator: `${guildId}:${modId}` -> { userIds: [], destChannelId: null, vcId: null }
const panelSelections = new Map();
// Active in-memory mute expiry timers: `${guildId}:${userId}` -> Timeout
const muteTimers = new Map();

async function _logVcAction(guild, title, description, color = '#5865F2', type = 'vc_mod', executor = null, target = null, client = null) {
  const gCfg = await Guild.findOne({ guildId: guild.id }).lean().catch(() => null);
  const logCh = findLogChannel(guild, gCfg);
  if (logCh) {
    await logCh.send({
      embeds: [new EmbedBuilder()
        .setColor(color)
        .setTitle(title)
        .setDescription(description)
        .setTimestamp()],
    }).catch(() => {});
  }
  if (executor) {
    TimeMachine.record(guild.id, type, { executor, target, extra: { description } }, client).catch(() => {});
  }
}

// ══════════════════════════════════════════════════════════════
//  TIMED & STICKY VC SERVER MUTE
// ══════════════════════════════════════════════════════════════
async function applyVcMute(guild, actorMember, targetMember, options = {}, client = null) {
  const { durationMs = null, sticky = true, reason = `Server muted by ${actorMember.user.tag}` } = options;

  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MuteMembers)) {
    return { error: 'I am missing the **Mute Members** permission.' };
  }

  const hier = checkModHierarchy(actorMember, targetMember, guild);
  if (!hier.ok) return { error: `❌ ${hier.reason}` };

  if (!targetMember.voice?.channel) {
    return { error: `❌ **${targetMember.user.tag}** is not in a voice channel.` };
  }

  try {
    await targetMember.voice.setMute(true, reason);
  } catch (err) {
    return { error: `❌ Failed to server-mute: \`${err.message}\`` };
  }

  const expiresAt = durationMs ? new Date(Date.now() + durationMs) : null;
  await VcMute.findOneAndUpdate(
    { guildId: guild.id, userId: targetMember.id, active: true },
    {
      guildId:     guild.id,
      userId:      targetMember.id,
      moderatorId: actorMember.id,
      reason,
      sticky:      !!sticky,
      expiresAt,
      active:      true,
    },
    { upsert: true, new: true }
  ).catch(() => {});

  const timerKey = `${guild.id}:${targetMember.id}`;
  if (muteTimers.has(timerKey)) {
    clearTimeout(muteTimers.get(timerKey));
    muteTimers.delete(timerKey);
  }
  if (durationMs && durationMs > 0 && durationMs <= 2_147_483_647) {
    const t = setTimeout(() => expireVcMute(guild, targetMember.id, client), durationMs);
    muteTimers.set(timerKey, t);
  }

  const durText = expiresAt ? `\n⏰ **Expires:** <t:${Math.floor(expiresAt.getTime() / 1000)}:R>` : '';
  await _logVcAction(
    guild,
    '🔇 VC Server Mute',
    `**Target:** ${targetMember.user.tag} (${targetMember.id})\n**Moderator:** ${actorMember.user.tag}\n**Channel:** ${targetMember.voice.channel.name}\n**Sticky:** ${sticky ? 'Yes' : 'No'}${durText}\n**Reason:** ${reason}`,
    '#ED4245',
    'vc_mute',
    actorMember.user,
    targetMember.user,
    client
  );

  return { success: true, expiresAt, sticky: !!sticky, channelName: targetMember.voice.channel.name };
}

async function removeVcMute(guild, actorMember, targetMember, reason = null, client = null) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MuteMembers)) {
    return { error: 'I am missing the **Mute Members** permission.' };
  }

  const timerKey = `${guild.id}:${targetMember.id}`;
  if (muteTimers.has(timerKey)) {
    clearTimeout(muteTimers.get(timerKey));
    muteTimers.delete(timerKey);
  }

  await VcMute.updateMany(
    { guildId: guild.id, userId: targetMember.id, active: true },
    { active: false }
  ).catch(() => {});

  const finalReason = reason || `Server unmuted by ${actorMember?.user?.tag || 'System'}`;
  if (targetMember.voice?.channel) {
    try {
      await targetMember.voice.setMute(false, finalReason);
    } catch (err) {
      return { error: `❌ Failed to server-unmute: \`${err.message}\`` };
    }
  }

  if (actorMember) {
    await _logVcAction(
      guild,
      '🔊 VC Server Unmute',
      `**Target:** ${targetMember.user.tag} (${targetMember.id})\n**Moderator:** ${actorMember.user.tag}\n**Reason:** ${finalReason}`,
      '#57F287',
      'vc_mute',
      actorMember.user,
      targetMember.user,
      client
    );
  }

  return { success: true, inVC: !!targetMember.voice?.channel };
}

async function expireVcMute(guild, userId, client = null) {
  muteTimers.delete(`${guild.id}:${userId}`);
  const doc = await VcMute.findOne({ guildId: guild.id, userId, active: true }).catch(() => null);
  if (!doc) return;
  await VcMute.updateMany({ guildId: guild.id, userId, active: true }, { active: false }).catch(() => {});

  const member = await fetchMember(guild, userId);
  if (member?.voice?.channel && member.voice.serverMute) {
    await member.voice.setMute(false, '⏰ Timed VC server mute expired').catch(() => {});
  }
}

async function enforceStickyMuteOnVoiceState(oldState, newState, client) {
  if (!newState.channelId) return;
  const member = newState.member;
  if (!member || member.user.bot) return;

  const doc = await VcMute.findOne({ guildId: newState.guild.id, userId: member.id, active: true }).catch(() => null);
  if (!doc) return;

  // Check if expired
  if (doc.expiresAt && Date.now() >= new Date(doc.expiresAt).getTime()) {
    await VcMute.updateMany({ guildId: newState.guild.id, userId: member.id, active: true }, { active: false }).catch(() => {});
    if (newState.serverMute) {
      await member.voice.setMute(false, '⏰ Timed VC server mute expired').catch(() => {});
    }
    return;
  }

  // Re-apply sticky mute if user joined VC unmuted or was unmuted manually while sticky active
  if (doc.sticky && !newState.serverMute) {
    await member.voice.setMute(true, `🔒 Sticky VC mute: ${doc.reason}`).catch(() => {});
  }
}

async function checkExpiredVcMutes(client) {
  const now = new Date();
  const expired = await VcMute.find({ active: true, expiresAt: { $ne: null, $lte: now } }).catch(() => []);
  for (const doc of expired) {
    const guild = client.guilds.cache.get(doc.guildId);
    await VcMute.findByIdAndUpdate(doc._id, { active: false }).catch(() => {});
    if (!guild) continue;
    const member = await fetchMember(guild, doc.userId);
    if (member?.voice?.channel && member.voice.serverMute) {
      await member.voice.setMute(false, '⏰ Timed VC server mute expired').catch(() => {});
    }
  }
}

// ══════════════════════════════════════════════════════════════
//  ADVANCED VC DRAG / SWAP / SPLIT / SUMMON
// ══════════════════════════════════════════════════════════════
async function dragMember(guild, actorMember, targetMember, destChannel, client = null) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    return { error: '❌ I am missing the **Move Members** permission.' };
  }
  const destPerms = destChannel.permissionsFor(me);
  if (!destPerms?.has(PermissionFlagsBits.Connect) || !destPerms?.has(PermissionFlagsBits.MoveMembers)) {
    return { error: `❌ I don't have **Connect / Move Members** permission in **${destChannel.name}**.` };
  }
  const hier = checkModHierarchy(actorMember, targetMember, guild);
  if (!hier.ok && targetMember.id !== actorMember.id) {
    return { error: `❌ ${hier.reason}` };
  }
  if (!targetMember.voice?.channel) {
    return { error: `❌ **${targetMember.user.tag}** is not in any voice channel right now.` };
  }
  if (targetMember.voice.channelId === destChannel.id) {
    return { error: `⚠️ **${targetMember.user.tag}** is already in **${destChannel.name}**.` };
  }

  const fromName = targetMember.voice.channel.name;
  try {
    await targetMember.voice.setChannel(destChannel, `VC drag by ${actorMember.user.tag}`);
  } catch (err) {
    return { error: `❌ Failed to move **${targetMember.user.tag}**: \`${err.message}\`` };
  }

  await _logVcAction(
    guild,
    '🔀 VC Member Dragged',
    `**Target:** ${targetMember.user.tag}\n**Route:** ${fromName} ➡️ ${destChannel.name}\n**Moderator:** ${actorMember.user.tag}`,
    '#57F287',
    'vc_drag',
    actorMember.user,
    targetMember.user,
    client
  );

  return { success: true, fromName, toName: destChannel.name };
}

async function massDrag(guild, actorMember, fromChannel, destChannel, options = {}, client = null) {
  const { roleFilter = null, excludeBots = false } = options;
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    return { error: '❌ I am missing the **Move Members** permission.' };
  }
  if (fromChannel.id === destChannel.id) {
    return { error: '❌ Source and destination voice channels cannot be the same!' };
  }

  let members = [...fromChannel.members.values()];
  if (excludeBots) members = members.filter(m => !m.user.bot);
  if (roleFilter)  members = members.filter(m => m.roles.cache.has(roleFilter.id));

  if (!members.length) {
    return { error: `❌ No matching members found in **${fromChannel.name}**.` };
  }

  let moved = 0;
  let failed = 0;
  for (const m of members) {
    try {
      await m.voice.setChannel(destChannel, `Mass VC drag by ${actorMember.user.tag}`);
      moved++;
    } catch {
      failed++;
    }
  }

  await _logVcAction(
    guild,
    '🌪️ Mass VC Drag',
    `**Moved:** ${moved} member${moved !== 1 ? 's' : ''}${failed ? ` (${failed} failed)` : ''}\n**Route:** ${fromChannel.name} ➡️ ${destChannel.name}\n**Moderator:** ${actorMember.user.tag}`,
    '#5865F2',
    'vc_drag',
    actorMember.user,
    null,
    client
  );

  return { success: true, moved, failed };
}

async function dragByRole(guild, actorMember, role, destChannel, client = null) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    return { error: '❌ I am missing the **Move Members** permission.' };
  }

  const voiceChannels = guild.channels.cache.filter(
    c => (c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice) && c.id !== destChannel.id
  );

  const targets = [];
  for (const [, ch] of voiceChannels) {
    for (const [, m] of ch.members) {
      if (m.roles.cache.has(role.id)) targets.push(m);
    }
  }

  if (!targets.length) {
    return { error: `❌ No members with <@&${role.id}> are currently in other voice channels.` };
  }

  let moved = 0;
  let failed = 0;
  for (const m of targets) {
    try {
      await m.voice.setChannel(destChannel, `Role VC drag (@${role.name}) by ${actorMember.user.tag}`);
      moved++;
    } catch {
      failed++;
    }
  }

  await _logVcAction(
    guild,
    '🎭 Role VC Drag',
    `**Role:** ${role.name}\n**Moved:** ${moved} member${moved !== 1 ? 's' : ''} ➡️ **${destChannel.name}**\n**Moderator:** ${actorMember.user.tag}`,
    '#5865F2',
    'vc_drag',
    actorMember.user,
    null,
    client
  );

  return { success: true, moved, failed };
}

async function swapChannels(guild, actorMember, channelA, channelB, client = null) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    return { error: '❌ I am missing the **Move Members** permission.' };
  }
  if (channelA.id === channelB.id) {
    return { error: '❌ Pick two different voice channels to swap.' };
  }

  const membersA = [...channelA.members.values()];
  const membersB = [...channelB.members.values()];
  if (!membersA.length && !membersB.length) {
    return { error: '❌ Both voice channels are empty.' };
  }

  let moved = 0;
  let failed = 0;
  for (const m of membersA) {
    try { await m.voice.setChannel(channelB, `VC swap by ${actorMember.user.tag}`); moved++; } catch { failed++; }
  }
  for (const m of membersB) {
    try { await m.voice.setChannel(channelA, `VC swap by ${actorMember.user.tag}`); moved++; } catch { failed++; }
  }

  await _logVcAction(
    guild,
    '🔄 VC Channel Swap',
    `**Swapped:** ${channelA.name} ⇄ ${channelB.name}\n**Members Moved:** ${moved}${failed ? ` (${failed} failed)` : ''}\n**Moderator:** ${actorMember.user.tag}`,
    '#5865F2',
    'vc_drag',
    actorMember.user,
    null,
    client
  );

  return { success: true, moved, failed, countA: membersA.length, countB: membersB.length };
}

async function splitChannel(guild, actorMember, fromChannel, channelA, channelB, excludeBots = true, client = null) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    return { error: '❌ I am missing the **Move Members** permission.' };
  }
  if (channelA.id === channelB.id) {
    return { error: '❌ Destination channels A and B must be different!' };
  }

  let members = [...fromChannel.members.values()];
  if (excludeBots) members = members.filter(m => !m.user.bot);
  if (members.length < 2) {
    return { error: `❌ Need at least 2 members in **${fromChannel.name}** to split.` };
  }

  // Fisher-Yates shuffle for balanced random teams
  for (let i = members.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [members[i], members[j]] = [members[j], members[i]];
  }

  const half = Math.ceil(members.length / 2);
  const teamA = members.slice(0, half);
  const teamB = members.slice(half);

  let movedA = 0;
  let movedB = 0;
  for (const m of teamA) {
    try { await m.voice.setChannel(channelA, `VC split by ${actorMember.user.tag}`); movedA++; } catch {}
  }
  for (const m of teamB) {
    try { await m.voice.setChannel(channelB, `VC split by ${actorMember.user.tag}`); movedB++; } catch {}
  }

  await _logVcAction(
    guild,
    '✂️ VC Channel Split',
    `**Source:** ${fromChannel.name}\n**Team A (${channelA.name}):** ${movedA}\n**Team B (${channelB.name}):** ${movedB}\n**Moderator:** ${actorMember.user.tag}`,
    '#5865F2',
    'vc_drag',
    actorMember.user,
    null,
    client
  );

  return { success: true, movedA, movedB };
}

async function summonAll(guild, actorMember, destChannel, excludeBots = true, client = null) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    return { error: '❌ I am missing the **Move Members** permission.' };
  }

  const voiceChannels = guild.channels.cache.filter(
    c => (c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice) && c.id !== destChannel.id
  );

  let moved = 0;
  let failed = 0;
  for (const [, ch] of voiceChannels) {
    for (const [, m] of ch.members) {
      if (excludeBots && m.user.bot) continue;
      try {
        await m.voice.setChannel(destChannel, `VC summon all by ${actorMember.user.tag}`);
        moved++;
      } catch {
        failed++;
      }
    }
  }

  if (moved === 0 && failed === 0) {
    return { error: '❌ No members found in other voice channels.' };
  }

  await _logVcAction(
    guild,
    '📣 VC Summon All',
    `**Moved:** ${moved} member${moved !== 1 ? 's' : ''} ➡️ **${destChannel.name}**\n**Moderator:** ${actorMember.user.tag}`,
    '#5865F2',
    'vc_drag',
    actorMember.user,
    null,
    client
  );

  return { success: true, moved, failed };
}

// ══════════════════════════════════════════════════════════════
//  INTERACTIVE VC MODERATION PANEL
// ══════════════════════════════════════════════════════════════
function buildVcPanelPayload(guild, moderator, targetVC) {
  const members = targetVC ? [...targetVC.members.values()] : [];
  const memberLines = members.length
    ? members.slice(0, 20).map(m => {
        const muteIcon = m.voice.serverMute ? '🔇' : m.voice.selfMute ? '🎙️' : '🔊';
        const deafIcon = m.voice.serverDeaf ? '🔕' : m.voice.selfDeaf ? '🙉' : '';
        return `${muteIcon}${deafIcon} <@${m.id}>${m.user.bot ? ' `[BOT]`' : ''}`;
      }).join('\n')
    : '*No members in this voice channel.*';

  const sel = panelSelections.get(`${guild.id}:${moderator.id}`);
  const pickedText = sel?.userIds?.length
    ? sel.userIds.map(id => `<@${id}>`).join(', ')
    : '*Select member(s) below first*';

  const embed = new EmbedBuilder()
    .setColor('#EB459E')
    .setTitle(`🎙️ VC Moderation Panel${targetVC ? ` — ${targetVC.name}` : ''}`)
    .setDescription(
      `**Members in VC (${members.length}):**\n${memberLines}\n\n` +
      `**Selected Target(s):** ${pickedText}`
    )
    .setFooter({ text: 'Select users below, then click an action or choose a destination VC to drag!' })
    .setTimestamp();

  const rowUsers = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(`vcmod_users_${moderator.id}`)
      .setPlaceholder('👤 Select member(s) to mute / deafen / drag / kick...')
      .setMinValues(1)
      .setMaxValues(10)
  );

  const rowDest = new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(`vcmod_dest_${moderator.id}`)
      .setPlaceholder('🔀 Drag selected member(s) to another Voice Channel...')
      .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
  );

  const rowBtns1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`vcmod_mute_${moderator.id}`).setLabel('Server Mute').setEmoji('🔇').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`vcmod_unmute_${moderator.id}`).setLabel('Unmute').setEmoji('🔊').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`vcmod_deafen_${moderator.id}`).setLabel('Deafen').setEmoji('🔕').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`vcmod_undeafen_${moderator.id}`).setLabel('Undeafen').setEmoji('🔔').setStyle(ButtonStyle.Success),
  );

  const rowBtns2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`vcmod_pull_${moderator.id}`).setLabel('Drag to My VC').setEmoji('🔀').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`vcmod_kick_${moderator.id}`).setLabel('Disconnect').setEmoji('👢').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`vcmod_refresh_${moderator.id}`).setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [rowUsers, rowDest, rowBtns1, rowBtns2] };
}

async function handleVcModComponent(interaction, client) {
  const id = interaction.customId;
  if (!id.startsWith('vcmod_')) return false;

  const parts = id.split('_'); // vcmod_<action>_<ownerId>
  const action = parts[1];
  const ownerId = parts[2];

  if (interaction.user.id !== ownerId && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: '❌ Only the moderator who opened this panel can use it.', flags: 64 });
    return true;
  }

  const key = `${interaction.guild.id}:${ownerId}`;
  if (!panelSelections.has(key)) panelSelections.set(key, { userIds: [] });
  const state = panelSelections.get(key);

  if (interaction.isUserSelectMenu() && action === 'users') {
    state.userIds = interaction.values;
    await interaction.update(buildVcPanelPayload(interaction.guild, interaction.member, interaction.member.voice?.channel));
    return true;
  }

  if (interaction.isChannelSelectMenu() && action === 'dest') {
    const destId = interaction.values[0];
    const destCh = interaction.guild.channels.cache.get(destId);
    if (!state.userIds.length) {
      await interaction.reply({ content: '⚠️ Select at least one user in the User menu first!', flags: 64 });
      return true;
    }
    if (!interaction.member.permissions.has(PermissionFlagsBits.MoveMembers)) {
      await interaction.reply({ content: '❌ You need **Move Members** permission.', flags: 64 });
      return true;
    }
    await interaction.deferUpdate();
    let ok = 0;
    const errs = [];
    for (const uid of state.userIds) {
      const m = await fetchMember(interaction.guild, uid);
      if (!m) continue;
      const res = await dragMember(interaction.guild, interaction.member, m, destCh, client);
      if (res.success) ok++;
      else errs.push(res.error);
    }
    await interaction.editReply(buildVcPanelPayload(interaction.guild, interaction.member, interaction.member.voice?.channel)).catch(() => {});
    await interaction.followUp({
      content: `🔀 Dragged **${ok}** member${ok !== 1 ? 's' : ''} ➡️ **${destCh.name}**` + (errs.length ? `\n${errs.slice(0, 3).join('\n')}` : ''),
      flags: 64,
    }).catch(() => {});
    return true;
  }

  if (interaction.isButton()) {
    if (action === 'refresh') {
      await interaction.update(buildVcPanelPayload(interaction.guild, interaction.member, interaction.member.voice?.channel));
      return true;
    }

    if (!state.userIds.length) {
      await interaction.reply({ content: '⚠️ Select at least one user from the dropdown first!', flags: 64 });
      return true;
    }

    const permMap = {
      mute: PermissionFlagsBits.MuteMembers,
      unmute: PermissionFlagsBits.MuteMembers,
      deafen: PermissionFlagsBits.DeafenMembers,
      undeafen: PermissionFlagsBits.DeafenMembers,
      pull: PermissionFlagsBits.MoveMembers,
      kick: PermissionFlagsBits.MoveMembers,
    };
    if (permMap[action] && !interaction.member.permissions.has(permMap[action])) {
      await interaction.reply({ content: '❌ You lack the required voice moderation permission.', flags: 64 });
      return true;
    }

    await interaction.deferUpdate();
    let ok = 0;
    const notes = [];

    for (const uid of state.userIds) {
      const m = await fetchMember(interaction.guild, uid);
      if (!m) continue;

      if (action === 'mute') {
        const r = await applyVcMute(interaction.guild, interaction.member, m, { sticky: true }, client);
        if (r.success) ok++; else notes.push(r.error);
      } else if (action === 'unmute') {
        const r = await removeVcMute(interaction.guild, interaction.member, m, null, client);
        if (r.success) ok++; else notes.push(r.error);
      } else if (action === 'deafen' || action === 'undeafen') {
        if (!m.voice?.channel) { notes.push(`❌ ${m.user.tag} not in VC.`); continue; }
        const hier = checkModHierarchy(interaction.member, m, interaction.guild);
        if (!hier.ok) { notes.push(`❌ ${hier.reason}`); continue; }
        await m.voice.setDeaf(action === 'deafen', `Panel by ${interaction.user.tag}`).then(() => ok++).catch(e => notes.push(e.message));
      } else if (action === 'pull') {
        const myVC = interaction.member.voice?.channel;
        if (!myVC) { notes.push('❌ You must be in a VC to pull users.'); break; }
        const r = await dragMember(interaction.guild, interaction.member, m, myVC, client);
        if (r.success) ok++; else notes.push(r.error);
      } else if (action === 'kick') {
        if (!m.voice?.channel) { notes.push(`❌ ${m.user.tag} not in VC.`); continue; }
        const hier = checkModHierarchy(interaction.member, m, interaction.guild);
        if (!hier.ok) { notes.push(`❌ ${hier.reason}`); continue; }
        await m.voice.disconnect(`Panel disconnect by ${interaction.user.tag}`).then(() => ok++).catch(e => notes.push(e.message));
      }
    }

    await interaction.editReply(buildVcPanelPayload(interaction.guild, interaction.member, interaction.member.voice?.channel)).catch(() => {});
    await interaction.followUp({
      content: `✅ Action **${action}** applied to **${ok}** member${ok !== 1 ? 's' : ''}.` + (notes.length ? `\n${notes.slice(0, 3).join('\n')}` : ''),
      flags: 64,
    }).catch(() => {});
    return true;
  }

  return false;
}

module.exports = {
  applyVcMute,
  removeVcMute,
  expireVcMute,
  enforceStickyMuteOnVoiceState,
  checkExpiredVcMutes,
  dragMember,
  massDrag,
  dragByRole,
  swapChannels,
  splitChannel,
  summonAll,
  buildVcPanelPayload,
  handleVcModComponent,
};
