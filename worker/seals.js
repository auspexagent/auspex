// Sealed Signs: a finder seals a public sign (only its hash reaches us), then reveals it later.
// On reveal the agent checks one condition: does the public record exist?
import * as pq from './pq.js';
import { fetchRetry } from './net.js';
import { checkUrl } from './watch.js';
import { parseRegistry } from './parse.js';

const REPO = 'BitGo/BitGoJS';
const PATH = 'modules/statics/src/coins/hoodethTokens.ts';
const KINDS = ['registry', 'merge', 'wallet', 'oracle', 'other'];
const HEX64 = /^[0-9a-f]{64}$/;

const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

const PUBLIC = 'commit_hash, sealed_at, revealed_at, status, kind, ref, first, new_to_auspex, detail, body, anchor_id, leaf_index, finder, verdict_id';

// Sign the current verdict of a revealed seal with ML-DSA-65. A changed verdict gets a new row;
// old rows stay so that anchors which already include them can still be rebuilt.
async function signVerdict(env, c) {
  const db = env.DB;
  const s = await db.prepare('SELECT * FROM seals WHERE commit_hash = ?').bind(c).first();
  if (!s?.revealed_at || !pq.ready(env)) return;
  const statement = pq.verdictText({ ...s, body_sha256: await sha256(s.body), signed_at: new Date().toISOString() });
  const sig = pq.signMl(env, statement);
  const ins = await db.prepare('INSERT INTO verdicts (commit_hash, statement, hash, sig_ml, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(c, statement, await sha256(statement), sig, new Date().toISOString()).run();
  await db.prepare('UPDATE seals SET verdict_id = ? WHERE commit_hash = ?').bind(ins.meta.last_row_id, c).run();
}

// Sealing needs an account, so every seal has an owner with a history. Revealing only needs the receipt.
export async function seal(req, env, json, w = null) {
  const db = env.DB;
  if (!w || w.invalid) return json({ error: 'account_required', hint: 'Sign in with your wallet at https://auspexagent.com/account to seal.' }, 401, 0);
  const { commit } = await req.json().catch(() => ({}));
  const c = String(commit || '').toLowerCase();
  if (!HEX64.test(c)) return json({ error: 'bad_commit', hint: 'commit must be a sha256 hex string' }, 400, 0);
  const ip = await sha256((req.headers.get('cf-connecting-ip') || 'local') + ':auspex-seal');
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const recent = await db.prepare('SELECT COUNT(*) n FROM seals WHERE ip_hash = ? AND sealed_at > ?').bind(ip, hourAgo).first();
  if (recent.n >= 20) return json({ error: 'rate_limited', hint: '20 seals per hour' }, 429, 0);
  const at = new Date().toISOString();
  const r = await db.prepare('INSERT OR IGNORE INTO seals (commit_hash, sealed_at, ip_hash, account_id) VALUES (?, ?, ?, ?)').bind(c, at, ip, w.account.id).run();
  if (!r.meta.changes) return json({ error: 'already_sealed', commit: c }, 409, 0);
  return json({ commit: c, sealed_at: at, status: 'sealed' }, 201, 0);
}

// What a proof link points at, normalised so two finders of the same record match.
export function proofOf(kind, url) {
  if (kind === 'registry') {
    const m = /github\.com\/BitGo\/BitGoJS\/(commit|pull)\/([0-9a-f]{7,40}|\d+)/i.exec(url);
    if (!m) return { err: 'A registry sign needs a github.com/BitGo/BitGoJS commit or pull request link.' };
    return { type: m[1].toLowerCase(), id: m[2].toLowerCase() };
  }
  if (kind === 'merge') {
    const m = /github\.com\/BitGo\/BitGoJS\/pull\/(\d+)/i.exec(url);
    if (!m) return { err: 'A merge call needs a github.com/BitGo/BitGoJS pull request link.' };
    return { type: 'pull', id: m[1] };
  }
  if (kind === 'wallet') {
    const m = /0x[0-9a-fA-F]{64}/.exec(url);
    if (!m) return { err: 'A wallet sign needs a Robinhood Chain transaction hash (0x + 64 hex).' };
    return { type: 'tx', id: m[0].toLowerCase() };
  }
  if (kind === 'oracle') {
    const m = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/.exec(url);
    if (!m) return { err: 'An oracle sign needs a Chainlink feed proxy address (0x + 40 hex).' };
    return { type: 'proxy', id: m[0].toLowerCase() };
  }
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw 0; return { type: 'url', id: u.href }; }
  catch { return { err: 'Not a valid http(s) link.' }; }
}

