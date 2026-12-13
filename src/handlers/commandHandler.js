/**
 * Command loader + slash registration.
 * - Each command is validated on its own, so ONE broken command can no longer
 *   take down registration of every other command.
 * - Registration happens after login with a retry, and logs a clear summary.
 */
const { REST, Routes, Collection } = require('discord.js');
const fs   = require('fs');
const path = require('path');

function loadCommands(client) {
  const slashData = [];
  const seen = new Set();
  const base = path.join(__dirname, '..', 'commands');
  if (!client.prefixCommands) client.prefixCommands = new Collection();
  let failed = 0;

  const walk = (dir) => {
    for (const item of fs.readdirSync(dir)) {
      const full = path.join(dir, item);
      if (fs.statSync(full).isDirectory()) { walk(full); continue; }
      if (!item.endsWith('.js')) continue;

      let exported;
      try { exported = require(full); }
      catch (e) { failed++; console.error(`❌ [Commands] Failed to load ${path.relative(base, full)}:`, e.message); continue; }

      if (exported?.prefixCommands && typeof exported.prefixCommands === 'object') {
        for (const [pName, pCmd] of Object.entries(exported.prefixCommands)) client.prefixCommands.set(pName, pCmd);
      }

      const cmds = exported?.data ? [exported] : Object.values(exported || {}).filter(c => c?.data?.name);
      for (const cmd of cmds) {
        const name = cmd.data.name;
        try {
          if (typeof cmd.execute !== 'function') throw new Error('missing execute()');
          if (seen.has(name)) throw new Error('duplicate command name');
          const json = cmd.data.toJSON ? cmd.data.toJSON() : cmd.data;
          if (!json.description) throw new Error('missing description');
          seen.add(name);
          client.commands.set(name, cmd);
          slashData.push(json);
        } catch (e) {
          failed++;
          console.error(`❌ [Commands] Skipped /${name}: ${e.message}`);
        }
      }
    }
  };

  walk(base);
  console.log(`📦 [Commands] Loaded ${client.commands.size} slash commands${failed ? ` (${failed} skipped)` : ''}`);
  client.slashData = slashData;
  return slashData;
}

async function registerSlash(client, attempts = 3) {
  if (!process.env.CLIENT_ID || !process.env.TOKEN) {
    return console.warn('⚠️  [Commands] CLIENT_ID/TOKEN missing — slash commands not registered.');
  }
  const rest  = new REST({ version: '10' }).setToken(process.env.TOKEN);
  const scope = process.env.GUILD_ID ? 'guild' : 'global';
  const route = process.env.GUILD_ID
    ? Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID)
    : Routes.applicationCommands(process.env.CLIENT_ID);

  for (let i = 1; i <= attempts; i++) {
    try {
      await rest.put(route, { body: client.slashData || [] });
      console.log(`✅ [Commands] Registered ${client.slashData.length} ${scope} slash commands`);
      if (scope === 'guild') console.log('   ℹ️  GUILD_ID is set — commands appear instantly in that server only. Remove it for global use.');
      return true;
    } catch (e) {
      console.error(`❌ [Commands] Registration attempt ${i}/${attempts} failed: ${e.message}`);
      if (e.rawError?.errors) console.error('   ', JSON.stringify(e.rawError.errors).slice(0, 400));
      if (i < attempts) await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
  return false;
}

module.exports = (client) => loadCommands(client);
module.exports.loadCommands  = loadCommands;
module.exports.registerSlash = registerSlash;
