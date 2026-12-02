// Pack detail page (share / ZIP export / WhatsApp / owner management).
// The Upload page lives in pages-upload.tsx so it lazy-loads (v22, H-7).

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
Download, Heart, Info, Link2, MessageCircle, Send, Share2, Star,
Trash2,
} from "lucide-react";
import { api } from "./api";
import {
buildPackZip, downloadBlob, downloadUrl, fetchFile, fileToB64,
routeUrl, shareFiles, useApp, whatsAppShareUrl, type Sticker,
} from "./lib";
import { AudioPlayer, EmptyState, ImporterApps, NotFoundView, ReportButton, SafeImg, SkeletonGrid, StickerLightbox } from "./components";


/* -------------------------------- pack detail ------------------------------- */

export function PackDetailPage({ packId }: { packId: number }) {
  const { t, go, toast, confirm, lang } = useApp();
  const queryClient = useQueryClient();
  const [lightbox, setLightbox] = useState<Sticker | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const [exporting, setExporting] = useState(false);
  // No retries: a 400 here means "no such pack / not visible" and will
  // never succeed on retry — retrying only held the skeleton up ~7s.
  const packQ = useQuery({ queryKey: ["pack", packId], queryFn: () => api.getPack({ packId }), retry: false });
  const pack = packQ.data?.pack;
  const stickers = packQ.data?.stickers ?? [];
  const isOwner = packQ.data?.isOwner ?? false;

  const favMut = useMutation({
    mutationFn: async () => api.toggleFavorite({ packId, stickerId: null }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => toast((e as Error).message, "err"),
  });
  const likeMut = useMutation({
    mutationFn: async () => api.toggleLike({ packId, stickerId: null }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => toast((e as Error).message, "err"),
  });
  const deletePackMut = useMutation({
    mutationFn: async () => api.deletePack({ packId }),
    onSuccess: () => { queryClient.invalidateQueries(); go({ name: "profile" }); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const deleteStickerMut = useMutation({
    mutationFn: async (id: number) => api.deleteSticker({ stickerId: id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => toast((e as Error).message, "err"),
  });
  const setCoverMut = useMutation({
    mutationFn: async (id: number) => api.updatePack({ packId, coverStickerId: id }),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const attachAudioMut = useMutation({
    mutationFn: async ({ stickerId, blob }: { stickerId: number; blob: Blob }) => {
      const { dataBase64, mimeType } = await fileToB64(blob);
      const dur = await new Promise<number>((resolve) => {
        const a = new Audio(URL.createObjectURL(blob));
        a.onloadedmetadata = () => resolve(isFinite(a.duration) ? a.duration : 0);
        a.onerror = () => resolve(0);
      });
      return api.attachAudio({ stickerId, dataBase64, mimeType, durationSec: dur });
    },
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const removeAudioMut = useMutation({
    mutationFn: async (id: number) => api.removeAudio({ stickerId: id }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const dlRecordMut = useMutation({ mutationFn: async (kind: string) => api.recordDownload({ packId, stickerId: null, kind }) });
  const dlStickerMut = useMutation({
    mutationFn: async (stickerId: number) => api.recordDownload({ packId: null, stickerId, kind: "whatsapp_sticker" }),
  });
  const [adding, setAdding] = useState(false);

  const buildZipBlob = async () => {
    const data = await api.getPackExport({ packId });
    return buildPackZip(data);
  };

  const exportZip = async () => {
    if (!pack) return;
    setExporting(true);
    try {
      const blob = await buildZipBlob();
      downloadBlob(blob, `${pack.name.replace(/\s+/g, "-")}-stickerhub.zip`);
      dlRecordMut.mutate("pack_zip");
      toast(t.saved);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setExporting(false);
    }
  };

  // Share text carries the full shareable pack URL, built with Slice 2's
  // routeUrl helper (path) + the site origin — live this is
  // https://hub.stikora.workers.dev/pack/<id>. The wa.me link below is
  // built from this same text, so it carries the URL too.
  const packUrl = `${window.location.origin}${routeUrl({ name: "pack", packId })}`;
  const shareText = pack
    ? `${t.packShareText.replace("{name}", pack.name).replace("{count}", String(pack.stickerCount))}\n${packUrl}`
    : "";

  /**
   * Real "Add to WhatsApp" route: build the pack ZIP and hand the actual
   * file to the system share sheet, where the user picks a sticker importer
   * app (the only platform-supported way in). Without file sharing, fall
   * back to downloading the ZIP and opening the step-by-step panel.
   */
  const addToWhatsApp = async () => {
    if (!pack || adding) return;
    setAdding(true);
    toast(t.sharePackPreparing);
    try {
      const blob = await buildZipBlob();
      const filename = `${pack.name.replace(/\s+/g, "-")}-stickerhub.zip`;
      const file = new File([blob], filename, { type: "application/zip" });
      const outcome = await shareFiles([file], shareText);
      if (outcome === "shared") {
        dlRecordMut.mutate("whatsapp_add");
        toast(t.sharePackDone);
        setShowSteps(true);
      } else if (outcome === "unsupported") {
        downloadBlob(blob, filename);
        dlRecordMut.mutate("pack_zip");
        setShowSteps(true);
        toast(t.shareUnsupported, "err");
      }
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setAdding(false);
    }
  };

  /** Send one sticker's real WebP file via the share sheet (WhatsApp target).
   *  A linked audio clip travels as its own separate file next to the sticker. */
  const sendSticker = async (s: Sticker) => {
    if (!s.url) return;
    try {
      const file = await fetchFile(s.url, `${s.name || "sticker"}.webp`);
      const files = [file];
      if (s.audio) {
        const ext = s.audio.mimeType.includes("ogg") ? "ogg" : s.audio.mimeType.includes("webm") ? "webm" : "mp3";
        files.push(await fetchFile(s.audio.url, `${s.name || "sticker"}-audio.${ext}`));
      }
      const outcome = await shareFiles(files, `${s.name} — StickerHub`);
      if (outcome === "shared") {
        dlStickerMut.mutate(s.id);
        toast(t.sharePackDone);
      } else if (outcome === "unsupported") {
        await downloadUrl(s.url, `${s.name || "sticker"}.webp`);
        if (s.audio) {
          const ext = s.audio.mimeType.includes("ogg") ? "ogg" : s.audio.mimeType.includes("webm") ? "webm" : "mp3";
          await downloadUrl(s.audio.url, `${s.name || "sticker"}-audio.${ext}`);
        }
        toast(t.shareUnsupported, "err");
      }
    } catch {
      toast(t.errorGeneric, "err");
    }
  };

  const sharePack = async () => {
    if (!pack) return;
    if (navigator.share) {
      try { await navigator.share({ title: pack.name, text: shareText, url: packUrl }); } catch { /* dismissed */ }
    } else {
      await navigator.clipboard?.writeText(shareText).catch(() => undefined);
      toast(t.linkCopied);
    }
  };

  if (packQ.isPending) return <SkeletonGrid count={6} />;
  // A pack URL that resolves to nothing (deleted / never existed / not
  // visible to this visitor) is a 404, not a generic error: render the
  // proper 404 page with a way home (v22.1).
  if (packQ.isError || !pack) return <NotFoundView />;

  const cover = pack.coverUrl ?? pack.previewUrls[0];
  const statusLabel = { draft: t.statusDraft, pending: t.statusPending, published: t.statusPublished, rejected: t.statusRejected }[pack.status];

  return (
    <div className="fade-up">
      <div className="glass overflow-hidden rounded-[2rem]">
        <div className="flex flex-col gap-5 p-5 md:flex-row md:p-7">
          <div className="checker relative mx-auto aspect-square w-44 shrink-0 overflow-hidden rounded-3xl border border-white/10 md:mx-0 md:w-52">
            {cover ? <SafeImg src={cover} alt={pack.name} width={512} height={512} className="h-full w-full object-contain p-3" /> : <span className="flex h-full items-center justify-center text-6xl">🖼️</span>}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-black md:text-3xl">{pack.name}</h1>
              {pack.status !== "published" && (
                <span className="rounded-full bg-[#FFC531]/20 px-2.5 py-0.5 text-xs font-bold text-[#FFC531]">{statusLabel}</span>
              )}
              {(pack.categoryNameAr || pack.categoryNameEn) && (
                <span className="glass-soft rounded-full px-2.5 py-0.5 text-xs font-bold">{lang === "ar" ? pack.categoryNameAr : pack.categoryNameEn}</span>
              )}
            </div>
            {pack.description && <p className="mt-2 text-sm leading-relaxed text-[#CBD5E1]">{pack.description}</p>}
            <p className="mt-2 text-sm font-bold text-[var(--dim)]">
              {t.by} {pack.ownerName} <span className="text-[#8EB69B]">@{pack.ownerUsername}</span> · {pack.stickerCount} {t.stickersCount}
            </p>
            <div className="mt-3 flex gap-4 text-sm font-bold text-[var(--dim)]">
              <span className="flex items-center gap-1.5"><Download size={15} /> {pack.downloadCount} {t.downloads}</span>
              <span className="flex items-center gap-1.5"><Heart size={15} /> {pack.likeCount} {t.likes}</span>
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-primary flex items-center gap-2 rounded-full px-5 py-2.5 text-sm"
                disabled={adding}
                onClick={() => void addToWhatsApp()}
              >
                <Send size={16} /> {adding ? t.processing : t.addToWhatsApp}
              </button>
              <a
                href={whatsAppShareUrl(shareText)}
                target="_blank"
                rel="noreferrer"
                className="glass-soft flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-bold text-[#25D366]"
                onClick={() => dlRecordMut.mutate("whatsapp_share")}
              >
                <MessageCircle size={16} /> {t.shareOnWhatsApp}
              </a>
              <button type="button" className="btn-accent flex items-center gap-2 rounded-full px-5 py-2.5 text-sm" disabled={exporting} onClick={() => void exportZip()}>
                <Download size={16} /> {exporting ? t.processing : t.downloadZip}
              </button>
              <button type="button" aria-label={t.share} className="glass-soft flex h-10 w-10 items-center justify-center rounded-full" onClick={() => void sharePack()}>
                <Share2 size={17} />
              </button>
              <button
                type="button"
                aria-label={t.copyLink}
                className="glass-soft flex h-10 w-10 items-center justify-center rounded-full"
                onClick={() => { void navigator.clipboard?.writeText(shareText).then(() => toast(t.linkCopied)).catch(() => undefined); }}
              >
                <Link2 size={17} />
              </button>
              <button
                type="button"
                aria-label={t.favorite}
                className={`flex h-10 w-10 items-center justify-center rounded-full ${pack.isFavorite ? "bg-[#FFC531] text-[#231a00]" : "glass-soft"}`}
                onClick={() => favMut.mutate()}
              >
                <Star size={17} fill={pack.isFavorite ? "currentColor" : "none"} />
              </button>
              <button
                type="button"
                aria-label="like"
                className={`flex h-10 w-10 items-center justify-center rounded-full ${pack.liked ? "bg-[#25D366] text-[#04150a]" : "glass-soft"}`}
                onClick={() => likeMut.mutate()}
              >
                <Heart size={17} fill={pack.liked ? "currentColor" : "none"} />
              </button>
              <ReportButton packId={pack.id} />
              {isOwner && (
                <button
                  type="button"
                  aria-label={t.delete}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-[#dc2626]/85 text-white"
                  onClick={async () => { if (await confirm(t.deleteConfirm)) deletePackMut.mutate(); }}
                >
                  <Trash2 size={17} />
                </button>
              )}
            </div>
            <button type="button" className="mt-4 flex items-center gap-1.5 text-sm font-bold text-[#25D366]" onClick={() => setShowSteps((v) => !v)}>
              <Info size={15} /> {t.importStepsTitle}
            </button>
            {showSteps && (
              <div className="glass-soft fade-up mt-2 rounded-2xl p-3">
                <p className="text-sm leading-relaxed text-[#CBD5E1]">{t.importSteps}</p>
                <ImporterApps />
              </div>
            )}
          </div>
        </div>
      </div>

      <h2 className="mb-3 mt-8 text-xl font-black">{t.packContents}</h2>
      {stickers.length === 0 ? (
        <EmptyState text={t.emptyStickers} />
      ) : (
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
          {stickers.map((s) => (
            <div key={s.id} className="glass-soft group overflow-hidden rounded-2xl">
              <button type="button" className="checker relative block aspect-square w-full" onClick={() => setLightbox(s)}>
                {s.url ? <SafeImg src={s.url} alt={s.name || "sticker"} width={512} height={512} loading="lazy" className="h-full w-full object-contain p-2" /> : <span className="flex h-full items-center justify-center text-4xl">🖼️</span>}
                {s.kind === "animated" && <span className="absolute end-1.5 top-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-[#25D366]">{t.animatedBadge}</span>}
                {s.audio && <span className="absolute start-1.5 top-1.5 rounded-full bg-[#35577D] px-1.5 py-0.5 text-[10px] font-bold text-white">♪</span>}
                {s.emoji && <span className="absolute bottom-1.5 end-1.5 text-lg">{s.emoji}</span>}
              </button>
              <div className="px-2 py-1.5">
                <div className="flex items-center justify-between gap-1">
                  <p className="line-clamp-1 text-xs font-bold">{s.name}</p>
                  <button
                    type="button"
                    aria-label={t.sendToWhatsApp}
                    title={t.sendToWhatsApp}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#25D366]/20 text-[#25D366]"
                    onClick={() => void sendSticker(s)}
                  >
                    <Send size={12} />
                  </button>
                </div>
                {s.audio && <div className="mt-1.5"><AudioPlayer url={s.audio.url} durationSec={s.audio.durationSec} /></div>}
                {isOwner && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <button type="button" className="glass-soft rounded-full px-2 py-1 text-[11px] font-bold" onClick={() => setCoverMut.mutate(s.id)}>
                      {t.setCover}
                    </button>
                    <label className="glass-soft cursor-pointer rounded-full px-2 py-1 text-[11px] font-bold">
                      {s.audio ? t.attachAudio : t.attachAudio}
                      <input
                        type="file"
                        accept="audio/mpeg,audio/ogg,audio/webm,.mp3,.ogg,.webm"
                        className="hidden"
                        aria-label={t.attachAudio}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) attachAudioMut.mutate({ stickerId: s.id, blob: f });
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {s.audio && (
                      <button type="button" className="rounded-full bg-[#dc2626]/80 px-2 py-1 text-[11px] font-bold text-white" onClick={() => removeAudioMut.mutate(s.id)}>
                        {t.removeAudioBtn}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={t.delete}
                      className="flex h-6 w-6 items-center justify-center rounded-full bg-[#dc2626]/80 text-white"
                      onClick={async () => { if (await confirm(t.deleteConfirm)) deleteStickerMut.mutate(s.id); }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {pack.hasAudio && <p className="mt-4 text-center text-xs text-[var(--dim)]">{t.audioNote}</p>}
      {lightbox && <StickerLightbox sticker={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

/* --------------------------------- upload --------------------------------- */