// A merge call says: this open pull request will be merged into the registry. It is true only if the pull request
// changes the Robinhood Chain token list and was merged after the seal. While it is open the seal stays in review,
// and the cron checks it again every 15 minutes.
export function judgeMerge(pr, files, sealedAt) {
  const ref = `merge:${pr.number}`;
  if (!files.some((f) => f.filename === PATH)) return { status: 'false', ref, detail: 'This pull request does not change the Robinhood Chain token list.' };
  if (pr.merged_at) {
    if (Date.parse(pr.merged_at) <= Date.parse(sealedAt)) return { status: 'false', ref, detail: `Sealed after the merge (${pr.merged_at.slice(0, 16).replace('T', ' ')} UTC).` };
    const h = (Date.parse(pr.merged_at) - Date.parse(sealedAt)) / 3600e3;
    return { status: 'true', ref, lead_s: Math.round(h * 3600), detail: `Merged ${pr.merged_at.slice(0, 16).replace('T', ' ')} UTC, ${h < 48 ? `${Math.round(h * 10) / 10} h` : `${Math.round(h / 24)} days`} after the seal.` };
  }
  if (pr.state === 'closed') return { status: 'false', ref, detail: 'Closed without merging.' };
  return { status: 'review', ref, detail: 'Still open. Checked again every 15 minutes until it is merged or closed.' };
}

// GitHub answers /repos/BitGo/BitGoJS/commits/{sha} for commits that exist only in someone's fork. Comparing the
// commit with master settles it: master is "ahead" of, or "identical" to, every commit it contains.
export const onMaster = (cmp) => cmp?.status === 'ahead' || cmp?.status === 'identical';

/** Registry keys in the list after a commit that were not there before it. Renames and corrections add none. */
export function addedTokens(before, after) {
  const had = parseRegistry(before);
  return [...parseRegistry(after).keys()].filter((k) => !had.has(k));
}

// Reads the whole list at the commit and at its parent: GitHub leaves the diff out when it is large.
async function newTokens(db, j) {
  const [before, after] = await Promise.all([j.parents[0].sha, j.sha].map(async (sha) => {
    const r = await fetchRetry(`https://raw.githubusercontent.com/${REPO}/${sha}/${PATH}`);
    if (!r.ok) throw new Error(`raw ${r.status}`);
    return r.text();
  }));
  let n = 0;
  for (const k of addedTokens(before, after)) if (!(await db.prepare("SELECT 1 FROM signs WHERE kind = 'registry' AND token_key = ?").bind(k).first())) n++;
  return n;
}

async function check(kind, proof, env, sealedAt) {
  const gh = { 'User-Agent': 'auspex-verifier', Accept: 'application/vnd.github+json', ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) };
  if (kind === 'merge') {
    const base = `https://api.github.com/repos/${REPO}/pulls/${proof.id}`;
    const [p, f] = await Promise.all([fetchRetry(base, { headers: gh }), fetchRetry(`${base}/files?per_page=100`, { headers: gh })].map((x) => x.catch(() => ({ ok: false, status: 0 }))));
    if (p.status === 404) return { status: 'false', ref: `merge:${proof.id}`, detail: 'No such pull request in BitGo/BitGoJS.' };
    if (!p.ok || !f.ok) return { status: 'review', ref: `merge:${proof.id}`, detail: `GitHub answered ${p.ok ? f.status : p.status}; will be checked again.` };
    return judgeMerge(await p.json(), await f.json(), sealedAt);
  }
  if (kind === 'registry') {
    const api = proof.type === 'commit'
      ? `https://api.github.com/repos/${REPO}/commits/${proof.id}`
      : `https://api.github.com/repos/${REPO}/pulls/${proof.id}/files?per_page=100`;
    const r = await fetchRetry(api, { headers: gh }).catch(() => ({ ok: false, status: 0 }));
    if (r.status === 404 || r.status === 422) return { status: 'false', detail: 'No such commit or pull request in BitGo/BitGoJS.' };
    if (!r.ok) return { status: 'review', detail: `GitHub answered ${r.status}; will be checked again.` };
    const j = await r.json();
    const files = proof.type === 'commit' ? j.files || [] : j;
    const hit = files.some((f) => f.filename === PATH);
    const ref = proof.type === 'commit' ? `commit:${j.sha}` : `pull:${proof.id}`;
    let adds = null;
    if (hit && proof.type === 'commit') {
      // Page 2 leaves out the file list, which is all this call does not need.
      const m = await fetchRetry(`https://api.github.com/repos/${REPO}/compare/${j.sha}...master?per_page=1&page=2`, { headers: gh }).catch(() => ({ ok: false, status: 0 }));
      if (!m.ok && m.status !== 404) return { status: 'review', ref, detail: `GitHub answered ${m.status}; will be checked again.` };
      if (!m.ok || !onMaster(await m.json())) return { status: 'false', ref, detail: "Not in BitGo's master branch." };
      adds = await newTokens(env.DB, j).catch(() => -1);
      if (adds < 0) return { status: 'review', ref, detail: 'The token list could not be read; will be checked again.' };
    }
    return hit
      ? { status: 'true', ref, commit_at: proof.type === 'commit' ? new Date(j.commit.committer.date).toISOString() : null, adds_token: adds, detail: `Touches ${PATH.split('/').pop()}.`, url: proof.type === 'commit' ? `https://github.com/${REPO}/commit/${j.sha}` : null }
      : { status: 'false', ref, detail: 'Exists, but does not change the Robinhood Chain token list.' };
  }
  if (kind === 'wallet') {
    const r = await fetchRetry('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [proof.id] }) }).catch(() => ({ ok: false }));
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (!j) return { status: 'review', ref: `tx:${proof.id}`, detail: 'Robinhood Chain RPC did not answer; will be checked again.' };
    if (!j.result) return { status: 'false', ref: `tx:${proof.id}`, detail: 'No such transaction on Robinhood Chain.' };
    return j.result.status === '0x1'
      ? { status: 'true', ref: `tx:${proof.id}`, detail: `Mined in block ${parseInt(j.result.blockNumber, 16)}.` }
      : { status: 'false', ref: `tx:${proof.id}`, detail: 'Transaction reverted.' };
  }
  if (kind === 'oracle') {
    const f = await env.DB.prepare('SELECT name FROM feeds WHERE lower(proxy) = ?').bind(proof.id).first();
    return f
      ? { status: 'true', ref: `proxy:${proof.id}`, detail: `Chainlink feed ${f.name}.` }
      : { status: 'review', ref: `proxy:${proof.id}`, detail: 'Not in the Chainlink Robinhood list Auspex holds yet; checked again on the next poll.' };
  }
  return { status: 'review', ref: `url:${proof.id}`, detail: await probeLink(proof.id) };
}

