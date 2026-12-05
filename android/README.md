# StickerHub Stickers — Android companion app

> Canonical Android project: `~/workspace/stickerhub-cloudflare/android/` (v1.9.0, versionCode 10 — music-player charcoal theme restyle, per the user's reference images; dark theme forced, same as the website). The stale v1.0.0 snapshot that used to live at `~/workspace/stickerhub-whatsapp/android/` was removed in Phase 2.6 (2026-12-03) — do not build, edit, or judge the app from any other tree.

Companion app for [StickerHub](https://hub.stikora.workers.dev) that adds a
StickerHub pack to WhatsApp using the **official** WhatsApp/stickers
integration: a `ContentProvider` WhatsApp queries for pack metadata,
sticker lists and sticker bytes, plus the
`com.whatsapp.intent.action.ENABLE_STICKER_PACK` intent. There is no share
intent and no URL scheme to WhatsApp — see the contract doc
`~/workspace/deploy-fix/whatsapp/02-whatsapp-official-contract.md`
(checklist §8, implemented in full; see "Contract checklist" below).

## ⚠️ App-name deviation (mandatory, read first)

The original spec asked for the app name **"StickerHub – WhatsApp
Stickers"**. That name **violates WhatsApp's brand guidelines**
(contract doc §7): *"Do NOT use 'WhatsApp' in the app name or Play Store
listing name."* The app label is therefore:

- **App label / Play-listing name: "StickerHub Stickers"**
- WhatsApp is mentioned only in the **description / store listing**
  (with the keyword **`WAStickerApps`**, which WhatsApp uses to surface
  the app in its own sticker-app search) and in in-app copy such as the
  "Add to WhatsApp" button.

Do not "fix" the name back — the Play listing would violate the brand
guidelines.

## What the app does

1. Opens a pack from a deep link
   (`https://hub.stikora.workers.dev/pack/<id>` App Link, or
   `stickerhub://pack/<id>` fallback) or from a pack ID typed in the app.
2. Fetches the pack anonymously from the public Worker API
   (`POST https://hub.stikora.workers.dev/api/getPack`,
   body `{"action":"getPack","args":{"packId":<id>}}` — no auth, no API
   key, **no Supabase keys of any kind**; see `api/StickerHubApi.kt`).
3. Downloads the sticker files from their public Supabase Storage URLs
   into an app-private disk cache (`PackCache`) and **generates the
   96×96 tray** by downscaling the pack cover — the site has no 96×96
   tray (01-analysis.md §2.4).
4. Validates the pack against WhatsApp's official rules
   (`validation/PackValidator.kt`) and shows a per-rule error list.
   Invalid packs are rejected, never silently "fixed" (a 1-sticker pack
   such as live pack 24 is rejected with "needs at least 3 stickers").
5. Serves the pack to WhatsApp through `StickerContentProvider`
   (exact contract URIs/columns) and fires the official add-pack intent.
6. Verifies the result by re-querying WhatsApp's whitelist provider —
   there is no success callback, so success is never assumed.
7. Photo to Sticker (v1.7.0): a green card on the home screen opens
   `PhotoMakerActivity` — pick a photo (gallery/camera) → crop it
   square with the existing crop tool → optional local chroma-key
   background removal (keep-original fallback) → save as a 512×512
   static WebP (≤ 100 KB) into the local "My Photo Stickers" pack
   (`data/LocalPackStore.kt`, same `PackCache` layout the provider
   already serves) → add to WhatsApp with one tap once the pack holds
   3+ stickers (WhatsApp's minimum; the button stays disabled with a
   counter until then). Dark theme is forced app-wide (v1.7.0):
   the default palette is dark and every activity sets
   `MODE_NIGHT_YES` — the app can never render the old white
   background again, whatever the system mode. v1.9.0 restyled that
   dark theme to the music-player charcoal design the user sent as
   reference (charcoal #23282C background, large radii, soft
   elevation, circular buttons, green #25D366 accent, pill primary
   buttons, numbered sticker rows).

## Architecture

```
app/src/main/java/dev/stickerhub/stickers/
├── MainActivity.kt            Single activity: pack entry, preview,
│                              validation state, add flow, result handling
├── StickerContentProvider.kt  Official ContentProvider contract
│                              (/metadata, /metadata/<id>, /stickers/<id>,
│                               /stickers_asset/<id>/<file>)
├── api/
│   ├── StickerHubApi.kt       HttpURLConnection + org.json client for
│   │                          POST /api/getPack (+ optional
│   │                          recordDownload telemetry, best-effort)
│   └── Models.kt              Pack / StickerItem (from worker shapes.ts)
├── data/
│   ├── PackCache.kt           Disk cache (per-pack dir, URL revalidation,
│   │                          image_data_version = SHA-256 of content)
│   └── TrayGenerator.kt       Cover → 96×96 PNG tray
├── validation/
│   ├── PackValidator.kt       Port of StickerPackValidator (all limits)
│   └── WebPInfo.kt            Minimal RIFF/WebP parser (animated?
│                              frame durations) — no Fresco
├── whatsapp/
│   ├── WhitelistCheck.kt      Install detection + is_whitelisted query
│   └── AddToWhatsApp.kt       ENABLE_STICKER_PACK intent launch rules
└── ui/
    └── StickerAdapter.kt      Sticker grid (BitmapFactory / ImageDecoder)
```

Package: `dev.stickerhub.stickers`.
ContentProvider authority: `dev.stickerhub.stickers.stickercontentprovider`
(derived from the package name, as the contract requires).

### UI choice: Views, not Compose

The UI is a single activity with XML layouts + RecyclerView. Compose
would add the Compose compiler plugin and a large dependency surface
for one simple screen; Views keep the build minimal, the dependency
list AndroidX-only, and the verification build as easy as possible.
Layouts are RTL-aware (`supportsRtl=true`, start/end constraints);
strings exist in `values/` (English) and `values-ar/` (Arabic).

### Image-decoding choice: no third-party image libraries

The official sample uses Fresco (`WebPImage`) for WebP parsing and
validation. This app deliberately avoids Fresco (and Glide/Coil):

- **Static WebP:** `BitmapFactory` (platform).
- **Animated WebP preview (API 28+):** `ImageDecoder` →
  `AnimatedImageDrawable`, so the grid preview animates. On API 21–27
  `ImageDecoder` does not exist, so `BitmapFactory` decodes the first
  frame as a still — the sticker is still fully valid for WhatsApp;
  only the in-app preview is a still frame.
- **Animated detection / frame durations:** `WebPInfo.kt` parses the
  RIFF chunks directly (`ANIM`/`ANMF`), instead of pulling in a WebP
  library for one check.

### Networking / JSON choice: no third-party libraries either

`HttpURLConnection` + `org.json` (both platform APIs). The app has
**zero non-AndroidX dependencies**, no paid dependencies, and no
secrets: the only remote endpoint is the public Worker API, called
anonymously. (A native app is not subject to CORS; the Worker's origin
allowlist only matters for browser clients.)

### Validation rules enforced (contract §3)

512×512 WebP; static ≤ 100 KB; animated ≤ 500 KB; tray 96×96 ≤ 50 KB;
3–30 stickers; never mixed static + animated; name/publisher/identifier
≤ 128 chars; identifier charset `[\w\-.,'\s]+`, no `..`; 1–3 emoji per
sticker; accessibility text ≤ 125 (static) / 255 (animated) chars;
animated frames ≥ 8 ms, total ≤ 10 s; no empty/missing files.

Two deliberate judgement calls, both documented in code:

- **Empty emoji → default "😀" with an explicit warning**, not an
  error. This mirrors the website ZIP manifest (`client/src/lib.tsx`),
  which substitutes "😀" when the server emoji is empty. More than 3
  emoji is still an error. Counts, dimensions and sizes are never
  adjusted.
- **Transparency is a warning, not an error.** The official README
  requires a transparent background, but the sample validator does not
  enforce it programmatically; the app flags opaque stickers honestly
  without blocking packs the sample itself would pass.

### Pack identifier

The backend has **no identifier/slug column** (01-analysis.md §6 rule
8). The app derives the identifier deterministically as
`stickerhub-<packId>` — stable across renames (unlike the website ZIP
manifest's name-derived slug), unique per pack, charset-valid. WhatsApp
keys packs by (authority, identifier); this identifier must never be
reused for a different pack.

### `image_data_version`

Deterministic SHA-256 (first 16 hex chars) of the pack's sticker URLs
+ sizes + tray URL. It changes exactly when the content changes, which
is how WhatsApp learns to refresh. Never empty. (`avoid_cache` is
deprecated and ignored by WhatsApp since 2.25.9.78 — always 0.)

## Build + install

Prerequisites: JDK 17, Android SDK with command-line tools
(`ANDROID_HOME` set, `platforms;android-36` + `build-tools;34.0.0`
installed). The Gradle wrapper (Gradle 8.7, AGP 8.5.2) is included.

```sh
cd ~/workspace/stickerhub-cloudflare/android
./gradlew assembleDebug          # debug APK
./gradlew installDebug           # install on a connected device/emulator
adb shell am start -n dev.stickerhub.stickers/.MainActivity
```

SDK levels: `minSdk 21`, `targetSdk 36`, `compileSdk 36`.
Justification: Google Play requires targetSdk 36+ for new apps and
updates (since 2026-08-31); the official sample's targetSdk 30 is
outdated and was not copied. Phase 3.5 bumped targetSdk/compileSdk
34 → 36 (v1.6.0).
`minSdk 21` keeps the app installable on old devices while
`ImageDecoder` (API 28+) is used only when available, with a
`BitmapFactory` fallback.

## Deep-link tests

```sh
# App Link (needs the app installed; autoVerify completes only once the
# website serves assetlinks.json — until then Android may show a chooser)
adb shell am start -a android.intent.action.VIEW \
  -d "https://hub.stikora.workers.dev/pack/24"

# Fallback custom scheme
adb shell am start -a android.intent.action.VIEW \
  -d "stickerhub://pack/24"

# Direct launch (then type the pack ID)
adb shell am start -n dev.stickerhub.stickers/.MainActivity
```

Expected result for pack 24 today: the pack loads (1 sticker,
512×512, 59,430 B) and is **rejected** with "needs at least 3
stickers" — that is the correct behaviour, not a bug. Pack 24 needs
2+ more compliant stickers before it can be added to WhatsApp.

## Signing

- **Debug:** the Android Gradle Plugin generates a debug keystore
  automatically on first debug build. Its SHA-256 fingerprint is
  written to `~/workspace/deploy-fix/whatsapp/debug-sha256.txt`
  (one line) for the website slice's `assetlinks.json`.
- **Release:** NO release keystore exists in this repo and none was
  created. Before the release build that enables App Links, create a
  release keystore, keep it (and its passwords) out of the repo and out
  of chat, and confirm its SHA-256 fingerprint is the one published in
  `assetlinks.json`. A fingerprint mismatch silently breaks App Link
  verification (links fall back to the browser/chooser).

## Known limitations

- **No on-device WhatsApp test is possible in this VM** (no Android
  device/emulator, no WhatsApp). The end-to-end add flow
  (intent → WhatsApp confirmation → whitelist verification) needs a
  real phone with WhatsApp installed. The verification slice must do
  the build + on-device test.
- **Build not verified in this VM** — no Android SDK / Java here at
  slice time (see `~/workspace/deploy-fix/whatsapp/03-android-log.md`
  for the exact status). The code is complete but uncompiled.
- The tray is generated from the cover by downscaling; if the cover is
  a detailed photo the 96×96 tray will be small but recognisable —
  there is no server-side tray to use instead.
- The launcher icon is a simple placeholder (green rounded square);
  replace it with the final brand artwork (white cat with gold crown)
  before the Play release.
- Only one pack is fetched at a time; the app has no pack-discovery
  list (the website is the discovery surface). The provider's
  `/metadata` query returns every pack cached on the device.
- Audio is intentionally excluded: WhatsApp sticker packs carry no
  sound (the platform's audio files are separate; sound stickers are
  created inside WhatsApp's own editor from video).
- `recordDownload` telemetry (kind `whatsapp_add`) is sent only after
  a whitelist-verified add, best-effort, and never blocks the flow.

## Contract checklist (contract doc §8)

1. ✅ Real applicationId `dev.stickerhub.stickers`, authority
   `<applicationId>.stickercontentprovider` as `BuildConfig` field.
2. ✅ Provider declared `exported="true"`, `enabled="true"`,
   `readPermission="com.whatsapp.sticker.READ"`.
3. ✅ `<queries>` for `com.whatsapp` + `com.whatsapp.w4b`.
4. ✅ 4 provider URIs exact; unknown URIs throw; insert/update/delete
   refuse.
5. ✅ Exact 13 metadata columns + 3 sticker columns; emoji
   comma-joined; flags as short 0/1.
6. ✅ `openAssetFile()` returns `AssetFileDescriptor`; only files
   belonging to the pack; 3 path segments.
7. ✅ Local pack cache; WhatsApp never fetches from the network.
8. ✅ Full validator port (see rules above).
9. ✅ Intent fired exactly as specified, requestCode 200,
   `ActivityNotFoundException` handled.
10. ✅ Install + whitelist pre-check; chooser / setPackage / already-added.
11. ✅ `onActivityResult`: validation_error → rejected; cancelled +
    no data → not added; anything else → re-query whitelist.
12. ✅ One pack at a time, explicit user tap; no bulk add.
13. ✅ `image_data_version` maintained (content hash, bumped on change).
14. ✅ `noCompress "webp"` (`androidResources.noCompress`).
15. ✅ Play Store link set; listing name has no "WhatsApp"; keyword
    `WAStickerApps` goes in the store description (not in the app).
16. ✅ Web handoff is the app's own deep link / App Link; the website
    never links directly into WhatsApp.
