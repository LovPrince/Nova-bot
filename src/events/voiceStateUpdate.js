// ── voiceStateUpdate.js ──────────────────────────────────────
const { handleVCState }                = require('../protection/activityTimeout');
const { onVCJoin }                     = require('../detection/predictiveRaid');
const { grantVCXP }                    = require('../commands/community/community');
const { handleMusicVoiceState }        = require('../systems/voiceManager');
const { enforceStickyMuteOnVoiceState }= require('../systems/vcModManager');

module.exports = {
  async execute(oldState, newState, client) {
    // Handle music bot disconnect / move / empty VC auto-leave
    handleMusicVoiceState(oldState, newState, client);

    const member = newState.member || oldState.member;
    if (!member || member.user.bot) return;

    const guildId = (newState.guild || oldState.guild)?.id;
    const spyKey  = `${guildId}:${member.id}`;

    // Re-apply sticky VC server mute if active
    await enforceStickyMuteOnVoiceState(oldState, newState, client).catch(() => {});

    // Track VC join for raid prediction
    if (newState.channelId && newState.channelId !== oldState.channelId) {
      onVCJoin(newState.guild.id, client);
    }

    // Track VC minute duration before handleVCState cleans up vcSpy
    let mins = 0;
    if (!newState.channelId && oldState.channelId) {
      const joinTime = client.state.vcSpy?.get(spyKey)?.joinTime;
      if (joinTime) {
        mins = Math.floor((Date.now() - joinTime) / 60000);
      }
    }

    // VC spy + hop protection
    await handleVCState(oldState, newState, client).catch(() => {});

    // Voice minute tracking + VC XP
    if (mins > 0 && oldState.guild) {
      const { Member } = require('../storage/schemas');
      await Member.findOneAndUpdate(
        { userId: member.id, guildId: oldState.guild.id },
        { $inc: { voiceMinutes: mins } },
        { upsert: true }
      ).catch(() => {});
      grantVCXP(member.id, oldState.guild.id, mins).catch(() => {});
    }
  },
};