// An 'other' seal only gets a reachability note; a person judges it. The link is opened once, and only if it is a
// public https host (same rule as webhooks): no IPs, no internal names, no redirects followed, 5 s cap.
export async function probeLink(url, fetcher = fetch) {
  try { checkUrl(url); } catch { return 'Not opened: only public https links are checked. A person checks it.'; }
  const r = await fetcher(url, { method: 'GET', redirect: 'manual', headers: { 'user-agent': 'auspex-seal-check' }, signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!r) return 'Link did not open.';
  if (r.status >= 300 && r.status < 400) return 'Link redirects; not followed. A person checks it.';
  return r.ok ? 'Link opens. A person checks what it shows.' : 'Link did not open.';
}

// 1 when the true record is a commit Auspex holds no sign for.
async function isNew(db, v) {
  if (v.status !== 'true' || !v.url) return 0;
  return (await db.prepare('SELECT 1 FROM signs WHERE source_url = ?').bind(v.url).first()) ? 0 : 1;
}

export async function reveal(req, env, json) {
  const db = env.DB;
  const { commit, salt, body, finder_pk, finder_sig } = await req.json().catch(() => ({}));
  const c = String(commit || '').toLowerCase();
  if (!HEX64.test(c) || !HEX64.test(String(salt || '')) || typeof body !== 'string' || body.length > 2000) {
    return json({ error: 'bad_receipt' }, 400, 0);
  }
  const row = await db.prepare('SELECT * FROM seals WHERE commit_hash = ?').bind(c).first();
  if (!row) return json({ error: 'unknown_commit' }, 404, 0);
  if (row.revealed_at) return json({ error: 'already_revealed', seal: await one(db, c) }, 409, 0);
  if ((await sha256(`${body}:${salt}`)) !== c) return json({ error: 'hash_mismatch', hint: 'body and salt do not match this commit' }, 400, 0);

  let p;
  try { p = JSON.parse(body); } catch { return json({ error: 'bad_body' }, 400, 0); }
  // A seal made with a finder key can only be opened with a signature from that key.
  let finder = null;
  if (p.finder != null) {
    finder = String(p.finder).toLowerCase();
    if (!HEX64.test(finder)) return json({ error: 'bad_body', hint: 'finder must be a sha256 hex fingerprint' }, 400, 0);
    const pk = String(finder_pk || '').toLowerCase(), sig = String(finder_sig || '').toLowerCase();
    if (pk.length !== pq.FINDER_PK_HEX || sig.length !== pq.ML_SIG_HEX || !/^[0-9a-f]+$/.test(pk + sig)) {
      return json({ error: 'finder_sig_required', hint: 'this seal was made with a finder key; sign the reveal with it' }, 400, 0);
    }
    if (pq.sha(pq.bytes(pk)) !== finder) return json({ error: 'wrong_finder_key', hint: 'this key is not the one named in the seal' }, 400, 0);
    if (!pq.verifyFinder(pk, sig, pq.revealMessage(c))) return json({ error: 'bad_finder_sig' }, 400, 0);
    await db.prepare('INSERT OR IGNORE INTO finders (fp, pk, first_seen) VALUES (?, ?, ?)').bind(finder, pk, new Date().toISOString()).run();
    finder = { fp: finder, sig };
  }
  const kind = KINDS.includes(p.kind) ? p.kind : 'other';
  const url = String(p.url || '').slice(0, 400);
  const proof = proofOf(kind, url);
  const now = new Date().toISOString();
  let v = proof.err ? { status: 'false', ref: null, detail: proof.err } : await check(kind, proof, env, row.sealed_at).catch(() => ({ status: 'review', detail: 'Check failed; will be retried.' }));
  const ref = v.ref ?? null;

  let first = 0;
  const fresh = await isNew(db, v);
  if (v.status === 'true' && ref) {
    const earlier = await db.prepare("SELECT COUNT(*) n FROM seals WHERE ref = ? AND status = 'true' AND sealed_at < ?").bind(ref, row.sealed_at).first();
    first = earlier.n ? 0 : 1;
  }
  const stmts = [db.prepare('UPDATE seals SET revealed_at = ?, body = ?, kind = ?, ref = ?, status = ?, first = ?, new_to_auspex = ?, detail = ?, finder = ?, finder_sig = ?, lead_s = ?, commit_at = ?, adds_token = ? WHERE commit_hash = ?')
    .bind(now, body, kind, ref, v.status, first, fresh, v.detail, finder?.fp ?? null, finder?.sig ?? null, v.lead_s ?? null, v.commit_at ?? null, v.adds_token ?? null, c)];
  if (first) stmts.push(db.prepare("UPDATE seals SET first = 0 WHERE ref = ? AND commit_hash != ? AND sealed_at > ?").bind(ref, c, row.sealed_at));
  await db.batch(stmts);
  await signVerdict(env, c);
  await reward(env, c).catch(() => {});
  return json({ seal: await one(db, c) }, 200, 0);
}

// Reward rule (off while REWARD_FIRST is 0): the first true seal for a record, made by a signed-in account, gets
// REWARD_FIRST $AUSPEX, at most REWARD_WEEKLY_CAP rewards per UTC week, until REWARD_POOL is spent. A merge call
// must be sealed at least an hour before the merge; a registry seal must name a commit Auspex had not recorded yet,
// made after COMMITS_FROM, that adds a token Auspex had not recorded.
// If an earlier seal for the same record is revealed later and takes "first", an unpaid reward moves to it.
// Registry seals made from RULE_FROM on count for the cup and the reward only if BitGo made the commit after the cup
// opened and it adds a token Auspex had no registry sign for. Seals made before RULE_FROM keep the rule they were made under.
export const COMMITS_FROM = '2026-12-10T00:00:00.000Z';
export const RULE_FROM = '2026-12-14T06:30:00.000Z';

// Seal rewards owed to the first cup winner under the first wording of the rule: they are paid once that cup place is
// claimed. Reward seal -> the seal that holds the place.
const PLACE_1 = 'd14bea8feb4caa1ae3873ff8f2f0013dfd1611e31230b075d1c5e796cc080ddc';
export const CLAIM_WITH = {
  [PLACE_1]: PLACE_1,
  '1f5036aab488c5acba74865204291a63f047b1b0d0c6ced5866169916f045451': PLACE_1,
  '46fc0ca2181470568fde64b3f0200f151f9dd66bfba59b1a7819ca549ac14ddf': PLACE_1,
};

export const rewardRule = (env) => ({
  amount: Number(env.REWARD_FIRST || 0),
  weekly_cap: Number(env.REWARD_WEEKLY_CAP || 10),
  pool: Number(env.REWARD_POOL || 0),
  min_lead_s: 3600,
  kinds: ['merge', 'registry'],
  on: Number(env.REWARD_FIRST || 0) > 0 && Number(env.REWARD_POOL || 0) >= Number(env.REWARD_FIRST || 0),
});

// Whether one true, first seal qualifies under the rule (account, kind, lead time, new find).
export function qualifies(r, s) {
  if (!s || s.status !== 'true' || !s.first || !s.account_id || !r.kinds.includes(s.kind)) return false;
  if (s.kind === 'merge') return (s.lead_s ?? 0) >= r.min_lead_s;
  return s.new_to_auspex === 1 && (s.sealed_at < RULE_FROM || ((s.commit_at ?? '') >= COMMITS_FROM && s.adds_token > 0));
}

async function reward(env, c) {
  const r = rewardRule(env);
  if (!r.on) return;
  const db = env.DB;
  const s = await db.prepare('SELECT commit_hash, account_id, ref, kind, status, first, lead_s, new_to_auspex, sealed_at, commit_at, adds_token FROM seals WHERE commit_hash = ?').bind(c).first();
  if (!qualifies(r, s)) return;
  await db.prepare("UPDATE rewards SET status = 'void', note = 'an earlier seal for this record took first' WHERE ref = ? AND commit_hash != ? AND status = 'pending'").bind(s.ref, c).run();
  if (await db.prepare("SELECT 1 FROM rewards WHERE ref = ? AND status != 'void'").bind(s.ref).first()) return;
  const d = new Date(); const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))).toISOString();
  const n = await db.prepare("SELECT COUNT(*) n FROM rewards WHERE status != 'void' AND created_at >= ?").bind(monday).first();
  if (n.n >= r.weekly_cap) return;
  const spent = await db.prepare("SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) s FROM rewards WHERE status != 'void'").first();
  if (spent.s + r.amount > r.pool) return;
  await db.prepare('INSERT OR IGNORE INTO rewards (commit_hash, account_id, ref, amount, created_at) VALUES (?, ?, ?, ?, ?)').bind(c, s.account_id, s.ref, String(r.amount), d.toISOString()).run();
}

