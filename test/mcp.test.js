import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serve, TOOLS } from '../worker/mcp.js';

const calls = [];
const call = async (path) => { calls.push(path); return path.includes('NOPE') ? { status: 404, body: { error: 'not_found' } } : { status: 200, body: { ok: true, path } }; };
const post = (body) => serve(new Request('https://auspexagent.com/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), call);

test('initialize, list and call tools', async () => {
  const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json();
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.ok(init.result.capabilities.tools);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const list = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  assert.ok(list.result.tools.every((t) => !('path' in t)));
  const r = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'token', arguments: { symbol: 'cashcat' } } })).json();
  assert.equal(calls.at(-1), '/v1/tokens/CASHCAT');
  assert.equal(r.result.isError, false);
  assert.deepEqual(JSON.parse(r.result.content[0].text), r.result.structuredContent);
  const nf = await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'token', arguments: { symbol: 'NOPE' } } })).json();
  assert.equal(nf.result.isError, true);
  await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'latest_signs', arguments: { limit: 500, kind: 'proposed' } } });
  assert.equal(calls.at(-1), '/v1/signs?limit=50&kind=proposed');
});

test('errors follow JSON-RPC', async () => {
  assert.equal((await (await post({ jsonrpc: '2.0', id: 1, method: 'nope' })).json()).error.code, -32601);
  assert.equal((await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'token', arguments: {} } })).json()).error.code, -32602);
  const bad = await serve(new Request('https://auspexagent.com/mcp', { method: 'POST', body: '{' }), call);
  assert.equal((await bad.json()).error.code, -32700);
});
