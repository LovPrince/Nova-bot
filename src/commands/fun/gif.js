/**
 * /gif + OwO-Style Reaction System
 * Zero-key primary: nekos.best (free anime GIFs + anime title)
 * Fallbacks:        waifu.pics (free SFW) -> waifu.it (if WAIFU_TOKEN is set)
 *
 * Triggers in chat:
 *   owo hug @user   |  uwu pat (reply to someone)  |  !hug @user  |  @Bot kiss @user  |  /gif
 */
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const mongoose = require('mongoose');
const theme = require('../../ui/theme');

const NEKOS_BASE = 'https://nekos.best/api/v2';
const WAIFU_PICS_BASE = 'https://api.waifu.pics/sfw';
const WAIFU_IT_BASE = 'https://waifu.it/api/v4';

// Validated nekos.best + waifu.pics endpoints per reaction
// [nekosEndpoint, waifuPicsEndpoint, color, emoji, solo, verb, templates]
const R = (nekos, wp, color, emoji, solo, verb, lines) => ({
  nekos, wp, color, emoji, solo, verb, lines,
});

const C = theme.COLORS;

const REACTIONS = {
  // ── Affection (targeted) ──────────────────────────────────────
  hug:         R('hug',      'hug',      C.pookie,  '🫂',  false, 'hugs',             ['**{s}** wraps **{t}** in the coziest hug! (つ≧▽≦)つ', '**{s}** gives **{t}** a big warm squishy hug! 💜', '**{s}** sneaks up and hugs **{t}** tightly! 🫂']),
  kiss:        R('kiss',     'kiss',     C.danger,  '💋',  false, 'kisses',           ['**{s}** plants a sweet kiss on **{t}**! (˘³˘)♥', '**{s}** gives **{t}** a soft little kiss~ 💋', 'Mwah! **{s}** kisses **{t}**! 💜']),
  pat:         R('pat',      'pat',      C.brand,   '🫶',  false, 'pats',             ['**{s}** gently headpats **{t}**! *pat pat* (｡•́‿•̀｡)', '**{s}** gives **{t}** comfy royal headpats~ 🫶', 'There there~ **{s}** pats **{t}** softly! 💜']),
  cuddle:      R('cuddle',   'cuddle',   C.pookie,  '🤗',  false, 'cuddles',          ['**{s}** snuggles up and cuddles **{t}**! ૮ ˶ᵔ ᵕ ᵔ˶ ა', '**{s}** cuddles **{t}** under a warm blanket~ 🤗']),
  snuggle:     R('cuddle',   'cuddle',   C.pookie,  '🥰',  false, 'snuggles',         ['**{s}** snuggles close to **{t}**! 🥰', '**{s}** curls up and snuggles **{t}**~ 💜']),
  nuzzle:      R('cuddle',   'cuddle',   C.pookie,  '🥰',  false, 'nuzzles',          ['**{s}** affectionately nuzzles **{t}**! (˶˃ ᵕ ˂˶)']),
  handhold:    R('handhold', 'handhold', C.brand,   '🤝',  false, 'holds hands with', ['**{s}** shyly holds hands with **{t}**~ 🤝💜', '**{s}** interlocks fingers with **{t}**! (〃▽〃)']),
  handholding: R('handhold', 'handhold', C.brand,   '🤝',  false, 'holds hands with', ['**{s}** holds **{t}**\'s hand gently~ 🤝']),
  lick:        R('poke',     'lick',     C.purple,  '😛',  false, 'licks',            ['**{s}** randomly licks **{t}**! *mlem* 😛']),
  boop:        R('poke',     'poke',     C.pookie,  '👆',  false, 'boops',            ['*boop!* **{s}** boops **{t}** right on the nose! 👆💜']),
  poke:        R('poke',     'poke',     C.info,    '👉',  false, 'pokes',            ['**{s}** pokes **{t}**! *poke poke* 👉', 'Hey! **{s}** pokes **{t}** for attention~']),
  tickle:      R('tickle',   'poke',     C.warning, '🤣',  false, 'tickles',          ['**{s}** mercilessly tickles **{t}**! 🤣', 'Tickle attack!! **{s}** gets **{t}**!']),
  highfive:    R('highfive', 'highfive', C.success, '🙌',  false, 'highfives',        ['*SLAP!* Crisp highfive between **{s}** and **{t}**! 🙌']),
  feed:        R('feed',     'nom',      C.brand,   '🍱',  false, 'feeds',            ['**{s}** feeds **{t}** something yummy! *say ahh~* 🍱']),
  nom:         R('nom',      'nom',      C.pookie,  '😋',  false, 'noms',             ['**{s}** playfully noms on **{t}**! *nom nom* 😋']),
  peck:        R('peck',     'kiss',     C.pookie,  '😘',  false, 'pecks',            ['**{s}** gives **{t}** a quick little peck! 😘']),
  love:        R('hug',      'hug',      C.pookie,  '💖',  false, 'loves',            ['**{s}** sends all their love to **{t}**! 💖✨']),
  hold:        R('hug',      'hug',      C.primary, '🫂',  false, 'holds',            ['**{s}** holds **{t}** close and safe~ 🫂💜']),
  protect:     R('hug',      'hug',      C.primary, '🛡️',  false, 'protects',         ['**{s}** steps up to protect **{t}**! 🛡️💜']),
  admire:      R('smile',    'smile',    C.brand,   '✨',  false, 'admires',          ['**{s}** gazes admiringly at **{t}**~ ✨']),
  glomp:       R('hug',      'glomp',    C.pookie,  '💨',  false, 'glomps',           ['*INCOMING!* **{s}** flying-tackles **{t}** in a glomp! 💨🫂']),
  wave:        R('wave',     'wave',     C.info,    '👋',  false, 'waves at',         ['**{s}** waves happily at **{t}**! 👋✨']),
  hi:          R('wave',     'wave',     C.info,    '👋',  false, 'says hi to',       ['Hiii! **{s}** greets **{t}**! 👋💜']),
  greet:       R('wave',     'wave',     C.info,    '👋',  false, 'greets',           ['**{s}** warmly greets **{t}**! 👋']),
  bye:         R('wave',     'wave',     C.info,    '👋',  false, 'says bye to',      ['**{s}** waves goodbye to **{t}**~ 👋']),

  // ── Combat / Playful chaos (targeted) ─────────────────────────
  slap:        R('slap',     'slap',     C.danger,  '👋',  false, 'slaps',            ['**{s}** slaps **{t}** across the room! 👋💥', '*SMACK!* **{s}** didn\'t hold back on **{t}**!']),
  smack:       R('slap',     'slap',     C.danger,  '🤚',  false, 'smacks',           ['**{s}** smacks **{t}**! 🤚💥']),
  punch:       R('punch',    'slap',     C.danger,  '👊',  false, 'punches',          ['*POW!* **{s}** delivers a punch to **{t}**! 👊']),
  attack:      R('punch',    'kick',     C.danger,  '⚔️',  false, 'attacks',          ['**{s}** launches an attack on **{t}**! ⚔️']),
  kick:        R('kick',     'kick',     C.danger,  '🦵',  false, 'kicks',            ['**{s}** kicks **{t}** into orbit! 🦵💨']),
  bite:        R('bite',     'bite',     C.danger,  '😬',  false, 'bites',            ['*CHOMP!* **{s}** bites **{t}**! 😬']),
  bonk:        R('punch',    'bonk',     C.warning, '🔨',  false, 'bonks',            ['*BONK!* **{s}** sends **{t}** to bonk jail! 🔨']),
  bully:       R('punch',    'bully',    C.danger,  '😈',  false, 'bullies',          ['**{s}** is teasing and bullying **{t}**! 😈']),
  kill:        R('shoot',    'kill',     C.dark,    '💀',  false, 'terminates',       ['**{s}** dramatically eliminates **{t}**! 💀']),
  stab:        R('punch',    'kill',     C.danger,  '🗡️',  false, 'stabs',            ['**{s}** stabs **{t}**! 🗡️']),
  shoot:       R('shoot',    'slap',     C.danger,  '🔫',  false, 'shoots',           ['*BANG!* **{s}** shoots **{t}**! 🔫']),
  yeet:        R('yeet',     'yeet',     C.purple,  '🚀',  false, 'yeets',            ['*YEET!* **{s}** launches **{t}** into outer space! 🚀']),
  throw:       R('yeet',     'yeet',     C.purple,  '🚀',  false, 'throws',           ['**{s}** throws **{t}** across the server! 🚀']),
  baka:        R('baka',     'baka',     C.danger,  '💢',  false, 'calls baka!',      ['**{s}** yells "BAKA!" at **{t}**! 💢']),
  tease:       R('smug',     'smug',     C.warning, '😜',  false, 'teases',           ['**{s}** smugly teases **{t}**~ 😜']),
  chase:       R('run',      'kick',     C.warning, '🏃',  false, 'chases',           ['**{s}** is chasing **{t}** down the hall! 🏃💨']),
  dodge:       R('run',      'wave',     C.info,    '💨',  false, 'dodges',           ['*SWOOSH!* **{s}** smoothly dodges **{t}**! 💨']),
  pats:        R('pat',      'pat',      C.brand,   '🫶',  false, 'pats',             ['**{s}** gives **{t}** comfy headpats! 🫶']),

  // ── Look / Spy (targeted) ─────────────────────────────────────
  stare:       R('stare',    'wink',     C.plum,    '👀',  false, 'stares at',        ['**{s}** stares intensely at **{t}**… 👀', '*jiiii~* **{s}** won\'t stop staring at **{t}**!']),
  glare:       R('stare',    'angry',    C.danger,  '😠',  false, 'glares at',        ['**{s}** sends a sharp glare at **{t}**! 😠']),
  lurk:        R('lurk',     'wink',     C.dark,    '🕵️',  false, 'lurks on',         ['**{s}** silently lurks near **{t}**… 🕵️']),
  spy:         R('lurk',     'wink',     C.dark,    '🕵️',  false, 'spies on',         ['**{s}** is spying on **{t}** from the shadows… 🕵️']),
  watch:       R('stare',    'wink',     C.plum,    '👁️',  false, 'watches',          ['**{s}** is watching **{t}** closely… 👁️']),

  // ── Solo Emotions ─────────────────────────────────────────────
  cry:         R('cry',      'cry',      C.info,    '😢',  true,  'is crying',        ['**{s}** bursts into tears… someone hug them! 😢']),
  sobbing:     R('cry',      'cry',      C.info,    '😭',  true,  'is sobbing',       ['**{s}** is ugly-crying right now 😭']),
  laugh:       R('laugh',    'happy',    C.warning, '😂',  true,  'is laughing',      ['**{s}** can\'t stop laughing! 😂']),
  laughhard:   R('laugh',    'happy',    C.warning, '🤣',  true,  'is dying laughing',['**{s}** is literally on the floor laughing! 🤣']),
  giggle:      R('smile',    'happy',    C.pookie,  '🤭',  true,  'giggles',          ['**{s}** lets out a cute giggle~ 🤭💜']),
  cackle:      R('laugh',    'smug',     C.plum,    '😈',  true,  'cackles',          ['**{s}** cackles villainously! Mwahahaha~ 😈']),
  smile:       R('smile',    'smile',    C.brand,   '😊',  true,  'smiles',           ['**{s}** smiles brightly! 😊💜']),
  grin:        R('smile',    'smile',    C.brand,   '😁',  true,  'grins',            ['**{s}** flashes a big grin! 😁']),
  happy:       R('happy',    'happy',    C.success, '😄',  true,  'is happy',         ['**{s}** is radiating pure happy vibes! 😄✨']),
  blush:       R('blush',    'blush',    C.pookie,  '😳',  true,  'is blushing',      ['**{s}** turns totally red blushing! (⁄ ⁄•⁄ω⁄•⁄ ⁄)']),
  shy:         R('blush',    'blush',    C.pookie,  '🥺',  true,  'is shy',           ['**{s}** gets all shy and fidgety~ 🥺👉👈']),
  pout:        R('pout',     'pout',     C.pookie,  '😤',  true,  'pouts',            ['**{s}** pouts adorably! *hmph!* 😤💜']),
  sad:         R('cry',      'cry',      C.info,    '😔',  true,  'is sad',           ['**{s}** is feeling down… send comfort! 😔']),
  angry:       R('baka',     'angry',    C.danger,  '😡',  true,  'is angry',         ['**{s}** is fuming with anger! 😡💢']),
  rage:        R('baka',     'angry',    C.danger,  '🤬',  true,  'is raging',        ['**{s}** enters full rage mode!! 🤬']),
  triggered:   R('baka',     'angry',    C.danger,  '💢',  true,  'is triggered',     ['**{s}** has been triggered! 💢']),
  smug:        R('smug',     'smug',     C.primary, '😏',  true,  'is smug',          ['**{s}** looks way too smug right now~ 😏']),
  wink:        R('wink',     'wink',     C.pookie,  '😉',  true,  'winks',            ['**{s}** gives a cheeky wink! 😉✨']),
  think:       R('think',    'wink',     C.brand,   '🤔',  true,  'is thinking',      ['**{s}** is deep in thought… 🤔']),
  thinking:    R('think',    'wink',     C.brand,   '🤔',  true,  'is thinking',      ['**{s}** puts on their thinking cap… 🤔']),
  confused:    R('think',    'wink',     C.brand,   '😕',  true,  'is confused',      ['**{s}** has question marks floating over their head… 😕']),
  bored:       R('bored',    'bored',    C.info,    '😑',  true,  'is bored',         ['**{s}** is bored out of their mind… 😑']),
  nervous:     R('blush',    'cringe',   C.warning, '😰',  true,  'is nervous',       ['**{s}** is sweating nervously… 😰']),
  panic:       R('run',      'cringe',   C.danger,  '😱',  true,  'is panicking',     ['**{s}** is panicking!! 😱']),
  scream:      R('run',      'cringe',   C.danger,  '🗣️',  true,  'screams',          ['AAAAAHH! **{s}** is screaming! 😱']),
  cringe:      R('facepalm', 'cringe',   C.info,    '😬',  true,  'cringes',          ['**{s}** cringes so hard… 😬']),
  shocked:     R('stare',    'cringe',   C.warning, '😲',  true,  'is shocked',       ['**{s}** is completely shook! 😲']),
  mindblown:   R('stare',    'happy',    C.purple,  '🤯',  true,  'mind blown',       ['*BOOM!* **{s}**\'s mind just exploded! 🤯']),
  faint:       R('sleep',    'cry',      C.pookie,  '😵',  true,  'faints',           ['**{s}** dramatically faints! 😵']),
  dead:        R('sleep',    'kill',     C.dark,    '💀',  true,  'died',             ['RIP **{s}**, gone too soon 💀']),
  die:         R('sleep',    'kill',     C.dark,    '💀',  true,  'dramatically dies',['**{s}** dramatically collapses! 💀']),
  nope:        R('nope',     'nope',     C.danger,  '🙅',  true,  'says nope',        ['**{s}** says NOPE! 🙅']),
  yes:         R('nod',      'happy',    C.success, '✅',  true,  'says yes!',        ['**{s}** enthusiastically says YES! ✅']),
  eyeroll:     R('bored',    'cringe',   C.info,    '🙄',  true,  'rolls eyes',       ['**{s}** rolls their eyes so far back… 🙄']),
  sideeye:     R('stare',    'smug',     C.plum,    '😒',  true,  'side-eyes',        ['**{s}** throws a major side-eye… 😒']),
  awkward:     R('blush',    'cringe',   C.pookie,  '😅',  true,  'is awkward',       ['Well this is awkward… **{s}** 😅']),
  deredere:    R('happy',    'blush',    C.pookie,  '💖',  true,  'is deredere',      ['**{s}** is overflowing with sweet deredere energy! 💖']),
  lewd:        R('blush',    'blush',    C.pookie,  '😳',  true,  'is being lewd',    ['Oh my! **{s}** 😳']),
  teehee:      R('wink',     'smile',    C.pookie,  '😜',  true,  'goes teehee',      ['*Teehee~* **{s}** 😜💜']),
  sleep:       R('sleep',    'sleep',    C.brand,   '😴',  true,  'falls asleep',     ['**{s}** drifts off to sleep… zzz 😴']),
  sleepy:      R('sleep',    'sleep',    C.brand,   '🥱',  true,  'is sleepy',        ['**{s}** can barely keep their eyes open… 🥱']),
  tired:       R('yawn',     'sleep',    C.brand,   '😫',  true,  'is tired',         ['**{s}** is totally exhausted… 😫']),
  yawn:        R('yawn',     'sleep',    C.brand,   '🥱',  true,  'yawns',            ['*yaaawn~* **{s}** needs a nap 🥱']),
  lazy:        R('bored',    'sleep',    C.brand,   '🛋️',  true,  'is lazy',          ['**{s}** refuses to move today… 🛋️']),
  disgust:     R('facepalm', 'cringe',   C.info,    '🤢',  true,  'is disgusted',     ['**{s}** looks utterly disgusted… 🤢']),

  // ── Solo Actions ──────────────────────────────────────────────
  dance:       R('dance',    'dance',    C.primary, '💃',  true,  'dances',           ['**{s}** hits the dance floor! 💃✨', 'Look at **{s}** grooving~ 🕺💜']),
  spin:        R('dance',    'dance',    C.pookie,  '🌀',  true,  'spins',            ['**{s}** spins round and round! 🌀']),
  run:         R('run',      'run',      C.success, '🏃',  true,  'runs',             ['Gotta go fast! **{s}** sprints away! 🏃💨']),
  jump:        R('happy',    'happy',    C.success, '🦘',  true,  'jumps',            ['*boing!* **{s}** jumps with joy! ✨']),
  flip:        R('dance',    'dance',    C.purple,  '🤸',  true,  'does a flip',      ['**{s}** pulls off a clean backflip! 🤸']),
  roll:        R('sleep',    'dance',    C.brand,   '🌀',  true,  'rolls',            ['**{s}** rolls around on the floor~ 🌀']),
  fall:        R('facepalm', 'cringe',   C.warning, '💥',  true,  'falls over',       ['*THUD!* **{s}** tripped and fell over! 💥']),
  facepalm:    R('facepalm', 'facepalm', C.info,    '🤦',  true,  'facepalms',        ['**{s}** slowly facepalms… 🤦']),
  tableflip:   R('baka',     'angry',    C.danger,  '┻━┻', true,  'flips the table',  ['(╯°□°)╯︵ ┻━┻ **{s}** flips the table!']),
  deskflip:    R('baka',     'angry',    C.danger,  '┻━┻', true,  'flips the desk',   ['(╯°□°)╯︵ ┻━┻ **{s}** yeets their desk!']),
  shrug:       R('shrug',    'shrug',    C.brand,   '🤷',  true,  'shrugs',           ['¯\\_(ツ)_/¯ **{s}** shrugs it off']),
  meh:         R('bored',    'shrug',    C.info,    '😑',  true,  'goes meh',         ['**{s}** is thoroughly unimpressed… meh 😑']),
  nod:         R('nod',      'nod',      C.success, '🙂',  true,  'nods',             ['**{s}** nods in agreement! 🙂']),
  clap:        R('thumbsup', 'happy',    C.success, '👏',  true,  'claps',            ['*clap clap clap!* **{s}** applauds! 👏']),
  cheer:       R('happy',    'happy',    C.warning, '🎉',  true,  'cheers',           ['**{s}** cheers loudly! 🎉✨']),
  celebrate:   R('happy',    'happy',    C.pookie,  '🥳',  true,  'celebrates',       ['Party time! **{s}** celebrates! 🥳💜']),
  hype:        R('dance',    'happy',    C.primary, '🔥',  true,  'is hyped',         ['**{s}** is SO HYPED right now! 🔥']),
  victory:     R('thumbsup', 'happy',    C.warning, '🏆',  true,  'strikes a victory pose', ['Victory!! **{s}** claims the crown! 🏆♛']),
  thumbsup:    R('thumbsup', 'thumbsup', C.success, '👍',  true,  'gives a thumbs up', ['**{s}** gives a big thumbs up! 👍']),
  dab:         R('thumbsup', 'dance',    C.purple,  '😎',  true,  'dabs',             ['**{s}** hits a classic dab! 😎']),
  wag:         R('happy',    'happy',    C.pookie,  '🐾',  true,  'wags',             ['**{s}** wags happily! 🐾💜']),
  peek:        R('lurk',     'wink',     C.pookie,  '👀',  true,  'peeks',            ['**{s}** peeks around the corner~ 👀']),
  hide:        R('lurk',     'blush',    C.brand,   '🫣',  true,  'hides',            ['**{s}** hides away! 🫣']),
  sneak:       R('lurk',     'run',      C.plum,    '🥷',  true,  'sneaks',           ['*tiptoe tiptoe…* **{s}** sneaks by! 🥷']),
  escape:      R('run',      'run',      C.info,    '💨',  true,  'escapes',          ['**{s}** makes a tactical escape! 💨']),
  stretch:     R('yawn',     'happy',    C.brand,   '🙆',  true,  'stretches',        ['**{s}** has a big comfy stretch~ 🙆']),
  crawl:       R('sleep',    'cringe',   C.info,    '🐛',  true,  'crawls',           ['**{s}** crawls across the floor… 🐛']),
  slide:       R('dance',    'happy',    C.brand,   '😎',  true,  'slides in',        ['**{s}** slides in smoothly! 😎✨']),
  eat:         R('nom',      'nom',      C.pookie,  '🍽️',  true,  'eats',             ['*munch munch~* **{s}** enjoys a snack! 🍽️']),
  drink:       R('sip',      'sip',      C.info,    '🧋',  true,  'drinks',           ['**{s}** sips a refreshing drink~ 🧋']),
  sip:         R('sip',      'sip',      C.pookie,  '☕',  true,  'sips tea',         ['*sips tea calmly…* **{s}** ☕💜']),
  chomp:       R('bite',     'nom',      C.pookie,  '😋',  true,  'chomps',           ['*CHOMP!* **{s}** takes a huge bite! 😋']),
  salute:      R('nod',      'thumbsup', C.primary, '🫡',  true,  'salutes',          ['**{s}** gives a crisp royal salute! 🫡♛']),
  bow:         R('nod',      'happy',    C.brand,   '🙇',  true,  'bows',             ['**{s}** bows gracefully~ 🙇💜']),
  pray:        R('nod',      'happy',    C.brand,   '🙏',  true,  'prays',            ['**{s}** sends up a little prayer… 🙏✨']),
  praise:      R('thumbsup', 'happy',    C.warning, '🙌',  true,  'praises',          ['All hail! **{s}** praises the moment! 🙌']),
};

