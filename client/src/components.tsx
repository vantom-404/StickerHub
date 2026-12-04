// Shared UI: category icons, pack cards, sticker tiles, audio player, skeletons.

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
Cat, Download, Flag, Gamepad2, Heart, Laugh, MessageCircle, MoonStar, Music,
PartyPopper, Pause, Play, Send, Share2, Smile, Sparkles, Star, Volume2,
 Mic, StopCircle, User, UserPlus,} from "lucide-react";
import { api, type CreatorItem } from "./api";
import { FIELDS } from "./fields";
import {
IMPORTER_APPS, downloadUrl, fetchFile, isAndroidDevice, isIOSDevice, shareFiles,
routeUrl, useApp, type Pack, type Route, type Sticker,
} from "./lib";
import { NativeAddToWhatsAppButton, ShareStickerButton } from "./components-whatsapp";
import { packPublicUrl } from "./whatsappValidation";

/** Fallback image for any pack/sticker image whose Storage object is
 *  missing (C-2): a broken remote image never renders a broken-image icon. */
export const FALLBACK_IMG = "/og-image.jpg";

export function SafeImg({
  src, alt, className, width, height, loading,
}: {
  src: string | null | undefined;
  alt: string;
  className?: string;
  width?: number;
  height?: number;
  loading?: "lazy" | "eager";
}) {
  const [failed, setFailed] = useState(false);
  const shown = !src || failed ? FALLBACK_IMG : src;
  return (
    <img
      src={shown}
      alt={alt}
      className={className}
      width={width}
      height={height}
      loading={loading}
      onError={() => {
        if (!failed) setFailed(true);
      }}
    />
  );
}

/** Site footer (H-14): about text, internal links, copyright. No fake links —
 *  every link navigates inside the app. Mounted by App.tsx (Slice 2). */
export function Footer() {
  const { t, go } = useApp();
  const year = new Date().getFullYear();
  const about = t.footerAbout;
  const links: Array<{ label: string; route: Route }> = [
    { label: t.home, route: { name: "home" } },
    { label: t.explore, route: { name: "explore" } },
    { label: t.categoriesTitle, route: { name: "categories" } },
    { label: t.maker, route: { name: "maker" } },
    { label: t.upload, route: { name: "upload" } },
  ];
  return (
    <footer className="glass mt-10 rounded-[2rem] p-6">
      <p className="text-sm leading-relaxed text-[#CBD5E1]">{about}</p>
      <nav className="mt-4 flex flex-wrap gap-2" aria-label={t.explore}>
        {links.map((l) => (
          <button
            key={l.route.name}
            type="button"
            className="glass-soft rounded-full px-4 py-2 text-sm font-bold"
            onClick={() => go(l.route)}
          >
            {l.label}
          </button>
        ))}
      </nav>
      <p className="mt-4 text-xs font-bold text-[var(--dim)]">© {year} StickerHub</p>
    </footer>
  );
}


export function CategoryIcon({ icon, size = 20 }: { icon: string; size?: number }) {
  const props = { size, strokeWidth: 2.2 };
  switch (icon) {
    case "heart": return <Heart {...props} />;
    case "laugh": return <Laugh {...props} />;
    case "message-circle": return <MessageCircle {...props} />;
    case "smile": return <Smile {...props} />;
    case "moon-star": return <MoonStar {...props} />;
    case "party-popper": return <PartyPopper {...props} />;
    case "cat": return <Cat {...props} />;
    case "gamepad-2": return <Gamepad2 {...props} />;
    case "volume-2": return <Volume2 {...props} />;
    case "music": return <Music {...props} />;
    case "star": return <Star {...props} />;
    default: return <Sparkles {...props} />;
  }
}

/** Store links to importer apps that add a pack's WebP files to WhatsApp.
 *  Shows the current device's store first; on desktop shows both. */
export function ImporterApps() {
  const { t } = useApp();
  const ios = isIOSDevice();
  const android = isAndroidDevice();
  const links: Array<{ label: string; url: string }> = [];
  for (const app of IMPORTER_APPS) {
    if (!ios && app.android) links.push({ label: `${app.name} · ${t.storeAndroid}`, url: app.android });
    if (!android && app.ios) links.push({ label: `${app.name} · ${t.storeIos}`, url: app.ios });
  }
  if (links.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-bold text-[var(--dim)]">{t.importerAppsTitle}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {links.map((l) => (
          <a
            key={l.url}
            href={l.url}
            target="_blank"
            rel="noreferrer"
            className="glass-soft rounded-full px-3.5 py-1.5 text-xs font-bold text-[#25D366]"
          >
            {l.label}
          </a>
        ))}
      </div>
    </div>
  );
}

