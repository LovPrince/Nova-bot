/**
 * 🔐 CAPTCHA VERIFICATION SYSTEM
 * Button + math challenge on join.
 * Unverified users get a Pending role and can't see channels.
 */

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { Guild } = require('../storage/schemas');

const pendingVerify = new Map(); // userId → { answer, guildId, attempts, expiresAt }

/**
 * Send captcha to new member on join
 */
async function sendCaptcha(member, client) {
  const gId  = member.guild.id;
  const gCfg = await Guild.findOne({ guildId: gId }).catch(() => null);

  if (!gCfg?.captcha?.enabled) return;

  // Assign Pending role
  const pendingRole = member.guild.roles.cache.find(r =>
    r.name === (gCfg.captcha?.pendingRole || 'Unverified') ||
    r.id   === gCfg.captcha?.pendingRoleId
  );
  if (pendingRole) await member.roles.add(pendingRole).catch(() => {});

  // Generate math challenge
  const a      = Math.floor(Math.random() * 10) + 1;
  const b      = Math.floor(Math.random() * 10) + 1;
  const op     = ['+', '-', '*'][Math.floor(Math.random() * 3)];
  const answer = op === '+' ? a + b : op === '-' ? a - b : a * b;

  // Generate 4 button options (1 correct + 3 wrong)
  const options = new Set([answer]);
  while (options.size < 4) options.add(answer + (Math.floor(Math.random() * 10) - 5));
  const shuffled = [...options].sort(() => Math.random() - 0.5);

  // Store pending verification
  pendingVerify.set(member.id, {
    answer,
    guildId:   gId,
    attempts:  0,
    expiresAt: Date.now() + 5 * 60 * 1000, // 5 minute timeout
  });

  // Auto-kick if not verified in time
  setTimeout(async () => {
    const still = pendingVerify.get(member.id);
    if (still?.guildId === gId) {
      pendingVerify.delete(member.id);
      const m = member.guild.members.cache.get(member.id);
      if (m) await m.kick('⏰ Captcha timeout — did not verify in 5 minutes').catch(() => {});
    }
  }, 5 * 60 * 1000);

  // Build verify embed + buttons
  const embed = new EmbedBuilder()
    .setColor('#5865F2')
    .setTitle(`👋 Welcome to **${member.guild.name}**!`)
    .setDescription(
      `To gain access, solve this quick challenge:\n\n` +
      `## What is **${a} ${op} ${b}**?\n\n` +
      `You have **5 minutes**. Wrong answers will count against you.`
    )
    .setThumbnail(member.guild.iconURL())
    .setFooter({ text: 'Guardian Angel • Captcha Verification' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    shuffled.map(val =>
      new ButtonBuilder()
        .setCustomId(`captcha:${member.id}:${val}`)
        .setLabel(`${val}`)
        .setStyle(ButtonStyle.Secondary)
    )
  );

  // Find verify channel or DM the user
  const verifyCh = member.guild.channels.cache.find(c =>
    c.name === (gCfg.captcha?.verifyChannel || 'verify') ||
    c.name === 'verification' || c.name === 'welcome'
  );

  if (verifyCh) {
    await verifyCh.send({ content: `<@${member.id}>`, embeds: [embed], components: [row] }).catch(() => {});
  } else {
    await member.send({ embeds: [embed], components: [row] }).catch(() => {});
  }
}

/**
 * Handle captcha button click — call from interactionCreate
 */
async function handleCaptchaButton(interaction, client) {
  if (!interaction.customId.startsWith('captcha:')) return false;

  const [, targetId, value] = interaction.customId.split(':');

  // Only the target user can answer
  if (interaction.user.id !== targetId) {
    await interaction.reply({ content: '❌ This captcha is not for you!', flags: 64 });
    return true;
  }

  const pending = pendingVerify.get(targetId);
  if (!pending) {
    await interaction.reply({ content: '⏰ This captcha has expired. You\'ll be re-sent one if you rejoined.', flags: 64 });
    return true;
  }

  if (Date.now() > pending.expiresAt) {
    pendingVerify.delete(targetId);
    await interaction.reply({ content: '⏰ Captcha expired!', flags: 64 });
    return true;
  }

  const isCorrect = parseInt(value) === pending.answer;
  pending.attempts++;

  if (isCorrect) {
    pendingVerify.delete(targetId);
    const guild  = client.guilds.cache.get(pending.guildId);
    const member = guild?.members.cache.get(targetId);
    const gCfg   = await Guild.findOne({ guildId: pending.guildId }).catch(() => null);

    if (member) {
      // Remove Pending role + grant Member role
      const pendingRole = guild.roles.cache.find(r =>
        r.name === (gCfg?.captcha?.pendingRole || 'Unverified') ||
        r.id   === gCfg?.captcha?.pendingRoleId
      );
      const memberRole = guild.roles.cache.find(r =>
        r.name === (gCfg?.captcha?.memberRole || 'Member') ||
        r.id   === gCfg?.captcha?.memberRoleId
      );

      if (pendingRole) await member.roles.remove(pendingRole).catch(() => {});
      if (memberRole)  await member.roles.add(memberRole).catch(() => {});
    }

    await interaction.update({
      embeds: [new EmbedBuilder()
        .setColor('#57F287')
        .setTitle('✅ Verified! Welcome!')
        .setDescription(`You got it right! You now have access to **${guild?.name || 'the server'}**. Enjoy! 🎉`)
        .setTimestamp()
      ],
      components: [],
    });
    return true;
  }

  // Wrong answer
  if (pending.attempts >= 3) {
    pendingVerify.delete(targetId);
    const guild  = client.guilds.cache.get(pending.guildId);
    const member = guild?.members.cache.get(targetId);
    await member?.kick('❌ Failed captcha 3 times').catch(() => {});
    await interaction.update({
      embeds: [new EmbedBuilder()
        .setColor('#ED4245')
        .setTitle('❌ Too many wrong answers')
        .setDescription('You have been removed. You may rejoin and try again.')
        .setTimestamp()
      ],
      components: [],
    });
    return true;
  }

  await interaction.update({
    embeds: [new EmbedBuilder()
      .setColor('#ED4245')
      .setTitle('❌ Wrong answer! Try again.')
      .setDescription(`That's not right. You have **${3 - pending.attempts} attempt${3 - pending.attempts !== 1 ? 's' : ''}** left.\n\nThe question was still: **${interaction.message.embeds[0]?.description?.match(/\*\*(.+?)\*\*/)?.[1] || '?'}**`)
      .setTimestamp()
    ],
  });
  return true;
}

module.exports = { sendCaptcha, handleCaptchaButton };