// ── Persistent Pair Action Counters (MongoDB + RAM fallback) ─
let GifStatModel = null;
function getStatModel() {
  if (GifStatModel) return GifStatModel;
  const { Schema, models, model } = mongoose;
  const schema = new Schema({
    guildId:  { type: String, required: true },
    senderId: { type: String, required: true },
    targetId: { type: String, required: true },
    action:   { type: String, required: true },
    count:    { type: Number, default: 0 },
  });
  schema.index({ guildId: 1, senderId: 1, targetId: 1, action: 1 }, { unique: true });
  GifStatModel = models.GifStat || model('GifStat', schema);
  return GifStatModel;
}
const memStats = new Map();

async function bumpActionCount(guildId, senderId, targetId, action) {
  const key = `${guildId}:${senderId}:${targetId}:${action}`;
  const next = (memStats.get(key) || 0) + 1;
  memStats.set(key, next);
  if (mongoose.connection.readyState === 1) {
    try {
      const doc = await getStatModel().findOneAndUpdate(
        { guildId, senderId, targetId, action },
        { $inc: { count: 1 } },
        { upsert: true, new: true }
      ).lean();
      return doc?.count || next;
    } catch {}
  }
  return next;
}

// ── Fetch GIF: nekos.best (zero-key) -> waifu.pics -> waifu.it ─
async function fetchGif(cfg) {
  // 1. Primary: nekos.best (free, no key needed)
  if (cfg.nekos) {
    try {
      const res = await fetch(`${NEKOS_BASE}/${cfg.nekos}`, { signal: AbortSignal.timeout(4500) });
      if (res.ok) {
        const data = await res.json();
        const hit = data?.results?.[0];
        if (hit?.url) return { url: hit.url, anime: hit.anime_name || null, source: 'nekos.best' };
      }
    } catch {}
  }

  // 2. Fallback: waifu.pics (free, no key needed)
  if (cfg.wp) {
    try {
      const res = await fetch(`${WAIFU_PICS_BASE}/${cfg.wp}`, { signal: AbortSignal.timeout(4500) });
      if (res.ok) {
        const data = await res.json();
        if (data?.url) return { url: data.url, anime: null, source: 'waifu.pics' };
      }
    } catch {}
  }

  // 3. Optional fallback: waifu.it (if WAIFU_TOKEN is set)
  if (process.env.WAIFU_TOKEN && cfg.nekos) {
    try {
      const res = await fetch(`${WAIFU_IT_BASE}/${cfg.nekos}`, {
        headers: { Authorization: process.env.WAIFU_TOKEN },
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.url) return { url: data.url, anime: null, source: 'waifu.it' };
      }
    } catch {}
  }

  return null;
}