export function AudioPlayer({ url, durationSec }: { url: string; durationSec: number }) {
  const { t } = useApp();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [dur, setDur] = useState(durationSec);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.volume = volume;
  }, [volume]);

  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <div className="glass-soft flex items-center gap-2 rounded-2xl px-3 py-2" dir="ltr">
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration || durationSec)}
        onTimeUpdate={(e) => setProgress(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)}
        onEnded={() => setPlaying(false)}
      />
      <button
        type="button"
        aria-label={playing ? t.pauseAudio : t.playAudio}
        className="btn-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
        onClick={() => {
          const a = audioRef.current;
          if (!a) return;
          if (playing) { a.pause(); setPlaying(false); }
          else { void a.play(); setPlaying(true); }
        }}
      >
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
          <div className="h-full rounded-full bg-[#25D366] transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-[var(--dim)]">
          <span>{fmt(dur * progress)}</span>
          <span>{fmt(dur)}</span>
        </div>
      </div>
      <Volume2 size={15} className="shrink-0 text-[var(--dim)]" />
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={volume}
        aria-label={t.volume}
        className="w-16 shrink-0"
        onChange={(e) => setVolume(Number(e.target.value))}
      />
    </div>
  );
}

export const PackCard = memo(function PackCard({ pack }: { pack: Pack }) {
  const { go, t, lang, toast } = useApp();
  const queryClient = useQueryClient();
  const favMut = useMutation({
    mutationFn: async () => api.toggleFavorite({ packId: pack.id, stickerId: null }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => toast((e as Error).message, "err"),
  });
  const cover = pack.coverUrl ?? pack.previewUrls[0];
  return (
    <div className="glass card-hover group relative overflow-hidden rounded-3xl text-start">
      <button type="button" className="block w-full text-start" onClick={() => go({ name: "pack", packId: pack.id })}>
        <div className="checker relative aspect-[4/3] w-full overflow-hidden">
          {cover ? (
            <SafeImg src={cover} alt={pack.name} width={512} height={512} loading="lazy" className="h-full w-full object-contain p-3 transition-transform duration-300 group-hover:scale-105" />
          ) : (
            <div className="flex h-full items-center justify-center text-5xl">🖼️</div>
          )}
          <div className="absolute end-2 top-2 flex flex-col gap-1">
            {pack.isFeatured && (
              <span className="flex items-center gap-1 rounded-full bg-[#35577D] px-2 py-0.5 text-[11px] font-bold text-white">
                <Star size={11} /> {t.featuredBadge}
              </span>
            )}
            {pack.hasAnimated && (
              <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold text-[#25D366]">{t.animatedBadge}</span>
            )}
            {pack.hasAudio && (
              <span className="flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold text-white">
                <Volume2 size={11} /> {t.audioBadge}
              </span>
            )}
          </div>
          {pack.previewUrls.length > 1 && (
            <div className="absolute bottom-2 start-2 flex gap-1">
              {pack.previewUrls.slice(1, 4).map((u, i) => (
                <SafeImg key={i} src={u} alt="" width={512} height={512} loading="lazy" className="h-9 w-9 rounded-lg border border-white/25 bg-[#051F20]/70 object-contain p-0.5" />
              ))}
            </div>
          )}
        </div>
        <div className="p-3.5">
          <div className="flex items-start justify-between gap-2">
            {/* Pack titles are not section headings (M-20): a <p>, not an H3,
                so the outline reflects sections, not cards. */}
            <p className="line-clamp-1 text-base font-extrabold">{pack.name}</p>
          </div>
          <p className="mt-0.5 line-clamp-1 text-xs text-[var(--dim)]">
            {t.by} {pack.ownerName} · {pack.stickerCount} {t.stickersCount}
          </p>
          {/* Meta wraps on narrow screens so counts never truncate (L-26). */}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold text-[var(--dim)]">
            <span className="flex shrink-0 items-center gap-1 whitespace-nowrap"><Download size={13} /> {pack.downloadCount}</span>
            <span className="flex shrink-0 items-center gap-1 whitespace-nowrap"><Heart size={13} /> {pack.likeCount}</span>
            {(pack.categoryNameAr || pack.categoryNameEn) && (
              <span className="rounded-full bg-white/8 px-2 py-0.5">{lang === "ar" ? pack.categoryNameAr : pack.categoryNameEn}</span>
            )}
          </div>
        </div>
      </button>
      <button
        type="button"
        aria-label={t.favorite}
        className={`absolute start-2 top-2 flex h-9 w-9 items-center justify-center rounded-full backdrop-blur transition ${
          pack.isFavorite ? "bg-[#25D366] text-[#04150a]" : "bg-black/50 text-white hover:bg-black/70"
        }`}
        onClick={() => favMut.mutate()}
      >
        <Heart size={16} fill={pack.isFavorite ? "currentColor" : "none"} />
      </button>
      {/* Copy the public pack URL (same link the pack page's share card
          shows) — usable wherever packs are listed. */}
      <button
        type="button"
        aria-label={t.waCopyPackLink}
        title={t.waCopyPackLink}
        className="absolute start-[3.25rem] top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur transition hover:bg-black/70"
        onClick={() => {
          void navigator.clipboard?.writeText(packPublicUrl(pack.id)).then(() => toast(t.linkCopied)).catch(() => undefined);
        }}
      >
        <Share2 size={16} />
      </button>
    </div>
  );
});

export const StickerTile = memo(function StickerTile({
  sticker,
  onOpen,
}: {
  sticker: Sticker;
  onOpen?: (s: Sticker) => void;
}) {
  const { t } = useApp();
  const queryClient = useQueryClient();
  const likeMut = useMutation({
    mutationFn: async () => api.toggleLike({ packId: null, stickerId: sticker.id }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const favMut = useMutation({
    mutationFn: async () => api.toggleFavorite({ packId: null, stickerId: sticker.id }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <div className="glass-soft group overflow-hidden rounded-2xl">
      <button
        type="button"
        className="checker relative block aspect-square w-full"
        onClick={() => onOpen?.(sticker)}
      >
        {sticker.url ? (
          <SafeImg src={sticker.url} alt={sticker.name || "sticker"} width={512} height={512} loading="lazy" className="h-full w-full object-contain p-2" />
        ) : (
          <span className="flex h-full items-center justify-center text-4xl">🖼️</span>
        )}
        {sticker.kind === "animated" && (
          <span className="absolute end-1.5 top-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-[#25D366]">{t.animatedBadge}</span>
        )}
        {sticker.audio && (
          <span className="absolute start-1.5 top-1.5 flex items-center gap-0.5 rounded-full bg-[#35577D] px-1.5 py-0.5 text-[10px] font-bold text-white">
            <Volume2 size={10} />
          </span>
        )}
        {sticker.emoji && <span className="absolute bottom-1.5 end-1.5 text-lg">{sticker.emoji}</span>}
      </button>
      <div className="flex items-center justify-between px-2 py-1.5">
        <span className="line-clamp-1 text-xs font-bold">{sticker.name}</span>
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="like"
            className={`flex h-8 w-8 items-center justify-center rounded-full ${sticker.liked ? "text-[#25D366]" : "text-[var(--dim)]"}`}
            onClick={() => likeMut.mutate()}
          >
            <Heart size={15} fill={sticker.liked ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            aria-label={t.favorite}
            className={`flex h-8 w-8 items-center justify-center rounded-full ${sticker.isFavorite ? "text-[#FFC531]" : "text-[var(--dim)]"}`}
            onClick={() => favMut.mutate()}
          >
            <Star size={15} fill={sticker.isFavorite ? "currentColor" : "none"} />
          </button>
        </span>
      </div>
      <span className="sr-only">{t.downloads}: {sticker.downloadCount}</span>
    </div>
  );
});

export function SkeletonGrid({ count = 6, aspect = "aspect-[4/3]" }: { count?: number; aspect?: string }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className={`skeleton ${aspect} w-full`} />
      ))}
    </div>
  );
}

export function EmptyState({ text, action }: { text: string; action?: React.ReactNode }) {
  return (
    <div className="glass-soft fade-up flex flex-col items-center gap-3 rounded-3xl px-6 py-10 text-center">
      <span className="text-4xl">🗂️</span>
      <p className="text-sm font-bold text-[var(--dim)]">{text}</p>
      {action}
    </div>
  );
}

/** Proper 404 page (v22, H-3/C-1): used for unknown routes (App shell)
 *  AND for pack URLs whose pack does not exist or is not visible
 *  (PackDetailPage). A dead pack link must say so and offer a way home —
 *  not a generic "something went wrong" dead end. */
export function NotFoundView() {
  const { t, go } = useApp();
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
      <h1 className="text-3xl font-black">{t.notFoundTitle}</h1>
      <p className="text-[var(--dim)]">{t.notFoundText}</p>
      <a
        href={routeUrl({ name: "home" })}
        onClick={(e) => {
          e.preventDefault();
          go({ name: "home" });
        }}
        className="btn-primary rounded-full px-5 py-2.5 text-sm font-bold"
      >
        {t.notFoundHome}
      </a>
    </div>
  );
}

export function StickerLightbox({ sticker, onClose }: { sticker: Sticker; onClose: () => void }) {
  const { t, toast } = useApp();
  const queryClient = useQueryClient();
  const likeMut = useMutation({
    mutationFn: async () => api.toggleLike({ packId: null, stickerId: sticker.id }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const favMut = useMutation({
    mutationFn: async () => api.toggleFavorite({ packId: null, stickerId: sticker.id }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const dlMut = useMutation({
    mutationFn: async () => api.recordDownload({ packId: null, stickerId: sticker.id, kind: "sticker" }),
  });
  const dlWaMut = useMutation({
    mutationFn: async () => api.recordDownload({ packId: null, stickerId: sticker.id, kind: "whatsapp_sticker" }),
  });
  const [sending, setSending] = useState(false);
  const downloadBoth = async () => {
    if (sticker.url) {
      await downloadUrl(sticker.url, `${sticker.name || "sticker"}.webp`);
    }
    if (sticker.audio) {
      const ext = sticker.audio.mimeType.includes("ogg") ? "ogg" : sticker.audio.mimeType.includes("webm") ? "webm" : "mp3";
      await downloadUrl(sticker.audio.url, `${sticker.name || "sticker"}-audio.${ext}`);
    }
    dlMut.mutate();
  };
  /** Share the actual sticker file (WebP) through the system share sheet so
   *  the user can pick WhatsApp; falls back to a plain download. */
  const sendToWhatsApp = async () => {
    if (!sticker.url || sending) return;
    setSending(true);
    try {
      const file = await fetchFile(sticker.url, `${sticker.name || "sticker"}.webp`);
      const files = [file];
      if (sticker.audio) {
        const ext = sticker.audio.mimeType.includes("ogg") ? "ogg" : sticker.audio.mimeType.includes("webm") ? "webm" : "mp3";
        files.push(await fetchFile(sticker.audio.url, `${sticker.name || "sticker"}-audio.${ext}`));
      }
      const outcome = await shareFiles(files, `${sticker.name} — StickerHub`);
      if (outcome === "shared") {
        dlWaMut.mutate();
        toast(t.sharePackDone);
      } else if (outcome === "unsupported") {
        await downloadBoth();
        toast(t.shareUnsupported, "err");
      }
    } catch {
      toast(t.errorGeneric, "err");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div className="glass fade-up w-full max-w-sm rounded-3xl p-4" onClick={(e) => e.stopPropagation()}>
        <div className="checker relative aspect-square overflow-hidden rounded-2xl">
          {sticker.url && <SafeImg src={sticker.url} alt={sticker.name} width={512} height={512} className="h-full w-full object-contain p-3" />}
          {sticker.emoji && <span className="absolute bottom-2 end-2 text-2xl">{sticker.emoji}</span>}
        </div>
        <p className="mt-3 text-center text-base font-extrabold">{sticker.name}</p>
        <p className="text-center text-xs text-[var(--dim)]">
          {sticker.width}×{sticker.height} · {(sticker.sizeBytes / 1024).toFixed(1)} KB · {sticker.downloadCount} {t.downloads}
        </p>
        {sticker.audio && (
          <div className="mt-3">
            <AudioPlayer url={sticker.audio.url} durationSec={sticker.audio.durationSec} />
            <p className="mt-2 text-center text-[11px] leading-relaxed text-[var(--dim)]">{t.audioNote}</p>
          </div>
        )}
        <div className="mt-4 flex items-center justify-center gap-2">
          <button type="button" className="btn-primary flex items-center gap-1.5 rounded-full px-4 py-2 text-sm" disabled={sending} onClick={() => void sendToWhatsApp()}>
            <Send size={15} /> {sending ? t.processing : t.sendToWhatsApp}
          </button>
          <button type="button" className="glass-soft flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold" onClick={() => void downloadBoth()}>
            <Download size={15} /> {sticker.audio ? t.downloadStickerAudio : t.download}
          </button>
          <button
            type="button"
            aria-label="like"
            className={`glass-soft flex h-10 w-10 items-center justify-center rounded-full ${sticker.liked ? "text-[#25D366]" : ""}`}
            onClick={() => likeMut.mutate()}
          >
            <Heart size={17} fill={sticker.liked ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            aria-label={t.favorite}
            className={`glass-soft flex h-10 w-10 items-center justify-center rounded-full ${sticker.isFavorite ? "text-[#FFC531]" : ""}`}
            onClick={() => favMut.mutate()}
          >
            <Star size={17} fill={sticker.isFavorite ? "currentColor" : "none"} />
          </button>
          <ReportButton stickerId={sticker.id} />
        </div>
        {/* Native add (this sticker's pack, via the companion app) + honest
            single-sticker share. The note covers both: sharing sends the
            WebP as an image in a chat, it never adds a sticker to the
            recipient's sticker collection. */}
        <div className="mt-3 flex flex-col gap-2">
          <NativeAddToWhatsAppButton packId={sticker.packId} compact />
          <div className="flex justify-center">
            <ShareStickerButton sticker={sticker} onShared={() => dlWaMut.mutate()} />
          </div>
          <p className="text-center text-[11px] leading-relaxed text-[var(--dim)]">{t.shareAsImageNote}</p>
        </div>
        <button
          type="button"
          className="mt-3 w-full rounded-xl py-2 text-sm font-bold text-[var(--dim)]"
          onClick={() => {
            void navigator.clipboard?.writeText(`${sticker.name} — StickerHub`).then(() => toast(t.linkCopied)).catch(() => undefined);
          }}
        >
          {t.copyLink}
        </button>
        <ImporterApps />
      </div>
    </div>
  );
}

export function ReportButton({ packId, stickerId }: { packId?: number; stickerId?: number }) {
  const { t, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const mut = useMutation({
    mutationFn: async () =>
      api.reportContent({ packId: packId ?? null, stickerId: stickerId ?? null, reason: reason.trim() }),
    onSuccess: () => {
      setOpen(false);
      setReason("");
      toast(t.reportSent);
    },
    onError: (e) => toast((e as Error).message, "err"),
  });
  return (
    <>
      <button
        type="button"
        aria-label={t.report}
        className="glass-soft flex h-10 w-10 items-center justify-center rounded-full text-[var(--dim)]"
        onClick={() => setOpen(true)}
      >
        <Flag size={16} />
      </button>
      {open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4">
          <div className="glass fade-up w-full max-w-sm rounded-3xl p-5">
            <h3 className="text-lg font-extrabold">{t.reportTitle}</h3>
            <textarea
              {...FIELDS.reportContent.reason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.reportReason}
              aria-label={t.reportReason}
              className="glass-soft mt-3 w-full rounded-2xl p-3 text-sm outline-none"
              rows={3}
            />
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                className="btn-primary flex-1 rounded-xl px-4 py-2.5"
                disabled={reason.trim().length < 3 || mut.isPending}
                onClick={() => mut.mutate()}
              >
                {t.reportSend}
              </button>
              <button type="button" className="glass-soft flex-1 rounded-xl px-4 py-2.5 font-bold" onClick={() => setOpen(false)}>
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* --------------------------- follow creators (v34) --------------------------- */

/** Follow button for a creator. Reads the creator's live follow state
 *  (getCreator) unless the caller already knows it (list rows pass
 *  initialFollowing / initialFollowerCount so a 60-row list costs no
 *  extra calls). Signed-out visitors see the button and get the sign-in
 *  prompt (profile page) on click — same pattern as save-to-pack in
 *  3.1. Renders nothing for the creator themselves (no self-follow).
 *  The follower count shown is the real Worker count, never invented. */
export function FollowButton({
  userId,
  initialFollowing,
  initialFollowerCount,
}: {
  userId: string;
  initialFollowing?: boolean;
  initialFollowerCount?: number;
}) {
  const { t, user, go, toast } = useApp();
  const queryClient = useQueryClient();
  const creatorQ = useQuery({
    queryKey: ["creator", userId],
    queryFn: () => api.getCreator({ userId }),
    retry: false,
    enabled: initialFollowing === undefined,
  });
  // Local state holds this button's own toggle result (authoritative —
  // it comes from the toggleFollow response) until a refetch replaces it.
  const [local, setLocal] = useState<{ following: boolean; count: number } | null>(null);
  const followMut = useMutation({
    mutationFn: async () => api.toggleFollow({ userId }),
    onSuccess: (res) => {
      setLocal({ following: res.following, count: res.followerCount });
      queryClient.invalidateQueries({ queryKey: ["creator", userId] });
      queryClient.invalidateQueries({ queryKey: ["following"] });
      queryClient.invalidateQueries({ queryKey: ["profile-stats"] });
    },
    onError: (e) => toast((e as Error).message, "err"),
  });
  if (user?.id === userId) return null;
  const following =
    local?.following ?? creatorQ.data?.creator.isFollowing ?? initialFollowing ?? false;
  const count = local?.count ?? creatorQ.data?.creator.followerCount ?? initialFollowerCount;
  const onClick = () => {
    if (!user) {
      toast(t.followNeedLogin, "err");
      go({ name: "profile" });
      return;
    }
    followMut.mutate();
  };
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold ${following ? "glass-soft" : "btn-primary"}`}
        disabled={followMut.isPending}
        onClick={onClick}
      >
        <UserPlus size={15} /> {following ? t.following : t.follow}
      </button>
      {count !== undefined && (
        <span className="text-xs font-bold text-[var(--dim)]">
          {count} {t.followersCount}
        </span>
      )}
    </span>
  );
}

/** One row in a followers/following list — avatar, name, @username,
 *  pack + follower counts, and a Follow button. The name navigates to
 *  the creator's profile. */
export function CreatorRow({ creator }: { creator: CreatorItem }) {
  const { t, go } = useApp();
  return (
    <div className="glass-soft flex flex-wrap items-center gap-3 rounded-2xl px-3.5 py-2.5">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 text-start"
        onClick={() => go({ name: "creator", userId: creator.id })}
      >
        {creator.avatarUrl ? (
          <img src={creator.avatarUrl} alt="" className="h-10 w-10 shrink-0 rounded-full border border-[#8EB69B]/50 object-cover" />
        ) : (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] font-black text-white">
            {creator.displayName ? creator.displayName.slice(0, 1) : <User size={18} />}
          </span>
        )}
        <span className="min-w-0">
          <span className="block truncate text-sm font-bold">{creator.displayName}</span>
          <span className="block truncate text-xs text-[var(--dim)]">
            @{creator.username} · {creator.packCount} {t.packsCount} · {creator.followerCount} {t.followersCount}
          </span>
        </span>
      </button>
      <FollowButton
        userId={creator.id}
        initialFollowing={creator.isFollowing}
        initialFollowerCount={creator.followerCount}
      />
    </div>
  );
}

/* ------------------------------ audio recorder ------------------------------ */

export function AudioRecorder({ onRecorded }: { onRecorded: (blob: Blob) => void }) {
  const { t, toast } = useApp();
  const [recording, setRecording] = useState(false);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size > 0) onRecorded(blob);
        setRecording(false);
      };
      recRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      toast(t.errorGeneric, "err");
    }
  };

  return recording ? (
    <button type="button" className="flex items-center gap-1.5 rounded-full bg-[#dc2626] px-3 py-1.5 text-xs font-bold text-white" onClick={() => recRef.current?.stop()}>
      <StopCircle size={14} /> {t.stopRecord} · {t.recording}
    </button>
  ) : (
    <button type="button" className="glass-soft flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold" onClick={() => void start()}>
      <Mic size={14} /> {t.recordAudio}
    </button>
  );
}

/** Playable preview for an audio file that is attached but not saved yet. */
export function PendingAudio({ file }: { file: Blob }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <AudioPlayer url={url} durationSec={0} />;
}