// One-step merge call for agents and the merge form: seal and reveal in one request. A merge call is about a pull
// request that is already public, so there is nothing to hide; the verdict waits until it resolves.
export async function callMerge(req, env, json, w) {
  if (!w || w.invalid) return json({ error: 'account_required', hint: 'Sign in at https://auspexagent.com/account, or send Authorization: Bearer <API key>.' }, 401, 0);
  const a = await req.json().catch(() => ({}));
  const url = String(a.url || '').trim().slice(0, 400);
  const proof = proofOf('merge', url);
  if (proof.err) return json({ error: 'bad_url', hint: proof.err }, 400, 0);
  const prior = await env.DB.prepare('SELECT commit_hash FROM seals WHERE account_id = ? AND ref = ?').bind(w.account.id, `merge:${proof.id}`).first();
  if (prior) return json({ error: 'already_called', hint: 'One merge call per account per pull request.', commit: prior.commit_hash }, 409, 0);
  const body = JSON.stringify({ v: 1, kind: 'merge', url: `https://github.com/${REPO}/pull/${proof.id}`, note: String(a.note || '').trim().slice(0, 280) });
  const salt = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const commit = await sha256(`${body}:${salt}`);
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const post = (o) => new Request('https://auspexagent.com/', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(o) });
  const s = await seal(post({ commit }), env, json, w);
  if (s.status !== 201) return s;
  const r = await (await reveal(post({ commit, salt, body }), env, json)).json();
  return json({ ...r, receipt: { v: 1, app: 'auspex', commit, salt, body }, judged: 'when the pull request is merged or closed; checked every 15 minutes' }, 201, 0);
}

