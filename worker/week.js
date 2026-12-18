// Listing watch: one UTC week (ISO, Monday to Monday) of the signs on the way to an app listing, read from the
// same tables as /v1/signs. A sign is a public record, not a prediction.

// The steps a token passes on its way to the app, in the order the page shows them.
export const PATH = ['proposed', 'registry', 'ofc', 'oracle', 'trading_contract', 'listing'];
// Shown below the path: they say something about a token already on record, not about a new one.
export const AROUND = ['contract', 'check'];
// Counted only: HoodLock records are many and rarely about a listing.
export const COUNTED = ['lock'];

const DAY = 86400e3;
const WEEK_RE = /^(\d{4})-W(\d{2})$/;

// Monday 00:00 UTC of the week that holds `d`.
const mondayOf = (d) => {
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY);
};

// ISO week label, e.g. 2026-W51. The ISO year is the year of that week's Thursday.
export function isoWeek(d) {
  const thu = new Date(mondayOf(d).getTime() + 3 * DAY);
  const y = thu.getUTCFullYear();
  const w = 1 + Math.round((thu - mondayOf(new Date(Date.UTC(y, 0, 4)))) / (7 * DAY));
  return `${y}-W${String(w).padStart(2, '0')}`;
}

// The week asked for (YYYY-Www) or the one running now. null for a label that is not a real ISO week.
export function weekRange(label, now = new Date()) {
  let from;
  if (label) {
    const m = WEEK_RE.exec(label);
    if (!m) return null;
    from = new Date(mondayOf(new Date(Date.UTC(Number(m[1]), 0, 4))).getTime() + (Number(m[2]) - 1) * 7 * DAY);
    if (isoWeek(from) !== label) return null;
  } else {
    from = mondayOf(now);
  }
  const to = new Date(from.getTime() + 7 * DAY);
  return {
    week: isoWeek(from),
    from: from.toISOString(),
    to: to.toISOString(),
    running: now >= from && now < to,
    prev: isoWeek(new Date(from.getTime() - 7 * DAY)),
    next: to <= now ? isoWeek(to) : null,
  };
}

// Pull requests count for the week they were opened or merged in, and only when they touch Robinhood Chain tokens.
const prInWeek = (p, from, to) => (p.created_at >= from && p.created_at < to) || (p.merged_at && p.merged_at >= from && p.merged_at < to);

// One plain sentence a person can read aloud; it names counts, never a price or a call.
export function sentence(r) {
  const n = r.counts;
  const parts = [];
  const add = (k, one, many) => { if (n[k]) parts.push(`${n[k]} ${n[k] === 1 ? one : many}`); };
  add('proposed', 'BitGo pull request', 'BitGo pull requests');
  add('registry', 'token added to the custody registry', 'tokens added to the custody registry');
  add('ofc', 'OFC list entry', 'OFC list entries');
  add('oracle', 'new Chainlink feed', 'new Chainlink feeds');
  add('trading_contract', 'first transfer into the trading contract', 'first transfers into the trading contract');
  add('listing', 'app listing', 'app listings');
  const pace = r.running ? 'So far this week' : 'That week';
  if (!parts.length) return `${pace}, nothing new on the listing path.`;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `${pace} on the listing path: ${list}.`;
}

export function build(range, { rows, prs, locks = 0 }, gaps) {
  const counts = Object.fromEntries([...PATH, ...AROUND, ...COUNTED].map((k) => [k, 0]));
  for (const s of rows) if (s.kind in counts && !COUNTED.includes(s.kind)) counts[s.kind] += 1;
  counts.lock = locks;
  const pick = (kinds) => rows.filter((s) => kinds.includes(s.kind)).map((s) => ({ ...s }));
  const pull_requests = prs.filter((p) => prInWeek(p, range.from, range.to)).map((p) => ({
    pr: p.pr, title: p.title, url: p.url, state: p.state, created_at: p.created_at, merged_at: p.merged_at,
    symbols: JSON.parse(p.keys || '[]').map((k) => k.slice(8).toUpperCase()),
  }));
  const out = {
    ...range,
    counts,
    path: pick(PATH),
    around: pick(AROUND),
    locks: { count: counts.lock, link: 'https://auspexagent.com/?feed=lock#signs' },
    pull_requests,
    open_pull_requests: prs.filter((p) => p.state === 'open').length,
    gaps,
    note: 'Public records only. A sign is a public record, not a prediction.',
  };
  out.quiet = PATH.every((k) => counts[k] === 0);
  out.summary = sentence(out);
  return out;
}

export async function load(db, signSelect, range) {
  const kinds = [...PATH, ...AROUND];
  const [rows, prs, locks, poll] = await Promise.all([
    db.prepare(`${signSelect} WHERE s.baseline = 0 AND s.at >= ? AND s.at < ? AND s.kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY s.at ASC, s.id ASC LIMIT 500`)
      .bind(range.from, range.to, ...kinds).all(),
    db.prepare("SELECT pr, title, url, state, created_at, merged_at, keys FROM proposals WHERE keys != '[]' ORDER BY created_at DESC LIMIT 200").all(),
    db.prepare("SELECT COUNT(*) AS n FROM signs WHERE baseline = 0 AND kind = 'lock' AND at >= ? AND at < ?").bind(range.from, range.to).first(),
    db.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first(),
  ]);
  return { rows: rows.results, prs: prs.results, locks: locks?.n ?? 0, read_at: poll?.v ?? null };
}
