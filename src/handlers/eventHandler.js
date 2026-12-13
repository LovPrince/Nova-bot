const fs   = require('fs');
const path = require('path');

module.exports = (client) => {
  const evtDir = path.join(__dirname, '..', 'events');
  let count = 0;
  for (const file of fs.readdirSync(evtDir).filter(f => f.endsWith('.js'))) {
    const name = file.replace('.js', '');
    let event;
    try { event = require(path.join(evtDir, file)); }
    catch (e) { console.error(`❌ [Events] Failed to load ${file}:`, e.message); continue; }
    if (typeof event.execute !== 'function') continue;

    // Errors in one event can never crash the process or block other handlers.
    const fn = async (...args) => {
      try { await event.execute(...args, client); }
      catch (e) { console.error(`❌ [Event:${name}]`, e); }
    };
    event.once ? client.once(name, fn) : client.on(name, fn);
    count++;
  }
  console.log(`📡 [Events] Registered ${count} event handlers`);

  // Nova automations (greeters, keyword rules, schedules) attach their own listeners here.
  try { require('../systems/automations').init(client); }
  catch (e) { console.error('❌ [Automations] failed to start:', e.message); }

  // Personal assistant (persistent reminders, Auto-AFK, long-term memory)
  try { require('../systems/ownerAssistant').init(client); }
  catch (e) { console.error('❌ [OwnerAssistant] failed to start:', e.message); }
};