function pickLine(cfg, senderName, targetUser, senderId, clientId) {
  if (cfg.solo) {
    const tpl = cfg.lines[Math.floor(Math.random() * cfg.lines.length)];
    return tpl.replace(/\{s\}/g, senderName);
  }
  if (targetUser.id === senderId) {
    return `**${senderName}** ${cfg.verb} themselves… ${cfg.emoji}`;
  }
  if (targetUser.id === clientId || targetUser.bot) {
    return `**${senderName}** ${cfg.verb} me! ${cfg.emoji} *aww, thankies~* 💜`;
  }
  const tpl = cfg.lines[Math.floor(Math.random() * cfg.lines.length)];
  return tpl.replace(/\{s\}/g, senderName).replace(/\{t\}/g, targetUser.displayName || targetUser.username);
}

/** Shared builder for slash, OwO/prefix/reply triggers, and Action-Back buttons. */
async function buildReactionPayload({ sub, sender, target, guildId, client }) {
  const cfg = REACTIONS[sub];
  if (!cfg) return null;

  const [gif, count] = await Promise.all([
    fetchGif(cfg),
    !cfg.solo && target && target.id !== sender.id
      ? bumpActionCount(guildId || 'global', sender.id, target.id, sub)
      : Promise.resolve(null),
  ]);

  const senderName = sender.displayName || sender.username;
  const description = pickLine(cfg, senderName, target, sender.id, client?.user?.id);

  const embed = new EmbedBuilder()
    .setColor(cfg.color || theme.COLORS.primary)
    .setDescription(description)
    .setFooter({
      text: [
        count ? `${senderName} → ${target.username}: ${count}x` : `Requested by ${sender.username}`,
        gif?.anime ? `🌸 ${gif.anime}` : null,
      ].filter(Boolean).join(' • '),
      iconURL: sender.displayAvatarURL?.(),
    });

  if (gif?.url) embed.setImage(gif.url);

  const components = [];
  if (!cfg.solo && target && !target.bot && target.id !== sender.id) {
    const labelVerb = sub.charAt(0).toUpperCase() + sub.slice(1);
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`gif:back:${sub}:${sender.id}:${target.id}`)
          .setLabel(`${labelVerb} back!`)
          .setEmoji(cfg.emoji)
          .setStyle(ButtonStyle.Primary)
      )
    );
  }

  return { embeds: [embed], components };
}

