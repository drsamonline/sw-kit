# sw-kit — the service worker and the offline page, generated

<!-- visual:start -->
<p align="center">
  <img src="assets/readme/card.svg" alt="sw-kit: Offline-first, open source - no account, no telemetry." width="100%">
</p>
<!-- visual:end -->

<p>
<img alt="tests: 60 passing" src="docs/assets/badge-tests.svg">
<img alt="licence: PolyForm NC 1.0.0" src="docs/assets/badge-licence.svg">
<img alt="offline: no network" src="docs/assets/badge-offline.svg">
<img alt="deps: 0 runtime" src="docs/assets/badge-deps.svg">
</p>

The two files every app in this fleet hand-writes are `sw.js` and `404.html` — measured 2026-12-14:
`sw.js` in 100 repositories in 113 distinct builds, `404.html` in 121 in 118. The handler set is the same
everywhere; the only part that should differ is the list of files to cache, and that is the part nobody
generates, so it is the part that goes stale.

The copies carry a comment asking a human to bump `CACHE_VERSION` and `ASSET_VERSION` together. Here
the cache name is **derived from the precache list itself**, so a file added, removed or renamed changes
it and there is nothing to remember.

## Use it

```js
var SW = require("./sw-kit.js");

SW.write({ root: ".", name: "my-app", assetVersion: "1.2.0" });  // sw.js + 404.html

var check = SW.check({ root: "." });
if (!check.ok) {
  console.error(check.reason, check.stale, check.missing, check.extra);
  process.exit(1);
}
```

## API

| Call | What it does |
|---|---|
| `SW.precache({ root, maxBytes, exclude })` | the shell as two lists: `required`, and `optional` (files over `maxBytes`) |
| `SW.cacheVersion(list, assetVersion)` | the cache name, derived from the list — not remembered |
| `SW.write({ root, name, assetVersion })` | writes `sw.js` and `404.html` |
| `SW.check({ root })` | a stale cache name, a file the worker does not cache, an entry with no file behind it |
| `SW.offlinePage({ title, message })` | a standalone offline page: no script, no stylesheet, no font, no network |

## The generated worker

Versioned cache · precache fetched with `cache: "reload"`, where one missing file never aborts the
install · old caches deleted on activate, then `clients.claim()` · `GET` and same-origin only ·
network-first navigations with a four-step fallback chain, ending in a `503` that says the page is not
cached yet · cache-first with the network behind it for everything else.

## Tests

`node test-node.js` — 60 assertions, including the generated worker run inside a `vm` sandbox with a fake Cache API, so the install handler is proved to precache every file it lists. No install, no browser.

## Licence

PolyForm Noncommercial 1.0.0. The full text, with the Required Notice line, is in [`LICENSE`](LICENSE).
Commercial use needs a separate licence: ask.

## Security and privacy

[`SECURITY.md`](SECURITY.md) says how to report a vulnerability privately. [`PRIVACY.md`](PRIVACY.md)
says what the library collects: nothing, and it makes no network request.

## Files

```
sw-kit.js        the whole kit — one file, zero runtime dependencies
test-node.js    this repository's suite
test-kit.js     the runner the suite reports into, vendored from drsamonline/test-kit at v1.0.0
docs/           the landing page and the badges
VERSION         the version this file describes
```