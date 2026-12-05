// WhatsApp native-integration helpers: client-side pack validation against
// the official WhatsApp sticker rules (see
// ~/workspace/deploy-fix/whatsapp/02-whatsapp-official-contract.md),
// the web -> companion-app handoff links, and the 96x96 tray generator.
//
// Nothing here talks to WhatsApp directly: on Android the website can only
// open OUR companion app (App Link / custom scheme); the app then runs the
// official ContentProvider + ENABLE_STICKER_PACK flow. There is no
// web -> WhatsApp add-pack URL, so every state here is honest about that.

import { loadImage, routeUrl } from "./lib";

/* ------------------------------ constants ------------------------------ */

// Official WhatsApp sticker limits (contract doc §3).
export const WHATSAPP_STICKER_PX = 512;
export const WHATSAPP_STATIC_MAX_BYTES = 100 * 1024; // 100 KB
export const WHATSAPP_ANIMATED_MAX_BYTES = 500 * 1024; // 500 KB
export const WHATSAPP_TRAY_PX = 96;
export const WHATSAPP_TRAY_MAX_BYTES = 50 * 1024; // 50 KB
export const WHATSAPP_MIN_STICKERS = 3;
export const WHATSAPP_MAX_STICKERS = 30;

/** Production site origin — App Links only work for the verified domain,
 *  never for localhost, so the handoff URL is built on this constant. */
export const SITE_ORIGIN = "https://hub.stikora.workers.dev";

/** Companion Android app package (owned by the Android slice). */
export const COMPANION_APP_PACKAGE = "dev.stickerhub.stickers";
export const COMPANION_PLAY_STORE_URL =
  `https://play.google.com/store/apps/details?id=${COMPANION_APP_PACKAGE}`;

/** Direct APK download, served as a Worker asset from ./dist/downloads/
 *  (Phase 2.4). There is no Play listing yet, so the homepage block links
 *  here — never to the Play URL above. Version is the APK's own version. */
export const COMPANION_APK_URL = "/downloads/stickerhub-v1.9.0.apk";
export const COMPANION_APK_VERSION = "1.4.0";

/** Deterministic pack identifier for the companion app's ContentProvider:
 *  `stickerhub-<numeric id>` — stable across renames, unique per pack.
 *  (The DB has no identifier/slug column; the app derives this same value.) */
export function packIdentifier(packId: number): string {
  return `stickerhub-${packId}`;
}

/** Public shareable pack URL (same page the site itself links to). */
export function packPublicUrl(packId: number): string {
  return `${window.location.origin}${routeUrl({ name: "pack", packId })}`;
}

/**
 * Verified App Link the companion app handles via autoVerify:
 * https://hub.stikora.workers.dev/pack/<id>?addToWhatsApp=1
 * If the app is installed, Android opens it instead of the browser; if not,
 * the browser loads this same pack page and the page shows the honest
 * "couldn't open the app" panel (see NativeAddToWhatsAppButton).
 */
export function packAppLinkUrl(packId: number, lang?: "ar" | "en"): string {
  const params = new URLSearchParams();
  params.set("addToWhatsApp", "1");
  if (lang === "ar" || lang === "en") params.set("lang", lang);
  return `${SITE_ORIGIN}/pack/${packId}?${params.toString()}`;
}

/** Custom-scheme fallback, tried only after the App Link: stickerhub://pack/<id>. */
export function packCustomSchemeUrl(packId: number): string {
  return `stickerhub://pack/${packId}`;
}

export type DeviceKind = "android" | "ios" | "desktop";

/** Device detection for the handoff: the native flow only exists on Android. */
export function detectDevice(userAgent: string = navigator.userAgent): DeviceKind {
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  return "desktop";
}

/* --------------------------- pack validation --------------------------- */

export interface WhatsAppStickerInput {
  width: number;
  height: number;
  sizeBytes: number;
  kind: "static" | "animated";
  emoji?: string | null;
}

export type WhatsAppRuleId =
  | "count"
  | "dimensions"
  | "staticSize"
  | "animatedSize"
  | "tray"
  | "mixed"
  | "emoji";

export type WhatsAppRuleStatus = "pass" | "fail" | "info";

export interface WhatsAppRuleResult {
  id: WhatsAppRuleId;
  status: WhatsAppRuleStatus;
  /** Language-neutral detail (counts / sizes), rendered next to the label. */
  detail: string;
}