const shortOf = (x) => `${x.slice(0, 6)}…${x.slice(-4)}`;
// A round is a UTC month. A seal belongs to the month of its current verdict, so it moves only if the verdict does.
const JUDGED = 'COALESCE(v.created_at, s.revealed_at)';
const ROUND = /^20\d\d-(0[1-9]|1[0-2])$/;
const TALLY = `COUNT(DISTINCT CASE WHEN s.status = 'true' THEN s.ref END) AS true_n,
      COUNT(DISTINCT CASE WHEN s.status = 'true' AND s.first = 1 THEN s.ref END) AS first_n,
      COUNT(DISTINCT CASE WHEN s.status = 'false' THEN COALESCE(s.ref, s.commit_hash) END) AS false_n,
      COUNT(DISTINCT CASE WHEN s.status = 'review' THEN COALESCE(s.ref, s.commit_hash) END) AS open_n`;

// Leaderboard over revealed seals, per account: all time, or one monthly round (?round=YYYY-MM). Accounts show as a
// short wallet address; only revealed seals count, and each record (ref) counts once per account.
export async function leaders(env, json, round = null) {
  if (round === 'all') round = null;
  if (round && !ROUND.test(round)) return json({ error: 'bad_round', hint: 'round is a UTC month, YYYY-MM, or all' }, 400, 0);
  const rows = (await env.DB.prepare(`SELECT a.address, a.record_id, ${TALLY}, MAX(s.revealed_at) AS last_at
    FROM seals s JOIN accounts a ON a.id = s.account_id LEFT JOIN verdicts v ON v.id = s.verdict_id
    WHERE s.revealed_at IS NOT NULL ${round ? `AND substr(${JUDGED}, 1, 7) = ?` : ''}
    GROUP BY s.account_id ORDER BY first_n DESC, true_n DESC, false_n ASC, last_at ASC LIMIT 50`).bind(...(round ? [round] : [])).all()).results;
  const rounds = (await env.DB.prepare(`SELECT DISTINCT substr(${JUDGED}, 1, 7) AS m FROM seals s LEFT JOIN verdicts v ON v.id = s.verdict_id
    WHERE s.revealed_at IS NOT NULL AND s.account_id IS NOT NULL ORDER BY m DESC`).all()).results.map((r) => r.m);
  const spent = await env.DB.prepare("SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) s FROM rewards WHERE status != 'void'").first().catch(() => ({ s: 0 }));
  const paid = (await env.DB.prepare(`SELECT r.commit_hash, r.ref, r.amount, r.status, r.paid_at, r.tx_hash, a.address, a.record_id AS record FROM rewards r JOIN accounts a ON a.id = r.account_id
    WHERE r.status != 'void' ORDER BY r.created_at DESC LIMIT 50`).all().catch(() => ({ results: [] }))).results;
  const claims = await claimsOf(env.DB);
  return json({
    round: round ?? 'all', rounds,
    leaders: rows.map((r, i) => ({ rank: i + 1, finder: shortOf(r.address), record: r.record_id, first: r.first_n, true: r.true_n, false: r.false_n, open: r.open_n, last_at: r.last_at })),
    rule: 'Revealed seals only. Each record counts once per account. Ranked by first, then true, then fewer false. A round is a UTC month and counts the verdicts made in it.',
    rewards: { ...rewardRule(env), pool_left: Math.max(0, rewardRule(env).pool - spent.s), token: env.AUSPEX_TOKEN, list: paid.map((p) => ({ ...p, address: shortOf(p.address), ...owedWithClaim(p, claims) })) },
  }, 200, 60);
}

