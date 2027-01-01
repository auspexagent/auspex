// DeepSeek agent on the Auspex MCP server. No dependencies, Node 20 or newer.
//
//   QUOTUM_API_KEY=... node agent.mjs                 checks NVDA, CASHCAT and DKNG
//   QUOTUM_API_KEY=... node agent.mjs AAPL TSLA       checks the tickers you name
//
// The model is DeepSeek V4.1 Flash on quotum's OpenAI-compatible API. It gets the read-only tools of the
// Auspex MCP server as functions, asks for several of them in one turn (parallel tool calls), and this
// script runs those calls at the same time. The model never gets a wallet: it reads public records and
// answers go or ask for each token, by the rules written below.
//
// Settings, all optional, read from the environment:
//   QUOTUM_API_KEY   required, made at app.quotum.org/keys
//   MODEL            default officina-deepseek-v4-1-flash-1214-uncensored (the DeepSeek quotum hosts)
//   LLM_BASE_URL     default https://api.quotum.org/v1 (any OpenAI-compatible API with tools works)
//   AUSPEX_URL       default https://auspexagent.com
//   MAX_CHARGE_USD   the most one model call may cost, default 0.05

const KEY = process.env.QUOTUM_API_KEY;
const MODEL = process.env.MODEL ?? 'officina-deepseek-v4-1-flash-1214-uncensored';
const LLM = (process.env.LLM_BASE_URL ?? 'https://api.quotum.org/v1').replace(/\/$/, '');
const MCP = `${(process.env.AUSPEX_URL ?? 'https://auspexagent.com').replace(/\/$/, '')}/mcp`;
const MAX_CHARGE = Number(process.env.MAX_CHARGE_USD ?? 0.05);
const ROUNDS = 6;
const TICKERS = process.argv.slice(2).map((s) => s.toUpperCase());
const tickers = TICKERS.length ? TICKERS : ['NVDA', 'CASHCAT', 'DKNG'];

if (!KEY) {
  console.error('Set QUOTUM_API_KEY first. Make one at https://app.quotum.org/keys');
  process.exit(1);
}

const RULES = `You check tokens on Robinhood Chain before an agent swaps them. Use the Auspex tools; never guess a fact.
For each token report, in this order, one line each:
- custody registry: in BitGo's registry or not, and since when (UTC date)
- Chainlink feed: its name, or none on record
- contract changes: how many contract signs Auspex recorded, and the newest one
Then give a decision for the token:
- ask: no Chainlink feed on record, or a contract change in the last 7 days, or not in the registry
- go: in the registry, a Chainlink feed on record, and no contract change in the last 7 days
These are this example's rules, not a rating. Give one reason for each decision.
Cite the source_url of every sign you use. A record without its own source_url gets no link: never reuse another record's link for it. Write plain text, no em dashes. A sign is a public record, not a prediction. Never call a token safe, clean or audited. Times are UTC. Today is ${new Date().toISOString().slice(0, 10)}.`;

let rpcId = 0;
async function mcp(method, params) {
  const r = await fetch(MCP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const body = await r.json();
  if (body.error) throw new Error(`MCP ${method}: ${body.error.message}`);
  return body.result;
}

async function chat(messages, tools) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${LLM}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, messages, tools, tool_choice: 'auto', parallel_tool_calls: true, temperature: 0, max_charge_usd: MAX_CHARGE }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok) return body;
    const why = body.error?.message ?? JSON.stringify(body).slice(0, 300);
    // quotum answers 503 when free tokens give way to paid traffic; the call is not counted, so try again.
    if ((r.status === 503 || r.status === 429) && attempt < 4) {
      console.log(`  model busy (${r.status}), trying again in ${attempt * 5} s`);
      await new Promise((ok) => setTimeout(ok, attempt * 5000));
      continue;
    }
    throw new Error(`model ${r.status}: ${why}`);
  }
}

const short = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');
const secs = (t0) => `${((performance.now() - t0) / 1000).toFixed(2)} s`;

const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'auspex-deepseek-agent', version: '1.0.0' } });
const { tools: all } = await mcp('tools/list', {});
// Only tools that read. The one tool that writes (call_merge) needs an account key and is left out.
const tools = all.filter((t) => t.annotations?.readOnlyHint).map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.inputSchema },
}));
console.log(`Auspex MCP ${init.serverInfo.version}: ${tools.length} read-only tools`);
console.log(`model ${MODEL} via ${new URL(LLM).host}`);
console.log(`checking ${tickers.join(', ')}\n`);

const messages = [
  { role: 'system', content: RULES },
  { role: 'user', content: `My agent wants to swap into ${tickers.join(', ')}. Check each one and decide go or ask.` },
];
let cost = 0;
let calls = 0;
const start = performance.now();

for (let round = 1; round <= ROUNDS; round++) {
  const t0 = performance.now();
  const reply = await chat(messages, tools);
  cost += Number(reply.quotum_billing?.charge ?? 0) / 1e9; // billionths of a dollar; free tokens show 0
  const msg = reply.choices[0].message;
  messages.push(msg);
  const asked = msg.tool_calls ?? [];
  if (!asked.length) {
    console.log(`\n${msg.content.trim()}\n`);
    break;
  }
  console.log(`round ${round}: the model asked for ${asked.length} tool call${asked.length > 1 ? 's' : ''} at once (${secs(t0)})`);
  const t1 = performance.now();
  const results = await Promise.all(asked.map(async (c) => {
    let args = {};
    try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* the tool answers with its own error */ }
    try {
      const res = await mcp('tools/call', { name: c.function.name, arguments: args });
      return { c, args, text: res.content?.[0]?.text ?? '', error: res.isError };
    } catch (e) {
      return { c, args, text: JSON.stringify({ error: e.message }), error: true };
    }
  }));
  for (const { c, args, text, error } of results) {
    console.log(`  ${c.function.name}(${short(args)})${error ? '  error' : ''}`);
    messages.push({ role: 'tool', tool_call_id: c.id, content: text.slice(0, 24000) });
  }
  calls += results.length;
  console.log(`  ran together in ${secs(t1)}`);
  if (round === ROUNDS) console.log('\nstopped: round limit reached before a final answer');
}

console.log(`${calls} Auspex reads, ${secs(start)} in all${cost ? `, model cost $${cost.toFixed(5)}` : ''}`);
