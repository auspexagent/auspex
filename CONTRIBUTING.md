# Contributing

Issues and pull requests are welcome.

## Set up

```sh
npm ci
npm test               # unit tests, no network and no secrets
npm run db:local       # local D1 with the schema and seed
npm run dev            # wrangler dev; the cron runs with --test-scheduled
```

Signing locally needs `PQ_SEED` in `.dev.vars` (any 64-character hex test value; the file is git-ignored). For the deployed Worker, `node scripts/set-pq-key.mjs` makes a seed in memory and pipes it into `wrangler secret put` without printing it. Without a seed the site and API still work and verdicts are left unsigned.

## Before a pull request

- `npm test` passes, and new behaviour has a test in `test/`.
- Statement formats in `worker/pq.js` do not change silently: an old signature must still verify against its stored statement. A new format gets a new prefix.
- The Merkle rules (sorted pairs, odd node moves up) stay the same in `worker/merkle.js`, `scripts/verify-pq.mjs` and `public/quantum.js`.
- No secrets, keys or wallet files in commits.

## How changes land

The maintainers work in a private workspace and push through the `auspex-bot` GitHub App, so the history shows one author. A change is pushed only after `npm test` passes; CI runs the same tests again on every push. Each release is listed in [CHANGELOG.md](CHANGELOG.md). Pull requests from anyone go through the same checks.

## Reporting a wrong sign

Open an issue with the "Wrong or missing sign" template and the public link that shows the record. Security problems go through [SECURITY.md](SECURITY.md), not issues.
