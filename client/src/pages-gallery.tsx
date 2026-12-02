// Members Gallery page: every sticker members added, in one browsable
// gallery, plus a quick "add a ready sticker" flow that publishes a single
// PNG/WebP/JPG file straight into the gallery (no full pack needed).

import { memo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download, Heart, ImagePlus, Images, Search, Sparkles, UploadCloud, Users, X,
} from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./fields";
import {
  fileToB64, formatBytes, loadImage, sniffImageKind, useApp, usePasteFiles,
  type GallerySticker, type Sticker,
} from "./lib";
import { EmptyState, SafeImg, SkeletonGrid, StickerLightbox } from "./components";


const QUICK_EMOJIS = ["😀", "😂", "❤️", "🔥", "👍", "🎉", "😍", "🤣", "😎", "🙏", "💯", "✨"];

type GalleryType = "all" | "static" | "animated" | "audio";
type GallerySort = "newest" | "popular" | "liked";

const GalleryTile = memo(function GalleryTile({
  sticker,
  onOpen,
}: {
  sticker: GallerySticker;
  onOpen: (s: Sticker) => void;
}) {
  const { t, go } = useApp();
  const queryClient = useQueryClient();
  const likeMut = useMutation({
    mutationFn: async () => api.toggleLike({ packId: null, stickerId: sticker.id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: () => undefined,
  });

  // StickerLightbox expects the base Sticker shape — GallerySticker extends it.
  const asSticker: Sticker = sticker;

  return (
    <div className="glass-soft group overflow-hidden rounded-2xl">
      <button
        type="button"
        className="checker relative block aspect-square w-full"
        onClick={() => onOpen(asSticker)}
      >
        {sticker.url ? (
          <SafeImg src={sticker.url} alt={sticker.name || "sticker"} width={512} height={512} loading="lazy" className="h-full w-full object-contain p-2 transition-transform duration-300 group-hover:scale-105" />
        ) : (
          <span className="flex h-full items-center justify-center text-4xl">🖼️</span>
        )}
        {sticker.kind === "animated" && (
          <span className="absolute end-1.5 top-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-[#25D366]">{t.animatedBadge}</span>
        )}
        {sticker.isGalleryPack && (
          <span className="absolute start-1.5 top-1.5 flex items-center gap-0.5 rounded-full bg-[#25D366] px-1.5 py-0.5 text-[10px] font-black text-[#04150a]">
            <Images size={10} /> {t.gallery}
          </span>
        )}
        {sticker.emoji && <span className="absolute bottom-1.5 end-1.5 text-lg">{sticker.emoji}</span>}
      </button>
      <div className="px-2.5 py-2">
        <div className="flex items-center justify-between gap-1">
          <span className="line-clamp-1 text-xs font-extrabold">{sticker.name}</span>
          <button
            type="button"
            aria-label="like"
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${sticker.liked ? "text-[#25D366]" : "text-[var(--dim)]"}`}
            onClick={() => likeMut.mutate()}
          >
            <Heart size={14} fill={sticker.liked ? "currentColor" : "none"} />
          </button>
        </div>
        <p className="mt-0.5 line-clamp-1 text-[11px] font-bold text-[var(--dim)]">
          {t.galleryByMember} {sticker.ownerName}
          {sticker.ownerUsername ? <span className="text-[#8EB69B]"> @{sticker.ownerUsername}</span> : null}
        </p>
        <button
          type="button"
          className="mt-1 line-clamp-1 text-start text-[11px] font-bold text-[#25D366]"
          onClick={() => go({ name: "pack", packId: sticker.packId })}
        >
          {t.galleryFromPack}: {sticker.packName} ← {t.galleryViewPack}
        </button>
        {/* Meta wraps on narrow screens so counts never truncate (L-26). */}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-bold text-[var(--dim)]">
          <span className="flex shrink-0 items-center gap-0.5 whitespace-nowrap"><Download size={10} /> {sticker.downloadCount}</span>
          <span className="flex shrink-0 items-center gap-0.5 whitespace-nowrap"><Heart size={10} /> {sticker.likeCount}</span>
          <span className="whitespace-nowrap">{formatBytes(sticker.sizeBytes)}</span>
        </div>
      </div>
    </div>
  );
});

/* ------------------------- Add ready sticker card ------------------------- */

function AddReadyStickerCard({ onAdded }: { onAdded: () => void }) {
  const { t, toast, settings, user } = useApp();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [kind, setKind] = useState<"static" | "animated">("static");
  const [mime, setMime] = useState("image/webp");
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);

  const maxSticker = settings?.maxStickerBytes ?? 2097152;

  const pickFile = async (f: File) => {
    setError("");
    const sniff = await sniffImageKind(f);
    if (!sniff.ok) {
      setError(t.fileBadType);
      return;
    }
    if (f.size > maxSticker) {
      setError(t.fileTooBig);
      return;
    }
    setFile(f);
    setKind(sniff.kind);
    setMime(sniff.mime);
    setPreviewUrl(URL.createObjectURL(f));
    if (!name.trim()) setName(f.name.replace(/\.[^.]+$/, "").slice(0, 60));
  };

  const clearFile = () => {
    setFile(null);
    setPreviewUrl("");
    setError("");
  };

  // Ctrl+V: paste a copied sticker image straight into the card — same
  // type/size validation and instant preview as picking or dropping it.
  usePasteFiles((files) => {
    const f = files[0];
    if (f) void pickFile(f);
  });

  const toWebP512 = async (): Promise<{ dataBase64: string; mimeType: string; kind: "static" | "animated" }> => {
    if (!file) throw new Error("no file");
    // Animated WebP and already-WebP stickers are kept exactly as-is.
    if (mime === "image/webp") {
      const { dataBase64 } = await fileToB64(file);
      return { dataBase64, mimeType: "image/webp", kind };
    }
    const img = await loadImage(previewUrl);
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const fit = Math.min(512 / img.naturalWidth, 512 / img.naturalHeight);
      const w = img.naturalWidth * fit;
      const h = img.naturalHeight * fit;
      ctx.drawImage(img, (512 - w) / 2, (512 - h) / 2, w, h);
    }
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("convert failed"))), "image/webp", 0.92),
    );
    const { dataBase64 } = await fileToB64(blob);
    return { dataBase64, mimeType: "image/webp", kind: "static" };
  };

  const addMut = useMutation({
    mutationFn: async () => {
      const conv = await toWebP512();
      return api.addGallerySticker({
        name: name.trim(),
        emoji,
        dataBase64: conv.dataBase64,
        mimeType: conv.mimeType,
        kind: conv.kind,
        width: 512,
        height: 512,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries();
      toast(t.galleryAdded);
      clearFile();
      setName("");
      setEmoji("");
      onAdded();
    },
    onError: (e) => toast((e as Error).message, "err"),
  });

  return (
    <div className="glass overflow-hidden rounded-[2rem] border-[#25D366]/25">
      <div className="bg-gradient-to-l from-[#25D366]/15 via-transparent to-[#35577D]/15 p-5 md:p-6">
        <h2 className="flex items-center gap-2 text-lg font-black md:text-xl">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#25D366] text-[#04150a]">
            <ImagePlus size={20} />
          </span>
          {t.galleryAddReady}
        </h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#CBD5E1]">{t.galleryAddReadyHint}</p>
        {user && (
          <p className="mt-1 text-xs font-bold text-[var(--dim)]">
            {t.galleryByMember} {user.displayName} <span className="text-[#8EB69B]">@{user.username}</span>
          </p>
        )}

        <div className="mt-4 grid gap-4 md:grid-cols-[220px_1fr]">
          {/* Drop / preview */}
          <div
            className={`checker relative flex aspect-square flex-col items-center justify-center overflow-hidden rounded-3xl border-2 border-dashed text-center transition ${dragOver ? "border-[#25D366] bg-[#25D366]/10" : "border-white/20"}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void pickFile(f);
            }}
          >
            {previewUrl ? (
              <>
                <img src={previewUrl} alt={t.galleryPreview} className="h-full w-full object-contain p-3" />
                {kind === "animated" && (
                  <span className="absolute end-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold text-[#25D366]">{t.animatedBadge}</span>
                )}
                <button
                  type="button"
                  aria-label={t.delete}
                  className="absolute start-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#dc2626] text-white"
                  onClick={clearFile}
                >
                  <X size={14} />
                </button>
              </>
            ) : (
              <button type="button" className="flex h-full w-full flex-col items-center justify-center gap-2 p-4" onClick={() => fileRef.current?.click()}>
                <UploadCloud size={32} className="text-[#25D366]" />
                <span className="text-sm font-extrabold">{t.galleryChooseFile}</span>
                <span className="text-[11px] leading-relaxed text-[var(--dim)]">{t.galleryDragHint}</span>
                <span className="flex items-center justify-center gap-1 text-[11px] font-bold text-[#8EB69B]">{t.pasteHintImages}</span>
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/webp,image/jpeg"
              className="hidden"
              aria-label={t.galleryChooseFile}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void pickFile(f);
                e.target.value = "";
              }}
            />
          </div>

          {/* Name / emoji / submit */}
          <div className="flex flex-col">
            <label className="block text-sm font-bold" htmlFor="gallery-name">{t.stickerName}</label>
            <input
              {...FIELDS.addGallerySticker.name}
              id="gallery-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.galleryNamePlaceholder}
              className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none"
            />
            <label className="mt-4 block text-sm font-bold">{t.emojiLabel}</label>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {QUICK_EMOJIS.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-label={e}
                  className={`flex h-10 w-10 items-center justify-center rounded-full text-lg transition ${emoji === e ? "bg-[#25D366] ring-2 ring-white/40" : "glass-soft"}`}
                  onClick={() => setEmoji(emoji === e ? "" : e)}
                >
                  {e}
                </button>
              ))}
              <input
                {...FIELDS.addGallerySticker.emoji}
                value={emoji}
                onChange={(e) => setEmoji(e.target.value.slice(0, 2))}
                aria-label={t.emojiLabel}
                placeholder="😀"
                className="glass-soft h-10 w-14 rounded-full px-2 text-center text-lg outline-none"
              />
            </div>
            {file && (
              <p className="mt-3 text-xs font-bold text-[var(--dim)]">
                {file.name} · {formatBytes(file.size)} · {kind === "animated" ? t.filterAnimated : t.filterStatic}
              </p>
            )}
            {error && <p className="mt-2 text-sm font-bold text-[#f87171]">{error}</p>}
            <div className="mt-auto pt-4">
              <button
                type="button"
                className="btn-primary flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-base md:w-auto md:px-8"
                disabled={!file || !!error || addMut.isPending}
                onClick={() => addMut.mutate()}
              >
                <Sparkles size={18} />
                {addMut.isPending ? t.galleryAdding : t.galleryAddBtn}
              </button>
              {!file && <p className="mt-2 text-[11px] font-bold text-[var(--dim)]">{t.galleryDragHint}</p>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* --------------------------------- Gallery -------------------------------- */

export function GalleryPage() {
  const { t } = useApp();
  const [query, setQuery] = useState("");
  const [type, setType] = useState<GalleryType>("all");
  const [sort, setSort] = useState<GallerySort>("newest");
  const [lightbox, setLightbox] = useState<Sticker | null>(null);
  const [highlightNew, setHighlightNew] = useState(false);

  const galleryQ = useQuery({
    queryKey: ["gallery", query, type, sort],
    queryFn: () => api.getGallery({ query, type, sort, limit: 80 }),
  });

  const stickers = galleryQ.data?.stickers ?? [];
  const totals = galleryQ.data?.totals;

  const typeBtn = (v: GalleryType, label: string) => (
    <button
      key={v}
      type="button"
      className={`rounded-full px-4 py-2 text-sm font-bold transition ${type === v ? "btn-primary" : "glass-soft"}`}
      onClick={() => setType(v)}
    >
      {label}
    </button>
  );

  return (
    <div className="fade-up">
      {/* Header */}
      <div className="relative overflow-hidden rounded-[2rem] px-5 py-7 md:px-8" style={{ background: "linear-gradient(135deg, rgba(37,211,102,0.22), rgba(21,28,47,0.6) 55%, rgba(53,87,125,0.26))" }}>
        <span className="glass-soft inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold text-[#25D366]">
          <Images size={13} /> {t.gallery}
        </span>
        <h1 className="mt-3 text-2xl font-black md:text-4xl">{t.galleryTitle}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#CBD5E1]">{t.gallerySubtitle}</p>
        {totals && (
          <div className="mt-4 flex flex-wrap gap-2.5">
            <span className="glass-soft flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-black">
              <Images size={13} className="text-[#25D366]" /> {totals.stickers} {t.galleryStatsStickers}
            </span>
            <span className="glass-soft flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-black">
              <Users size={13} className="text-[#8EB69B]" /> {totals.members} {t.galleryStatsMembers}
            </span>
            <span className="glass-soft flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-black">
              <Download size={13} className="text-[#25D366]" /> {totals.downloads} {t.galleryStatsDownloads}
            </span>
          </div>
        )}
      </div>

      {/* Add ready sticker */}
      <div className="mt-5">
        <AddReadyStickerCard
          onAdded={() => {
            setSort("newest");
            setType("all");
            setQuery("");
            setHighlightNew(true);
            window.scrollTo({ top: 520, behavior: "smooth" });
            setTimeout(() => setHighlightNew(false), 2500);
          }}
        />
      </div>

      {/* Search + filters */}
      <div className="glass mt-6 flex items-center gap-2 rounded-full p-1.5">
        <Search size={18} className="ms-2 shrink-0 text-[var(--dim)]" />
        <input
          {...FIELDS.getGallery.query}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.gallerySearchPlaceholder}
          aria-label={t.gallerySearchPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--dim)]"
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {typeBtn("all", t.filterAll)}
        {typeBtn("static", t.filterStatic)}
        {typeBtn("animated", t.filterAnimated)}
        {typeBtn("audio", t.filterAudio)}
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as GallerySort)}
          aria-label="sort"
          className="glass-soft rounded-full px-3 py-2 text-sm font-bold outline-none"
        >
          <option value="newest">{t.sortNewest}</option>
          <option value="popular">{t.sortPopular}</option>
          <option value="liked">{t.sortLiked}</option>
        </select>
        <span className="ms-auto text-xs font-bold text-[var(--dim)]">{t.galleryAllMembers} · {stickers.length}</span>
      </div>

      {/* Grid */}
      <div className={`mt-5 rounded-[2rem] transition ${highlightNew ? "ring-2 ring-[#25D366]/60" : ""}`}>
        {galleryQ.isPending && <SkeletonGrid count={12} aspect="aspect-square" />}
        {galleryQ.isError && <EmptyState text={t.errorGeneric} />}
        {galleryQ.data && stickers.length === 0 && (
          <EmptyState
            text={query || type !== "all" ? t.emptyStickers : t.galleryEmpty}
            action={
              <button
                type="button"
                className="btn-primary rounded-full px-5 py-2.5 text-sm"
                onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              >
                {t.galleryAddReady}
              </button>
            }
          />
        )}
        {stickers.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {stickers.map((s) => (
              <GalleryTile key={s.id} sticker={s} onOpen={setLightbox} />
            ))}
          </div>
        )}
      </div>

      {lightbox && <StickerLightbox sticker={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}
