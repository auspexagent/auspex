# OffRouter client, vendored unchanged

Copied byte for byte from OffRouter's public assets on 8 December 2026 (UTC), because those assets
send no CORS headers and can't be imported from offrouter.org by another site.

| File | Source | SHA-256 |
|---|---|---|
| e2ee.js | https://offrouter.org/assets/e2ee/e2ee.js | 00ea0baaef61872723eddb27ed8857f0b5f0b3aa585e27ccaa390a4e77938421 |
| verify.js | https://offrouter.org/assets/verify/verify.js | 5eb9a164779aa514d2777014de27dc7dbcfab0168bf2712170a713e60bccfc1c |

Check them: `curl -s https://offrouter.org/assets/e2ee/e2ee.js | shasum -a 256` and compare.
Licences of bundled libraries are kept in the files' own comments.
