// Turns on Telegram alerts. Make a bot with @BotFather first, then run from the auspex folder:
//   node scripts/set-telegram.mjs
// It asks for the bot token (typing stays hidden), checks it with Telegram, stores it with a fresh webhook secret as
// Worker secrets, and points the bot at /v1/telegram. The token is never printed or written to disk.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const SITE = 'https://auspexagent.com';

function ask(q) {
  return new Promise((done) => {
    process.stdout.write(q);
    const { stdin } = process;
    if (!stdin.isTTY) { console.error('\nRun this in a terminal.'); process.exit(1); }
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let s = '';
    stdin.on('data', function on(part) {
      for (const c of part) {
        if (c === '\u0003') { stdin.setRawMode(false); process.exit(1); }
        if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); console.log(); done(s.trim()); return; }
        if (c === '\u007f') s = s.slice(0, -1); else s += c;
      }
    });
  });
}

const token = await ask('Bot token from @BotFather (hidden): ');
if (!/^\d+:[\w-]{30,}$/.test(token)) { console.error('That is not a bot token. Nothing was changed.'); process.exit(1); }
const api = async (method, body) => {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = await r.json();
  if (!j.ok) { console.error(`Telegram refused ${method}: ${j.description}`); process.exit(1); }
  return j.result;
};
const me = await api('getMe');
const hook = randomBytes(32).toString('hex');
const put = (name, value) => {
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', name], { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) { console.error(`Storing ${name} failed. Run the script again.`); process.exit(1); }
};
put('TG_HOOK_SECRET', hook);
put('TG_BOT', me.username);
put('TG_TOKEN', token);
await api('setWebhook', { url: `${SITE}/v1/telegram`, secret_token: hook, allowed_updates: ['message', 'my_chat_member'], drop_pending_updates: true });
await api('setMyCommands', { commands: [{ command: 'stop', description: 'End alerts in this chat' }] });
console.log(`Telegram alerts are on with @${me.username}. Link a chat at ${SITE}/account#alerts`);