export interface WhatsAppValidation {
  /** True when every blocking rule passes. The tray rule is "info" and
   *  never blocks readiness: the site stores no 96x96 tray, the companion
   *  app generates it from the cover at import time. */
  ready: boolean;
  rules: WhatsAppRuleResult[];
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Client-side WhatsApp compliance check for one pack. Pure function of the
 * sticker rows the API already returns — no network, no guessing.
 *
 * Live pack 24 (1 sticker, 512x512, 59,430 B, static, no emoji) fails on
 * `count` (1 < 3) and `emoji`, so it correctly reports NOT ready.
 */
export function validatePackForWhatsApp(input: {
  stickers: WhatsAppStickerInput[];
}): WhatsAppValidation {
  const { stickers } = input;
  const count = stickers.length;
  const statics = stickers.filter((s) => s.kind === "static");
  const animated = stickers.filter((s) => s.kind === "animated");
  const badDimensions = stickers.filter(
    (s) => s.width !== WHATSAPP_STICKER_PX || s.height !== WHATSAPP_STICKER_PX,
  );
  const oversizeStatic = statics.filter((s) => s.sizeBytes > WHATSAPP_STATIC_MAX_BYTES);
  const oversizeAnimated = animated.filter((s) => s.sizeBytes > WHATSAPP_ANIMATED_MAX_BYTES);
  const missingEmoji = stickers.filter((s) => !s.emoji || !s.emoji.trim());
  const maxStatic = statics.reduce((m, s) => Math.max(m, s.sizeBytes), 0);
  const maxAnimated = animated.reduce((m, s) => Math.max(m, s.sizeBytes), 0);

  const rules: WhatsAppRuleResult[] = [
    {
      id: "count",
      status: count >= WHATSAPP_MIN_STICKERS && count <= WHATSAPP_MAX_STICKERS ? "pass" : "fail",
      detail: `${count} / ${WHATSAPP_MIN_STICKERS}–${WHATSAPP_MAX_STICKERS}`,
    },
    {
      id: "dimensions",
      status: badDimensions.length === 0 ? "pass" : "fail",
      detail: badDimensions.length === 0 ? `${WHATSAPP_STICKER_PX}×${WHATSAPP_STICKER_PX}` : `${badDimensions.length}/${count}`,
    },
    {
      id: "staticSize",
      status: oversizeStatic.length === 0 ? "pass" : "fail",
      detail: statics.length === 0 ? "0" : `${formatKb(maxStatic)} / 100 KB`,
    },
    {
      id: "animatedSize",
      status: oversizeAnimated.length === 0 ? "pass" : "fail",
      detail: animated.length === 0 ? "0" : `${formatKb(maxAnimated)} / 500 KB`,
    },
    {
      // The site has no 96x96 tray asset (the "tray" is the full-size cover
      // sticker). Flag it as info, never as pass: the companion app
      // generates the real tray from the cover at import time.
      id: "tray",
      status: "info",
      detail: `${WHATSAPP_TRAY_PX}×${WHATSAPP_TRAY_PX} · ≤50 KB`,
    },
    {
      id: "mixed",
      status: statics.length === 0 || animated.length === 0 ? "pass" : "fail",
      detail: animated.length === 0 ? "static" : statics.length === 0 ? "animated" : "mixed",
    },
    {
      id: "emoji",
      status: missingEmoji.length === 0 ? "pass" : "fail",
      detail: missingEmoji.length === 0 ? `${count}/${count}` : `${missingEmoji.length}/${count}`,
    },
  ];

  return { ready: rules.every((r) => r.status !== "fail"), rules };
}

/** Warning ids the Worker returns from adminReviewPack — same vocabulary
 *  as the client rule ids above, so the admin page can reuse the labels. */
export type WhatsAppWarningId = WhatsAppRuleId;

/* --------------------------- tray generation --------------------------- */

/**
 * Generate a real 96x96 tray icon from a pack cover URL: downscale the
 * cover (cover-fit, transparent padding preserved) and export WebP,
 * stepping the quality down until the file fits WhatsApp's 50 KB tray
 * limit. Returns the blob so callers can download it or hand it on.
 *
 * This is a utility only: it does NOT change the stored cover — the site
 * still stores the full-size cover sticker, and the companion app
 * generates its own tray at import time. One call site: the pack page's
 * "Download tray preview" button.
 */
export async function generateTrayImage(
  coverUrl: string,
): Promise<{ blob: Blob; sizeBytes: number; mimeType: string }> {
  const img = await loadImage(coverUrl);
  const canvas = document.createElement("canvas");
  canvas.width = WHATSAPP_TRAY_PX;
  canvas.height = WHATSAPP_TRAY_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const fit = Math.min(
    WHATSAPP_TRAY_PX / img.naturalWidth,
    WHATSAPP_TRAY_PX / img.naturalHeight,
  );
  const w = Math.max(1, Math.round(img.naturalWidth * fit));
  const h = Math.max(1, Math.round(img.naturalHeight * fit));
  ctx.drawImage(img, (WHATSAPP_TRAY_PX - w) / 2, (WHATSAPP_TRAY_PX - h) / 2, w, h);

  const toBlob = (mime: string, quality?: number): Promise<Blob | null> =>
    new Promise((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));

  // WebP first (smallest), stepping quality down until it fits 50 KB.
  for (const quality of [0.92, 0.8, 0.65, 0.5]) {
    const blob = await toBlob("image/webp", quality);
    if (blob && blob.size <= WHATSAPP_TRAY_MAX_BYTES) {
      return { blob, sizeBytes: blob.size, mimeType: "image/webp" };
    }
    if (blob && quality === 0.5) return { blob, sizeBytes: blob.size, mimeType: "image/webp" };
  }
  // WebP unsupported (very old browser): PNG fallback, size unchecked.
  const png = await toBlob("image/png");
  if (!png) throw new Error("tray export failed");
  return { blob: png, sizeBytes: png.size, mimeType: "image/png" };
}