/** A finder's public record: every revealed seal of one account. Null when there is none, so an account that only
 *  holds unopened seals looks the same as one that does not exist. */
export async function recordOf(db, id) {
  const head = await db.prepare(`SELECT a.id, a.address, ${TALLY}, COUNT(*) AS calls, MIN(s.sealed_at) AS since
    FROM accounts a JOIN seals s ON s.account_id = a.id WHERE a.record_id = ? AND s.revealed_at IS NOT NULL GROUP BY a.id`).bind(id).first();
  return head ?? null;
}

const RECORD_MAX = 200;
export async function record(id, env, json) {
  const db = env.DB;
  const h = await recordOf(db, id);
  if (!h) return json({ error: 'not_found', hint: 'No finder page here. A page exists once its account has revealed a seal.' }, 404, 0);
  const rows = (await db.prepare(`SELECT s.commit_hash, s.sealed_at, s.revealed_at, ${JUDGED} AS judged_at, s.kind, s.ref, s.status, s.first, s.detail, s.body, s.lead_s, s.commit_at, s.finder, s.verdict_id,
      s.anchor_id, sa.tx_hash AS anchor_tx, v.anchor_id AS verdict_anchor_id, va.tx_hash AS verdict_anchor_tx
    FROM seals s LEFT JOIN verdicts v ON v.id = s.verdict_id LEFT JOIN anchors sa ON sa.id = s.anchor_id LEFT JOIN anchors va ON va.id = v.anchor_id
    WHERE s.account_id = ? AND s.revealed_at IS NOT NULL ORDER BY s.sealed_at DESC LIMIT ${RECORD_MAX}`).bind(h.id).all()).results;
  return json({
    finder: shortOf(h.address), record: id, page: `https://auspexagent.com/finder/${id}`, since: h.since,
    totals: { calls: h.calls, first: h.first_n, true: h.true_n, false: h.false_n, open: h.open_n },
    note: 'Revealed seals only, newest first. Totals count each record once; calls counts every revealed seal. lead_s is the time from the seal to the merge, for merge calls. Seals, verdicts and anchors can be checked from /v1/seals/{commit}; that a seal belongs to this wallet is Auspex\'s own record.',
    calls: rows.map((r) => (r.status === 'review' ? { ...r, judged_at: null } : r)),
  }, 200, 30);
}

async function one(db, c) {
  return db.prepare(`SELECT ${PUBLIC} FROM seals WHERE commit_hash = ?`).bind(c).first();
}

export async function list(url, env, json) {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 20, 1), 100);
  const rows = await env.DB.prepare(`SELECT ${PUBLIC.split(', ').map((c) => 's.' + c).join(', ')}, a.status AS anchor_status, a.tx_hash AS anchor_tx FROM seals s LEFT JOIN anchors a ON a.id = s.anchor_id ORDER BY s.sealed_at DESC LIMIT ?`).bind(limit).all();
  const n = await env.DB.prepare("SELECT COUNT(*) total, SUM(revealed_at IS NOT NULL) revealed, SUM(status = 'true') proven FROM seals").first();
  return json({ seals: rows.results, counts: n }, 200, 0);
}

export async function get(c, env, json, anchor) {
  const db = env.DB;
  const row = await db.prepare(`SELECT ${PUBLIC}, finder_sig FROM seals WHERE commit_hash = ?`).bind(c.toLowerCase()).first();
  if (!row) return json({ error: 'not_found' }, 404, 0);
  const v = row.verdict_id ? await db.prepare('SELECT id, statement, hash, sig_ml, created_at, anchor_id, leaf_index FROM verdicts WHERE id = ?').bind(row.verdict_id).first() : null;
  const verdict = v && { ...v, alg: pq.ALG.ml, anchor: await anchor.proofOf(env, v.anchor_id, v.leaf_index) };
  const finder = row.finder && { fp: row.finder, reveal_message: pq.revealMessage(row.commit_hash), reveal_sig: row.finder_sig, key: `/v1/finders/${row.finder}` };
  const { finder_sig, ...seal } = row;
  return json({ seal, anchor: await anchor.anchorOf(env, row), verdict, finder, keys: '/v1/pq' }, 200, 0);
}

export async function finder(fp, env, json) {
  const f = await env.DB.prepare('SELECT fp, pk, first_seen FROM finders WHERE fp = ?').bind(fp.toLowerCase()).first();
  if (!f) return json({ error: 'not_found' }, 404, 0);
  const rows = await env.DB.prepare(`SELECT ${PUBLIC} FROM seals WHERE finder = ? ORDER BY sealed_at DESC LIMIT 100`).bind(f.fp).all();
  return json({ finder: { ...f, alg: pq.ALG.ml }, seals: rows.results }, 200, 30);
}

