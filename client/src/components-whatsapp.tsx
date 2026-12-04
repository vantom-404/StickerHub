// WhatsApp native-integration UI: the companion-app "Add to WhatsApp"
// button (App Link -> custom scheme -> honest install prompt), the
// client-side "WhatsApp-ready" badge, the pack share card, and the honest
// single-sticker share button.
//
// Honesty rules enforced here (contract doc §5, §8):
// - The website can never add a pack to WhatsApp by itself. The button only
//   opens OUR companion app; the app does the official add flow. No fake
//   "added successfully" state exists anywhere in this file.
// - A single sticker shared through the system share sheet is an IMAGE in a
//   chat, never a sticker in the recipient's sticker collection — the note
//   next to the button says so.
// - Web cannot detect whether WhatsApp is installed; that check happens
//   inside the companion app, and the copy says exactly that.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check, ChevronDown, ChevronUp, Copy, Download, Info, Link2,
  Share2, Smartphone, X,
} from "lucide-react";
import type { PackSummary, StickerItem } from "./api";
import {
  downloadBlob, fetchFile, shareFiles, useApp, type Sticker,
} from "./lib";
import { SafeImg } from "./components";
import {
  COMPANION_PLAY_STORE_URL, detectDevice, generateTrayImage,
  packAppLinkUrl, packCustomSchemeUrl, packPublicUrl,
  validatePackForWhatsApp, type WhatsAppRuleId,
} from "./whatsappValidation";

function ruleLabel(t: ReturnType<typeof useApp>["t"], id: WhatsAppRuleId): string {
  switch (id) {
    case "count": return t.waRuleCount;
    case "dimensions": return t.waRuleDimensions;
    case "staticSize": return t.waRuleStaticSize;
    case "animatedSize": return t.waRuleAnimatedSize;
    case "tray": return t.waRuleTray;
    case "mixed": return t.waRuleMixed;
    case "emoji": return t.waRuleEmoji;
  }
}

/* ----------------------- native "Add to WhatsApp" ----------------------- */

type NativePanel = "none" | "opening" | "notInstalled" | "desktop" | "ios" | "invalid";

