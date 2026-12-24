// MCP server over Streamable HTTP (POST /mcp, JSON responses, stateless). Each tool is a read of the public
// API, so an agent gets the same records and links a person sees on the site.

export const VERSION = '2025-06-18';
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

const str = (description) => ({ type: 'string', description });
const tool = (name, description, properties, required, path) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false }, path });

export const TOOLS = [
  tool('latest_signs', 'Newest public signs on Robinhood Chain, newest first, each with its UTC time and source link. A sign is a public record, not a prediction.',
    { kind: { type: 'string', enum: ['registry', 'ofc', 'proposed', 'oracle', 'listing', 'contract', 'trading_contract', 'lock', 'check'], description: 'Only this kind' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many (default 20)' } }, [],
    (a) => `/v1/signs?limit=${Math.min(Math.max(Number(a.limit) || 20, 1), 50)}${a.kind ? `&kind=${encodeURIComponent(a.kind)}` : ''}`),
  tool('token', 'One token: its BitGo registry entry, its Chainlink feed if any, every sign in order, and for project tokens the builder context read from HEY Research Lab (credited, null when HEY has none).',
    { symbol: str('Ticker, e.g. CASHCAT or AAPL') }, ['symbol'], (a) => `/v1/tokens/${encodeURIComponent(String(a.symbol).toUpperCase())}`),
  tool('lead_times', 'Measured time between signs (pull request opened, merged, Chainlink feed, app listing) for one token or as medians over all tokens.',
    { symbol: str('Optional ticker; without it only the summary per pair is returned') }, [],
    (a) => (a.symbol ? `/v1/leads?symbol=${encodeURIComponent(String(a.symbol).toUpperCase())}` : '/v1/leads?view=summary')),
  tool('coverage_gaps', 'Registry stock tokens without a Chainlink feed, feeds without a registry entry, and app-listed tokens marked by whether the custody registry has them, with the time the sources were read.',
    {}, [], () => '/v1/gaps?view=summary'),
  tool('listing_week', 'Listing watch for one UTC week (ISO, Monday to Monday): every sign on the path to an app listing (BitGo pull request, custody registry, OFC list, Chainlink feed, first transfer into the trading contract, app listing), contract changes and Enclaus checks, the BitGo pull requests for Robinhood Chain tokens opened or merged that week, and one plain summary sentence.',
    { week: str('Optional ISO week, YYYY-Www, e.g. 2026-W51; default the week running now') }, [], (a) => (a.week ? `/v1/week?week=${encodeURIComponent(a.week)}` : '/v1/week')),
  tool('watched_contracts', 'Token contracts on Robinhood Chain outside BitGo\'s registry that Auspex reads every 15 minutes (owner, pause switch, proxy slots), each with its first read, its state now and how many changes were signed. Watched is not a review and not a listing.',
    {}, [], () => '/v1/contracts'),
  tool('open_proposals', 'Open pull requests to BitGo that would add Robinhood Chain tokens to its custody registry.',
    { state: { type: 'string', enum: ['open', 'merged', 'closed', 'all'], description: 'Default open' } }, [], (a) => `/v1/proposals?state=${a.state ?? 'open'}`),
  tool('source_status', 'When each public source was last read, and the last error if any.', {}, [], () => '/v1/status'),
  tool('seal_leaders', 'Leaderboard of revealed seals per account (first, true, false, still open), and the reward rule with every reward and its payment transaction. All time, or one monthly round. Each row has a record id for finder_record.',
    { round: str('Optional UTC month, YYYY-MM') }, [], (a) => (a.round ? `/v1/seals/leaders?round=${encodeURIComponent(a.round)}` : '/v1/seals/leaders')),
  tool('finder_record', 'One finder\'s public record: every seal they revealed, with verdict, lead time before the merge and anchors. The id comes from seal_leaders.',
    { id: str('Record id, 16 hex characters') }, ['id'], (a) => `/v1/records/${encodeURIComponent(String(a.id).toLowerCase())}`),
  { ...tool('call_merge', 'Seal a call that an open BitGo/BitGoJS pull request will merge into the Robinhood Chain token list. Needs an API key (free at https://auspexagent.com/account). Sealed and revealed at once; the verdict is true only if the pull request merges after the seal, false if it closes or merged before, and stays "review" while open. Returns the seal and its receipt. One call per account per pull request.',
    { url: str('https://github.com/BitGo/BitGoJS/pull/<number>'), note: str('Optional, up to 280 characters, sealed with the call') }, ['url'],
    (a) => ({ post: '/v1/calls', body: { url: a.url, note: a.note ?? '' } })), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
  tool('first_find_cup', 'First Find Cup standings: 3,500,000 AUSPEX (2,000,000 / 1,000,000 / 500,000) for the first three accounts whose first find (merge call, or a commit in BitGo\'s master branch, made after the cup opened, that adds a token Auspex had not recorded) is judged true inside the window, with the rule, places and payment transactions.', {}, [], () => '/v1/cup'),
  tool('anchors', 'Post-quantum anchors: new seals and verdicts go into a Merkle root within the hour, signed with ML-DSA-65 and SLH-DSA and written to Robinhood Chain. An hour with nothing new adds no anchor.', {}, [], () => '/v1/anchors'),
];

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** call(path) returns the parsed JSON of a GET on the public API. */
async function handle(msg, call) {
  const { id, method, params } = msg ?? {};
  if (msg?.jsonrpc !== '2.0' || typeof method !== 'string') return rpcError(id ?? null, -32600, 'Invalid Request');
  if (id === undefined) return null; // notification (e.g. notifications/initialized): no response
  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: SUPPORTED.includes(asked) ? asked : VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'auspex', title: 'Auspex', version: '0.11.0' },
      instructions: 'Public signs on Robinhood Chain. Cite the source link of every record you use; a sign is a public record, not a prediction. Times are UTC. Without a key you read the last 30 days, any token, open pull requests, lead-time medians and coverage, 60 requests a minute; send Authorization: Bearer <key> (free at https://auspexagent.com/account) for full history and higher limits.',
    } };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ path, ...t }) => t) } };
  if (method === 'tools/call') {
    const t = TOOLS.find((x) => x.name === params?.name);
    if (!t) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
    const args = params.arguments ?? {};
    for (const r of t.inputSchema.required) if (args[r] == null || args[r] === '') return rpcError(id, -32602, `Missing argument: ${r}`);
    const { status, body } = await call(t.path(args));
    const text = JSON.stringify(body);
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], structuredContent: body, isError: status >= 400 } };
  }
  return rpcError(id, -32601, `Method not found: ${method}`);
}

export async function serve(req, call) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'mcp-protocol-version' };
  if (req.method === 'GET') {
    // No server-initiated stream; GET documents the endpoint for people who open it in a browser.
    if ((req.headers.get('accept') ?? '').includes('text/event-stream')) return new Response(null, { status: 405, headers: { allow: 'POST', ...cors } });
    return new Response(JSON.stringify({ name: 'Auspex MCP', transport: 'streamable-http', endpoint: 'https://auspexagent.com/mcp', tools: TOOLS.map((t) => t.name) }, null, 2), { headers: { 'content-type': 'application/json', ...cors } });
  }
  if (req.method === 'DELETE') return new Response(null, { status: 405, headers: { allow: 'POST', ...cors } });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, POST', ...cors } });
  let body;
  try { body = await req.json(); } catch { return Response.json(rpcError(null, -32700, 'Parse error'), { status: 400, headers: cors }); }
  const batch = Array.isArray(body);
  const out = (await Promise.all((batch ? body : [body]).slice(0, 20).map((m) => handle(m, call)))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202, headers: cors });
  return Response.json(batch ? out : out[0], { headers: { 'mcp-protocol-version': VERSION, ...cors } });
}