export function keys(env, json) {
  const k = pq.publicKeys(env);
  if (!k) return json({ error: 'not_set', hint: 'post-quantum keys are not set yet' }, 503, 0);
  return json({
    name: 'Auspex post-quantum keys',
    ml_dsa_65: { alg: pq.ALG.ml, public_key: k.ml, signs: 'every verdict (at reveal) and every anchor' },
    slh_dsa_sha2_128s: { alg: pq.ALG.slh, public_key: k.slh, signs: 'every anchor' },
    fingerprint: k.fp,
    fingerprint_rule: 'sha256(ml_dsa_65 public key || slh_dsa public key), also written in every anchor transaction',
    statements: 'UTF-8 text, lines joined by \\n, signed as-is with no context string',
    finder_reveal_message: 'AUSPEX-PQ1 reveal\\ncommit=<commit>',
    verify: 'npm i @noble/post-quantum; ml_dsa65.verify(sig, utf8(statement), pk); slh_dsa_sha2_128s.verify(sig, utf8(statement), pk)',
  }, 200, 300);
}

// Cron: re-check seals that got 'review' because a source did not answer (not 'other', which a person checks).
export async function recheck(env) {
  const db = env.DB;
  const rows = (await db.prepare("SELECT commit_hash, sealed_at, kind, body FROM seals WHERE status = 'review' AND kind != 'other' ORDER BY sealed_at LIMIT 20").all()).results;
  for (const row of rows) {
    const p = JSON.parse(row.body);
    const proof = proofOf(row.kind, String(p.url || ''));
    if (proof.err) continue;
    const v = await check(row.kind, proof, env, row.sealed_at).catch(() => null);
    if (!v || v.status === 'review') continue;
    let first = 0;
    if (v.status === 'true') {
      const earlier = await db.prepare("SELECT COUNT(*) n FROM seals WHERE ref = ? AND status = 'true' AND sealed_at < ?").bind(v.ref, row.sealed_at).first();
      first = earlier.n ? 0 : 1;
    }
    const stmts = [db.prepare('UPDATE seals SET status = ?, ref = ?, first = ?, new_to_auspex = ?, detail = ?, lead_s = ?, commit_at = ?, adds_token = ? WHERE commit_hash = ?').bind(v.status, v.ref, first, await isNew(db, v), v.detail, v.lead_s ?? null, v.commit_at ?? null, v.adds_token ?? null, row.commit_hash)];
    if (first) stmts.push(db.prepare('UPDATE seals SET first = 0 WHERE ref = ? AND commit_hash != ? AND sealed_at > ?').bind(v.ref, row.commit_hash, row.sealed_at));
    await db.batch(stmts);
    await signVerdict(env, row.commit_hash);
    await reward(env, row.commit_hash).catch(() => {});
  }
  // Verdicts that were revealed before the key existed get signed once it does.
  for (const r of (await db.prepare('SELECT commit_hash FROM seals WHERE revealed_at IS NOT NULL AND verdict_id IS NULL LIMIT 50').all()).results) await signVerdict(env, r.commit_hash);
}

// First Find Cup: a race for the first three accounts whose first find is judged true inside the window.
// Same test as the seal reward (qualifies): a first true merge call sealed at least an hour before the merge,
// or a first true registry seal of a commit BitGo made after the cup opened and Auspex had not recorded yet. One place per account. Paid by hand, like rewards.
export const CUP = {
  id: 'first-find-cup-1',
  name: 'First Find Cup, round 1',
  opens: '2026-12-10T00:00:00.000Z',
  closes: '2026-12-31T23:59:59.000Z',
  prizes: [2000000, 1000000, 500000],
  hold_hours: 48,
  kinds: ['merge', 'registry'],
  min_lead_s: 3600,
  claim_days: 7,
};

// A place is paid only after its wallet claims it, which shows that someone still holds the key. The claim is open
// until the cup closes, or for claim_days after the verdict when that is later.
const claimBy = (cup, judgedAt) => [cup.closes, new Date(Date.parse(judgedAt) + cup.claim_days * 86400e3).toISOString()].sort()[1];
const CLAIM_FRESH_MIN = 60;
const claimKey = (cup, commit) => `cupclaim:${cup.id}:${commit}`;
const claimsOf = async (db) => Object.fromEntries((await db.prepare('SELECT k, v FROM meta WHERE k LIKE ?').bind(`cupclaim:${CUP.id}:%`).all().catch(() => ({ results: [] }))).results
  .map((r) => [r.k.split(':').pop(), r.v]));

function owedWithClaim(p, claims, now = new Date().toISOString()) {
  const place = CLAIM_WITH[p.commit_hash];
  if (p.status !== 'pending' || !place || claims[place]) return {};
  return { status: now < CUP.closes ? 'unclaimed' : 'lapsed', note: 'Paid once this wallet claims its First Find Cup place.' };
}

export function cupState(cup, now) {
  if (now < cup.opens) return 'upcoming';
  if (now >= cup.closes) return 'closed';
  return 'open';
}

