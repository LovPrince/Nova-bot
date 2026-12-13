/**
 * messageDelete — Handles ghost ping detection
 */
const { onMessageDelete } = require('../detection/ghostPing');

module.exports = {
  async execute(message, client) {
    if (!message.guild || message.author?.bot) return;
    await onMessageDelete(message, client).catch(() => {});
  },
};
