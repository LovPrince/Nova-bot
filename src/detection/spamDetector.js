/**
 * ╔══════════════════════════════════════════════════════════╗
 *  LAYER 2 — Spam Detector
 *  Detects: message flood, duplicate spam, mention spam,
 *           caps abuse, emoji flood, fast-paste walls
 * ╚══════════════════════════════════════════════════════════╝
 */

// ── Tunables ──────────────────────────────────────────────────
const MSG_LIMIT      = 6;    // messages
const MSG_WINDOW     = 5000; // ms  → 6 msgs in 5 s = spam
const DUPE_LIMIT     = 4;    // same content within window
const MENTION_LIMIT  = 5;    // @mentions in a single message
const CAPS_THRESHOLD = 0.75; // 75%+ caps in 10+ char msg
const EMOJI_LIMIT    = 10;   // emoji in a single message

/**
 * checkSpam(message, state, flags) → { detected: bool, reason: string }
 * state = client.state  (spamMap & channelMsgMap live there)
 * flags = { antiSpam, antiCaps, antiMention, antiLinks } from DB — each defaults to ON if undefined
 */
function checkSpam(message, state, flags = {}) {
  const { author, guild, content, mentions } = message;
  const key  = `${guild.id}:${author.id}`;
  const now  = Date.now();

  // Helper: treat undefined as true (on by default)
  const on = (val) => val !== false;

  // ── 1. Flood check (N msgs / window) ─────────────────────
  // Controlled by: antiSpam toggle
  const timestamps = (state.spamMap.get(key) || [])
    .filter(t => now - t < MSG_WINDOW);
  timestamps.push(now);
  state.spamMap.set(key, timestamps);

  if (on(flags.antiSpam) && timestamps.length >= MSG_LIMIT) {
    return { detected: true, reason: `Message flood (${timestamps.length} msgs / 5 s)` };
  }

  // ── 2. Duplicate spam ─────────────────────────────────────
  // Controlled by: antiSpam toggle
  if (on(flags.antiSpam) && content && content.length > 3) {
    const dupeKey  = `${key}:dupe`;
    const dupeList = (state.spamMap.get(dupeKey) || [])
      .filter(e => now - e.ts < MSG_WINDOW);
    dupeList.push({ ts: now, text: content });
    state.spamMap.set(dupeKey, dupeList);

    const dupes = dupeList.filter(e => e.text === content);
    if (dupes.length >= DUPE_LIMIT) {
      return { detected: true, reason: `Duplicate message spam (×${dupes.length})` };
    }
  }

  // ── 3. Mass mention ───────────────────────────────────────
  // Controlled by: antiMention toggle
  if (on(flags.antiMention)) {
    const mentionCount = mentions.users.size + mentions.roles.size
      + (mentions.everyone ? 1 : 0);
    if (mentionCount >= MENTION_LIMIT) {
      return { detected: true, reason: `Mass mention (${mentionCount} targets)` };
    }
  }

  // ── 4. Caps abuse ─────────────────────────────────────────
  // Controlled by: antiCaps toggle
  if (on(flags.antiCaps) && content && content.length >= 10) {
    const letters = content.replace(/[^a-zA-Z]/g, '');
    if (letters.length >= 6) {
      const upperPct = content.replace(/[^A-Z]/g, '').length / letters.length;
      if (upperPct >= CAPS_THRESHOLD) {
        return { detected: true, reason: `Excessive caps (${Math.round(upperPct * 100)}%)` };
      }
    }
  }

  // ── 5. Emoji flood ────────────────────────────────────────
  // Controlled by: antiSpam toggle (emoji flood = spam category)
  if (on(flags.antiSpam)) {
    const emojiMatches = (content || '').match(
      /(\p{Emoji_Presentation}|\p{Extended_Pictographic}|<a?:[^:]+:\d+>)/gu
    ) || [];
    if (emojiMatches.length >= EMOJI_LIMIT) {
      return { detected: true, reason: `Emoji flood (${emojiMatches.length} emojis)` };
    }
  }

  return { detected: false };
}

/**
 * escalateSpam — called externally when spam is confirmed
 * (actual timeout/kick/ban handled by SecurityDecisionEngine.escalate)
 */
async function escalateSpam(member, guild, reason, offences, client) {
  return client.security.escalate(member, guild, reason, offences);
}

module.exports = { checkSpam, escalateSpam };