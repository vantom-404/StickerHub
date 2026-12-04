# assetlinks.json — App Links verification for the StickerHub companion app

**STATUS (v24, 2026-12-02): DEBUG fingerprint live; release fingerprint still pending.**

The `sha256_cert_fingerprints` entry in `assetlinks.json` now carries the
real **debug** keystore fingerprint
(`47:35:BD:43:01:9A:09:E8:30:01:58:74:7C:DC:A6:21:19:5E:79:6E:12:E3:27:42:8B:CD:B2:14:2C:01:CA:92`,
keytool-verified during the APK build). App Links verify for debug builds
only. The **release** signing-certificate fingerprint must still be
confirmed separately and added (as a second entry in the same array) before
any release build ships — a debug-only fingerprint does NOT verify the
release app.

Serving: the Worker treats `/.well-known/` as a static-asset path
(`isStaticAssetPath` in `worker/src/index.ts`, v24.1 fix — the WA track
uploaded the file but the Worker routed it to the SPA 404 before this fix).
After deploy, verify live: `GET
https://hub.stikora.workers.dev/.well-known/assetlinks.json` must return
this file with `Content-Type: application/json`, and the Android slice
must confirm the app intercepts
`https://hub.stikora.workers.dev/pack/24?addToWhatsApp=1`.

Notes:

- `package_name` is `dev.stickerhub.stickers` (the companion app's package,
  per the website-integration task spec).
- The file must be served from the site root at
  `/.well-known/assetlinks.json` — Vite copies `client/public/` verbatim
  into `dist/`, so the build must be checked to include
  `dist/.well-known/assetlinks.json`. The verification slice owns that check.
- `relation` covers both `handle_all_urls` (App Links for `/pack/*`) and
  `use_as_origin` (the app may act as this origin).