/** Button handler for "Action back!" buttons (customId: gif:back:<sub_action>:<origSenderId>:<origTargetId>). */
async function handleGifButton(interaction, client) {
  const [, kind, sub, origSenderId, origTargetId] = interaction.customId.split(':');
  if (kind !== 'back' || !REACTIONS[sub]) return;

  if (interaction.user.id !== origTargetId) {
    return interaction.reply({
      content: `🎀 Only <@${origTargetId}> can click **${sub} back** on this one!`,
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }

  await interaction.deferReply();
  // Disable button on original message so it's a single clean return-action
  await interaction.message.edit({ components: [] }).catch(() => {});

  const origSender = await client.users.fetch(origSenderId).catch(() => null);
  if (!origSender) return interaction.editReply('💔 Could not find that user anymore.');

  const payload = await buildReactionPayload({
    sub,
    sender: interaction.user,
    target: origSender,
    guildId: interaction.guildId,
    client,
  });
  return interaction.editReply(payload);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gif')
    .setDescription('🎀 Send an OwO-style anime reaction GIF')
    .addStringOption(o => o
      .setName('reaction')
      .setDescription('Type a reaction — autocomplete shows all options')
      .setRequired(true)
      .setAutocomplete(true)
    )
    .addUserOption(o => o
      .setName('user')
      .setDescription('Target user (needed for hug, pat, slap, etc.)')
      .setRequired(false)
    ),

  REACTIONS,
  fetchGif,
  buildReactionPayload,
  handleGifButton,

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const choices = Object.keys(REACTIONS)
      .filter(k => k.startsWith(focused) || k.includes(focused))
      .slice(0, 25)
      .map(k => ({ name: `${REACTIONS[k].emoji} ${k}`, value: k }));
    await interaction.respond(choices);
  },

  async execute(interaction, client) {
    await interaction.deferReply();

    const rawSub = interaction.options.getString('reaction');
    if (!rawSub) {
      return interaction.editReply('🎀 Please pick a reaction! Example: `/gif reaction:hug @user`');
    }
    const sub    = rawSub.toLowerCase();
    const cfg    = REACTIONS[sub];
    const target = interaction.options.getUser('user');

    if (!cfg) {
      const suggestions = Object.keys(REACTIONS).filter(k => k.includes(sub)).slice(0, 5).join(', ');
      return interaction.editReply(
        `💔 Unknown reaction \`${sub}\`.` +
        (suggestions ? ` Did you mean: **${suggestions}**?` : ' Use autocomplete to see all reactions.')
      );
    }

    if (!cfg.solo && !target) {
      return interaction.editReply(`🎀 \`/gif ${sub}\` needs a @user! Example: \`/gif ${sub} @someone\``);
    }

    const payload = await buildReactionPayload({
      sub,
      sender: interaction.user,
      target,
      guildId: interaction.guildId,
      client,
    });
    return interaction.editReply(payload);
  },
};