/** rows: true first seals with judged_at (time of the true verdict) and address, oldest judgment first. */
export function cupPlaces(cup, rows, paid = {}, now = new Date().toISOString(), claims = {}) {
  const places = [];
  const seen = new Set();
  const sorted = [...rows].sort((a, b) => a.judged_at.localeCompare(b.judged_at) || a.sealed_at.localeCompare(b.sealed_at));
  for (const s of sorted) {
    if (places.length >= cup.prizes.length) break;
    if (s.sealed_at < cup.opens || s.sealed_at >= cup.closes || s.judged_at >= cup.closes) continue;
    if (!qualifies({ kinds: cup.kinds, min_lead_s: cup.min_lead_s }, s) || seen.has(s.account_id)) continue;
    seen.add(s.account_id);
    const place = places.length + 1;
    const payable = new Date(Date.parse(s.judged_at) + cup.hold_hours * 3600e3).toISOString();
    places.push({
      place, prize: cup.prizes[place - 1], finder: shortOf(s.address), record: s.record_id ?? null, kind: s.kind, ref: s.ref,
      commit: s.commit_hash, sealed_at: s.sealed_at, judged_at: s.judged_at, payable_at: payable,
      claim_by: claimBy(cup, s.judged_at), claimed_at: claims[s.commit_hash] ?? null,
      status: paid[place] ? 'paid' : !claims[s.commit_hash] ? (now < claimBy(cup, s.judged_at) ? 'unclaimed' : 'lapsed') : now < payable ? 'holding' : 'owed', tx_hash: paid[place] ?? null,
    });
  }
  return places;
}

async function places(env, now) {
  const c = CUP;
  const rows = (await env.DB.prepare(`SELECT s.commit_hash, s.account_id, s.ref, s.kind, s.status, s.first, s.lead_s, s.new_to_auspex, s.sealed_at, s.commit_at, s.adds_token,
      v.created_at AS judged_at, a.address, a.record_id
    FROM seals s JOIN accounts a ON a.id = s.account_id JOIN verdicts v ON v.id = s.verdict_id
    WHERE s.status = 'true' AND s.first = 1 AND s.kind IN ('merge', 'registry') AND s.sealed_at >= ? AND s.sealed_at < ?
    ORDER BY v.created_at LIMIT 200`).bind(c.opens, c.closes).all().catch(() => ({ results: [] }))).results;
  const paid = Object.fromEntries((await env.DB.prepare('SELECT k, v FROM meta WHERE k LIKE ?').bind(`cup:${c.id}:%`).all().catch(() => ({ results: [] }))).results
    .map((r) => [Number(r.k.split(':').pop()), r.v]));
  return { rows, places: cupPlaces(c, rows, paid, now, await claimsOf(env.DB)) };
}

/** POST /v1/me/cup/claim, signed-in session only. The wallet must have signed in within the last hour. */
export async function claim(env, w, json) {
  const db = env.DB, now = new Date().toISOString();
  const { rows, places: list } = await places(env, now);
  const mine = list.find((p) => rows.some((r) => r.commit_hash === p.commit && r.account_id === w.account.id));
  if (!mine) return json({ error: 'no_place', hint: 'This wallet holds no First Find Cup place.' }, 404);
  if (mine.claimed_at || mine.status === 'paid') return json({ place: mine });
  if (mine.status === 'lapsed') return json({ error: 'claim_closed', hint: `The claim closed ${mine.claim_by.slice(0, 16).replace('T', ' ')} UTC.` }, 410);
  const last = await db.prepare('SELECT MAX(created_at) t FROM sessions WHERE account_id = ?').bind(w.account.id).first();
  const since = new Date(Date.now() - CLAIM_FRESH_MIN * 60e3).toISOString();
  if (!last?.t || last.t < since || last.t < mine.judged_at) return json({ error: 'sign_in_again', hint: 'Sign in once more with this wallet, then claim. The signature shows you still hold the key.' }, 401);
  await db.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').bind(claimKey(CUP, mine.commit), now).run();
  return json({ place: (await places(env, now)).places.find((p) => p.commit === mine.commit) });
}

export async function cup(env, json) {
  const c = CUP, now = new Date().toISOString();
  const { places: list } = await places(env, now);
  return json({
    ...c, state: cupState(c, now), total: c.prizes.reduce((a, b) => a + b, 0), token: env.AUSPEX_TOKEN,
    rule: 'Places go to the first three accounts whose first find is judged true inside the window: a merge call sealed at least an hour before the merge, or a registry seal of a commit that is in BitGo\'s master branch, was made after the cup opened, and adds a token Auspex had not recorded yet. One place per account. If an earlier seal of the same record is revealed later, it takes first and the place. A winner claims the place by signing in at https://auspexagent.com/token#cup with the wallet that sealed and pressing Claim, before the cup closes or within 7 days of the verdict, whichever is later; an unclaimed place is not paid and does not move to anyone else. A claimed prize is paid by hand, no sooner than 48 hours after the verdict, with the transaction listed here. Places not won when the cup closes are not paid.',
    rule_changed_at: RULE_FROM, places: list, places_left: c.prizes.length - list.length,
  }, 200, 60);
}
