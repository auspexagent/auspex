// Calls AuspexSigns.verify from the browser with no library: the ABI encoding is written out here so it can be read.
const SELECTOR = '0xbef13e58'; // verify(uint256,bytes,bytes32[])
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

export function encodeVerify(anchorId, text, proof) {
  const bytes = new TextEncoder().encode(text);
  const data = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const padded = data.padEnd(Math.ceil(bytes.length / 32) * 64, '0');
  return SELECTOR + word(anchorId) + word(96) + word(96 + 32 + padded.length / 2) + word(bytes.length) + padded + word(proof.length) + proof.join('');
}

export async function callVerify(rpc, contract, anchorId, text, proof) {
  const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: contract, data: encodeVerify(anchorId, text, proof) }, 'latest'] }) });
  const j = await r.json();
  if (!/^0x0{63}[01]$/.test(j.result ?? '')) throw new Error(j.error?.message || 'The chain gave no answer.');
  return j.result.endsWith('1');
}

/** The same text with one character changed, for the second call. */
export const changed = (text) => text.slice(0, -1) + (text.endsWith('x') ? 'y' : 'x');
