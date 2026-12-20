// Compiles contracts/AuspexSigns.sol with solc 0.8.28 (SOLC=path) and writes contracts/AuspexSigns.json, the standard
// JSON input for explorer verification, and contracts/signs-bytecode.js. Usage: SOLC=/path/to/solc node scripts/build-signs.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const f = 'contracts/AuspexSigns.sol', at = (p) => new URL(`../${p}`, import.meta.url);
const solc = process.env.SOLC || 'solc';
const compiler = /Version: (\d+\.\d+\.\d+\+commit\.[0-9a-f]+)/.exec(execFileSync(solc, ['--version'], { encoding: 'utf8' }))[1];
if (!compiler.startsWith('0.8.28+')) throw new Error(`solc 0.8.28 needed, got ${compiler}`);
const input = { language: 'Solidity', sources: { [f]: { content: readFileSync(at(f), 'utf8') } }, settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } } };
const out = JSON.parse(execFileSync(solc, ['--standard-json'], { input: JSON.stringify(input), encoding: 'utf8' }));
if (out.errors?.length) { console.error(out.errors.map((e) => e.formattedMessage).join('\n')); process.exit(1); }
const c = out.contracts[f].AuspexSigns, bytecode = `0x${c.evm.bytecode.object}`;
writeFileSync(at('contracts/AuspexSigns.json'), JSON.stringify({ compiler, input, abi: c.abi, bytecode }, null, 1) + '\n');
writeFileSync(at('contracts/signs-bytecode.js'), `// Generated from ${f} by solc ${compiler} (optimizer 200 runs, evm paris). Standard JSON input: contracts/AuspexSigns.json.\nexport const BYTECODE = '${bytecode}';\n`);
console.log(`${bytecode.length / 2 - 1} bytes`);