export function NativeAddToWhatsAppButton({
  packId,
  stickerCount,
  initialArrived = false,
  onUseImporter,
  compact = false,
}: {
  packId: number;
  /** Unknown (e.g. lightbox) → no gating; 0 → the invalid-pack panel. */
  stickerCount?: number;
  /** True when this page was reached via ?addToWhatsApp=1: the browser
   *  loaded the App Link URL, which means the companion app did NOT
   *  intercept it — so the honest starting state is the not-installed
   *  panel (Android) / device panel (desktop/iOS). */
  initialArrived?: boolean;
  onUseImporter?: () => void;
  compact?: boolean;
}) {
  const { t, lang, toast } = useApp();
  const device = useMemo(() => detectDevice(), []);
  const [panel, setPanel] = useState<NativePanel>(() => {
    if (!initialArrived) return "none";
    if (device === "android") return "notInstalled";
    if (device === "ios") return "ios";
    return "desktop";
  });
  const timers = useRef<number[]>([]);

  useEffect(() => () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }, []);

  // If the app opens, the tab loses visibility — cancel the fallback chain
  // so the install prompt never appears over a successful handoff.
  useEffect(() => {
    if (panel !== "opening") return;
    const onHide = () => {
      if (document.visibilityState !== "visible") {
        timers.current.forEach((id) => window.clearTimeout(id));
        timers.current = [];
        setPanel("none");
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [panel]);

  const openNative = () => {
    if (device === "ios") {
      setPanel("ios");
      return;
    }
    if (device === "desktop") {
      setPanel("desktop");
      return;
    }
    if (stickerCount === 0) {
      setPanel("invalid");
      return;
    }
    // Android: step 1 — the verified App Link. If the companion app is
    // installed, Android opens it and this tab goes hidden; if not, the
    // browser loads the same pack page with ?addToWhatsApp=1 and the page
    // re-opens in the not-installed state (initialArrived above).
    setPanel("opening");
    window.location.assign(packAppLinkUrl(packId, lang));
    timers.current.push(window.setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      // Step 2 — custom scheme via a hidden iframe (fails silently when
      // no app handles it, unlike a top-level navigation to an unknown
      // scheme, which can show a browser error page).
      const frame = document.createElement("iframe");
      frame.style.display = "none";
      frame.src = packCustomSchemeUrl(packId);
      document.body.appendChild(frame);
      timers.current.push(window.setTimeout(() => {
        frame.remove();
        // Step 3 — still here and visible: the app did not take the link.
        if (document.visibilityState === "visible") setPanel("notInstalled");
      }, 1500));
    }, 2000));
  };

  const copyLink = () => {
    void navigator.clipboard
      ?.writeText(packPublicUrl(packId))
      .then(() => toast(t.linkCopied))
      .catch(() => undefined);
  };

  return (
    <div className={compact ? "w-full" : ""}>
      <button
        type="button"
        className={`btn-primary flex items-center gap-2 rounded-full text-sm ${compact ? "w-full justify-center px-4 py-2" : "px-5 py-2.5"}`}
        onClick={openNative}
      >
        <Smartphone size={16} /> {panel === "opening" ? t.waOpeningApp : t.nativeAddToWhatsApp}
      </button>
      {panel !== "none" && (
        <div className="glass-soft fade-up mt-2 rounded-2xl p-3 text-start">
          {panel === "opening" && (
            <p className="text-sm font-bold text-[#CBD5E1]">{t.waOpeningApp}</p>
          )}
          {panel === "notInstalled" && (
            <>
              <p className="text-sm font-extrabold">{t.waAppNotInstalledTitle}</p>
              <p className="mt-1 text-sm leading-relaxed text-[#CBD5E1]">{t.waAppNotInstalledText}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href={COMPANION_PLAY_STORE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-primary flex items-center gap-1.5 rounded-full px-4 py-2 text-sm"
                >
                  <Download size={15} /> {t.waGetApp}
                </a>
                {onUseImporter && (
                  <button
                    type="button"
                    className="glass-soft rounded-full px-4 py-2 text-sm font-bold"
                    onClick={() => {
                      setPanel("none");
                      onUseImporter();
                    }}
                  >
                    {t.waUseImporterRoute}
                  </button>
                )}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">{t.waAppNotPublishedNote}</p>
            </>
          )}
          {panel === "desktop" && (
            <>
              <p className="text-sm font-extrabold">{t.waDesktopTitle}</p>
              <p className="mt-1 text-sm leading-relaxed text-[#CBD5E1]">{t.waDesktopText}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="glass-soft flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold" onClick={copyLink}>
                  <Link2 size={15} /> {t.waCopyPackLink}
                </button>
                {onUseImporter && (
                  <button
                    type="button"
                    className="glass-soft rounded-full px-4 py-2 text-sm font-bold"
                    onClick={() => {
                      setPanel("none");
                      onUseImporter();
                    }}
                  >
                    {t.waUseImporterRoute}
                  </button>
                )}
              </div>
            </>
          )}
          {panel === "ios" && (
            <>
              <p className="text-sm font-extrabold">{t.waIosTitle}</p>
              <p className="mt-1 text-sm leading-relaxed text-[#CBD5E1]">{t.waIosText}</p>
            </>
          )}
          {panel === "invalid" && (
            <p className="text-sm leading-relaxed text-[#CBD5E1]">{t.waInvalidPack}</p>
          )}
          {(panel === "notInstalled" || panel === "opening") && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--dim)]">
              <Info size={13} className="mt-0.5 shrink-0" /> {t.waCheckedInApp}
            </p>
          )}
          <button
            type="button"
            aria-label={t.cancel}
            className="mt-2 flex items-center gap-1 text-xs font-bold text-[var(--dim)]"
            onClick={() => setPanel("none")}
          >
            <X size={13} /> {t.cancel}
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------- WhatsApp-ready badge ------------------------- */

export function WhatsAppReadyBadge({
  pack,
  stickers,
}: {
  pack: PackSummary;
  stickers: StickerItem[];
}) {
  const { t, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [trayBusy, setTrayBusy] = useState(false);
  const result = useMemo(() => validatePackForWhatsApp({ stickers }), [stickers]);
  const cover = pack.coverUrl ?? pack.previewUrls[0];

  const downloadTray = async () => {
    if (!cover || trayBusy) return;
    setTrayBusy(true);
    try {
      const { blob } = await generateTrayImage(cover);
      downloadBlob(blob, `${pack.name.replace(/\s+/g, "-")}-tray-96x96.webp`);
      toast(t.waTrayReady);
    } catch {
      toast(t.waTrayFailed, "err");
    } finally {
      setTrayBusy(false);
    }
  };

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-black ${
            result.ready ? "bg-[#25D366]/20 text-[#25D366]" : "bg-[#FFC531]/20 text-[#FFC531]"
          }`}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {result.ready ? <Check size={14} /> : <Info size={14} />}
          {result.ready ? t.waReady : t.waNeedsWork}
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
        {cover && (
          <button
            type="button"
            className="glass-soft flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold"
            disabled={trayBusy}
            onClick={() => void downloadTray()}
          >
            <Download size={13} /> {trayBusy ? t.processing : t.waDownloadTray}
          </button>
        )}
      </div>
      {open && (
        <div className="glass-soft fade-up mt-2 rounded-2xl p-3">
          <ul className="flex flex-col gap-1.5">
            {result.rules.map((r) => (
              <li key={r.id} className="flex flex-col gap-0.5 text-sm">
                <span className="flex items-start gap-2">
                  {r.status === "pass" ? (
                    <Check size={15} className="mt-0.5 shrink-0 text-[#25D366]" />
                  ) : r.status === "fail" ? (
                    <X size={15} className="mt-0.5 shrink-0 text-[#f87171]" />
                  ) : (
                    <Info size={15} className="mt-0.5 shrink-0 text-[#FFC531]" />
                  )}
                  <span className={r.status === "fail" ? "font-bold text-[#f87171]" : ""}>
                    {ruleLabel(t, r.id)}
                  </span>
                  <span className="ms-auto shrink-0 text-xs font-bold text-[var(--dim)]" dir="ltr">{r.detail}</span>
                </span>
                {r.id === "tray" && (
                  <span className="ps-6 text-[11px] leading-relaxed text-[var(--dim)]">{t.waTrayGeneratedNote}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ share pack ------------------------------ */

/** Preview card for a pack's public share URL: name, cover, sticker count,
 *  author + copy-link. Usable on the pack page, in pack lists (via the
 *  PackCard share button) and in the preview modal. */
export function PackShareCard({ pack }: { pack: PackSummary }) {
  const { t, toast, lang } = useApp();
  const url = packPublicUrl(pack.id);
  const cover = pack.coverUrl ?? pack.previewUrls[0];
  return (
    <div className="glass-soft mt-4 flex flex-col gap-3 rounded-3xl p-4 sm:flex-row sm:items-center">
      <div className="checker relative aspect-square w-20 shrink-0 overflow-hidden rounded-2xl border border-white/10">
        {cover ? (
          <SafeImg src={cover} alt={pack.name} width={512} height={512} className="h-full w-full object-contain p-1.5" />
        ) : (
          <span className="flex h-full items-center justify-center text-3xl">🖼️</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-extrabold">{t.waSharePackTitle}</p>
        <p className="mt-0.5 line-clamp-1 text-base font-black">{pack.name}</p>
        <p className="mt-0.5 text-xs font-bold text-[var(--dim)]">
          {t.by} {pack.ownerName} · {pack.stickerCount} {t.stickersCount}
          {(pack.categoryNameAr || pack.categoryNameEn) && ` · ${lang === "ar" ? pack.categoryNameAr : pack.categoryNameEn}`}
        </p>
        <p className="mt-1 line-clamp-1 text-xs text-[#8EB69B]" dir="ltr">{url}</p>
      </div>
      <button
        type="button"
        className="btn-primary flex shrink-0 items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-sm"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => toast(t.linkCopied)).catch(() => undefined);
        }}
      >
        <Copy size={15} /> {t.waCopyPackLink}
      </button>
    </div>
  );
}

/* ----------------------------- share sticker ---------------------------- */

/**
 * Honest single-sticker share: the real WebP file through the system share
 * sheet (or a plain download when file sharing is unavailable). The label
 * is "Share Sticker" and the caller renders t.shareAsImageNote next to it —
 * this never claims to add a sticker to the recipient's WhatsApp sticker
 * collection, because it does not.
 */
export function ShareStickerButton({
  sticker,
  variant = "full",
  onShared,
}: {
  sticker: Pick<Sticker, "id" | "name" | "url">;
  variant?: "icon" | "full";
  onShared?: () => void;
}) {
  const { t, toast } = useApp();
  const [sharing, setSharing] = useState(false);

  const share = async () => {
    if (!sticker.url || sharing) return;
    setSharing(true);
    try {
      const file = await fetchFile(sticker.url, `${sticker.name || "sticker"}.webp`);
      const outcome = await shareFiles([file], `${sticker.name} — StickerHub`);
      if (outcome === "shared") {
        onShared?.();
        toast(t.sharePackDone);
      } else if (outcome === "unsupported") {
        downloadBlob(file, file.name);
        toast(t.shareUnsupported, "err");
      }
    } catch {
      toast(t.errorGeneric, "err");
    } finally {
      setSharing(false);
    }
  };

  if (variant === "icon") {
    return (
      <button
        type="button"
        aria-label={t.shareSticker}
        title={t.shareSticker}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-white"
        onClick={() => void share()}
      >
        <Share2 size={12} />
      </button>
    );
  }
  return (
    <button
      type="button"
      className="glass-soft flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold"
      disabled={sharing}
      onClick={() => void share()}
    >
      <Share2 size={15} /> {sharing ? t.processing : t.shareSticker}
    </button>
  );
}
