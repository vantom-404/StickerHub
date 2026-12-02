// Upload page (drag & drop sticker files + audio attach + recording).
// Split out of pages-pack.tsx in v22 so the route lazy-loads (H-7);
// PackDetailPage stays in pages-pack.tsx. AudioRecorder/PendingAudio
// live in components.tsx (SoundMaker uses AudioRecorder too).

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
Check, ClipboardPaste, FileArchive, MessageCircle, Music, UploadCloud, X,
} from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./fields";
import {
buildPackZip, fileToB64, formatBytes, loadImage, readPackZip, sniffAudioOk, sniffImageKind, useApp, usePasteFiles,
} from "./lib";
import { CategoryIcon, AudioRecorder, PendingAudio } from "./components";
import { getSupabase, uploadCloudPackZip, type SyncStickerInput } from "./supabase";


interface UploadItem {
  id: number;
  file: File;
  url: string;
  kind: "static" | "animated";
  mime: string;
  name: string;
  emoji: string;
  audioFile: File | Blob | null;
  audioName: string;
  error: string;
}

let itemSeq = 1;

export function UploadPage() {
  const { t, go, toast, categories, lang, settings } = useApp();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [coverIdx, setCoverIdx] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [progress, setProgress] = useState(-1);
  const [nameError, setNameError] = useState("");
  const [zipBusy, setZipBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  const dragIdx = useRef<number | null>(null);
  // In-flight guard for submit(): the submit button is disabled while
  // progress >= 0, but the guard also blocks a second invocation from any
  // other path until the first run resolves (v22, finding #2).
  const submitBusyRef = useRef(false);

  const maxSticker = settings?.maxStickerBytes ?? 2097152;
  const maxAudio = settings?.maxAudioBytes ?? 5242880;
  const maxCount = settings?.maxStickersPerPack ?? 30;

  const buildItems = async (files: File[], baseCount: number): Promise<UploadItem[]> => {
    const next: UploadItem[] = [];
    for (const f of files) {
      if (baseCount + next.length >= maxCount) break;
      const sniff = await sniffImageKind(f);
      if (!sniff.ok) {
        next.push({ id: itemSeq++, file: f, url: "", kind: "static", mime: f.type, name: f.name.replace(/\.[^.]+$/, ""), emoji: "", audioFile: null, audioName: "", error: t.fileBadType });
        continue;
      }
      if (f.size > maxSticker) {
        next.push({ id: itemSeq++, file: f, url: URL.createObjectURL(f), kind: sniff.kind, mime: sniff.mime, name: f.name.replace(/\.[^.]+$/, ""), emoji: "", audioFile: null, audioName: "", error: t.fileTooBig });
        continue;
      }
      next.push({ id: itemSeq++, file: f, url: URL.createObjectURL(f), kind: sniff.kind, mime: sniff.mime, name: f.name.replace(/\.[^.]+$/, ""), emoji: "", audioFile: null, audioName: "", error: "" });
    }
    return next;
  };

  const addFiles = async (files: FileList | File[], fromPaste = false) => {
    const list = Array.from(files);
    const zips = list.filter((f) => /\.zip$/i.test(f.name) || f.type === "application/zip");
    // Audio files (MP3/OGG/WebM) are not stickers: each one attaches, as a
    // separate companion file, to a sticker that has no audio yet.
    const audios = list.filter((f) => !zips.includes(f) && sniffAudioOk(f) && !f.type.startsWith("image/"));
    const images = list.filter((f) => !zips.includes(f) && !audios.includes(f));
    if (images.length > 0) {
      const next = await buildItems(images, items.length);
      setItems((prev) => [...prev, ...next]);
    }
    for (const z of zips) await importZip(z);
    if (audios.length > 0) {
      const validAudios = audios.filter((a) => a.size <= maxAudio);
      if (validAudios.length < audios.length) toast(t.fileTooBig, "err");
      const targetIds = items
        .filter((i) => !i.error && !i.audioFile)
        .slice(0, validAudios.length)
        .map((i) => i.id);
      if (targetIds.length > 0) {
        setItems((prev) =>
          prev.map((x) => {
            const k = targetIds.indexOf(x.id);
            const a = k >= 0 ? validAudios[k] : undefined;
            return a ? { ...x, audioFile: a, audioName: a.name || "audio.webm" } : x;
          }),
        );
        toast(t.pastedAudio);
      } else if (validAudios.length > 0) {
        toast(t.pastedAudioOrphan, "err");
      }
    }
    void fromPaste;
  };

  // Ctrl+V: paste a copied sticker image (or an audio file for a sticker
  // already added) straight into the upload zone — same validation and
  // instant preview as picking or dropping the file.
  usePasteFiles((files) => void addFiles(files, true));

  /** Import a whole pack ZIP (StickerHub export or any sticker app):
   *  stickers, names, emojis, pack name and cover are read automatically. */
  const importZip = async (f: File) => {
    setZipBusy(true);
    toast(t.importZipReading);
    try {
      const data = await readPackZip(f);
      const built = await buildItems(data.files, items.length);
      const named = built.map((it, i) => ({
        ...it,
        name: data.names[i] ? data.names[i] : it.name,
        emoji: data.emojis[i] ? data.emojis[i] : it.emoji,
      }));
      const offset = items.length;
      setItems((prev) => [...prev, ...named]);
      if (data.name && !name.trim()) setName(data.name);
      if (named.length > 0) setCoverIdx(offset + Math.min(data.coverIndex, named.length - 1));
      toast(t.importZipDone.replace("{n}", String(named.filter((x) => !x.error).length)));
    } catch {
      toast(t.importZipError, "err");
    } finally {
      setZipBusy(false);
    }
  };

  const toWebP512 = async (item: UploadItem): Promise<{ dataBase64: string; mimeType: string }> => {
    if (item.mime === "image/webp") return fileToB64(item.file);
    const img = await loadImage(item.url);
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
    return { dataBase64, mimeType: "image/webp" };
  };

  const submit = async () => {
    if (!name.trim()) { setNameError(t.packName); return; }
    const valid = items.filter((i) => !i.error);
    if (valid.length === 0) { toast(t.emptyStickers, "err"); return; }
    // Re-entry guard: a second submit while one is in flight is dropped.
    if (submitBusyRef.current) return;
    submitBusyRef.current = true;
    setProgress(0);
    const cloudItems: SyncStickerInput[] = [];
    try {
      const { packId } = await api.createPack({ name: name.trim(), description: description.trim(), categoryId, publish: "publish" });
      const createdIds: number[] = [];
      for (let i = 0; i < valid.length; i++) {
        const item = valid[i];
        if (!item) continue;
        const conv = await toWebP512(item);
        const { stickerId } = await api.addSticker({
          packId,
          name: item.name,
          emoji: item.emoji,
          dataBase64: conv.dataBase64,
          mimeType: conv.mimeType,
          kind: item.kind,
          width: 512,
          height: 512,
        });
        createdIds.push(stickerId);
        cloudItems.push({ dataBase64: conv.dataBase64, mimeType: conv.mimeType, name: item.name, emoji: item.emoji, kind: item.kind });
        if (item.audioFile) {
          const { dataBase64, mimeType } = await fileToB64(item.audioFile);
          const dur = await new Promise<number>((resolve) => {
            const a = new Audio(URL.createObjectURL(item.audioFile as Blob));
            a.onloadedmetadata = () => resolve(isFinite(a.duration) ? a.duration : 0);
            a.onerror = () => resolve(0);
          });
          await api.attachAudio({ stickerId, dataBase64, mimeType, durationSec: dur });
        }
        setProgress(Math.round(((i + 1) / valid.length) * 100));
      }
      const coverId = createdIds[Math.min(coverIdx, createdIds.length - 1)];
      if (coverId) await api.updatePack({ packId, coverStickerId: coverId });
      queryClient.invalidateQueries();
      toast(t.uploadDone);
      // The Worker already saved the pack row + stickers in Supabase
      // (createPack / addSticker above), so there is nothing to "mirror":
      // syncPackToCloud used to create a SECOND identical pack row in the
      // same database (v20: one upload produced two packs, ids 22/23).
      // Only the pack ZIP still needs uploading — onto the pack that
      // already exists. A ZIP failure is reported honestly: the pack and
      // its stickers ARE in Supabase, so it is never "local only".
      try {
        const sb = await getSupabase();
        if (sb) {
          const { data: sess } = await sb.auth.getSession();
          if (sess.session) {
            const first = cloudItems[0];
            const zip = await buildPackZip({
              packName: name.trim(),
              publisher: sess.session.user.email ?? "StickerHub",
              tray: first ? { dataBase64: first.dataBase64, mimeType: first.mimeType } : null,
              files: cloudItems.map((c, i) => ({
                name: `sticker-${String(i + 1).padStart(2, "0")}.webp`,
                stickerName: c.name,
                emoji: c.emoji,
                dataBase64: c.dataBase64,
                mimeType: c.mimeType,
                audio: null,
              })),
            });
            await uploadCloudPackZip({ userId: sess.session.user.id, packId, zip });
            toast(t.cloudSyncDone);
          }
        }
      } catch {
        toast(t.cloudZipUploadFailed, "err");
      }
      go({ name: "pack", packId });
    } catch (e) {
      toast((e as Error).message, "err");
      setProgress(-1);
      submitBusyRef.current = false;
    }
  };

  return (
    <div className="fade-up mx-auto max-w-3xl">
      <h1 className="text-2xl font-black md:text-3xl">{t.uploadTitle}</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">{t.uploadSubtitle}</p>

      {/* Import stickers you already have in WhatsApp */}
      <div className="glass mt-6 rounded-3xl p-5">
        <h2 className="flex items-center gap-2 text-base font-black text-[#25D366]">
          <MessageCircle size={18} /> {t.importFromWhatsApp}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[#CBD5E1]">{t.importFromWhatsAppSteps}</p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary flex items-center gap-2 rounded-full px-5 py-2.5 text-sm"
            disabled={zipBusy}
            onClick={() => zipRef.current?.click()}
          >
            <FileArchive size={16} /> {zipBusy ? t.importZipReading : t.importZipBtn}
          </button>
          <input
            ref={zipRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label={t.importZipBtn}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void importZip(f); e.target.value = ""; }}
          />
          <span className="text-xs leading-relaxed text-[var(--dim)]">{t.importZipHint}</span>
        </div>
      </div>

      <div className="glass mt-6 rounded-3xl p-5">
        <label className="block text-sm font-bold" htmlFor="up-name">{t.packName}</label>
        <input
          {...FIELDS.createPack.name}
          id="up-name"
          value={name}
          onChange={(e) => { setName(e.target.value); setNameError(""); }}
          className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none"
          placeholder={t.packName}
        />
        {nameError && <p className="mt-1 text-xs font-bold text-[#f87171]">{nameError}</p>}
        <label className="mt-4 block text-sm font-bold" htmlFor="up-desc">{t.packDesc}</label>
        <textarea
          {...FIELDS.createPack.description}
          id="up-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none"
        />
        <label className="mt-4 block text-sm font-bold" htmlFor="up-cat">{t.packCategory}</label>
        <select
          id="up-cat"
          value={categoryId ?? ""}
          onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}
          className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none"
        >
          <option value="">—</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{lang === "ar" ? c.nameAr : c.nameEn}</option>
          ))}
        </select>

        <div
          className={`mt-5 rounded-3xl border-2 border-dashed p-6 text-center transition ${dragOver ? "border-[#25D366] bg-[#25D366]/10" : "border-white/20"}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); void addFiles(e.dataTransfer.files); }}
        >
          <UploadCloud size={34} className="mx-auto text-[#25D366]" />
          <p className="mt-2 text-sm font-extrabold">{t.dropHere}</p>
          <p className="mt-1 text-xs text-[var(--dim)]">{t.dropHint} · {t.maxStickersPerPack}: {maxCount}</p>
          <p className="mx-auto mt-2.5 flex max-w-md items-center justify-center gap-1.5 rounded-full bg-[#25D366]/12 px-3.5 py-1.5 text-xs font-bold text-[#8EB69B]">
            <ClipboardPaste size={14} className="shrink-0" /> {t.pasteHint}
          </p>
          <button type="button" className="btn-primary mt-3 rounded-full px-5 py-2 text-sm" onClick={() => fileRef.current?.click()}>
            {t.addFiles}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/webp,image/jpeg"
            multiple
            className="hidden"
            aria-label={t.addFiles}
            onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }}
          />
        </div>

        {items.length > 0 && (
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {items.map((item, idx) => (
              <div
                key={item.id}
                draggable
                onDragStart={() => { dragIdx.current = idx; }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = dragIdx.current;
                  if (from == null || from === idx) return;
                  setItems((prev) => {
                    const copy = [...prev];
                    const [moved] = copy.splice(from, 1);
                    if (moved) copy.splice(idx, 0, moved);
                    return copy;
                  });
                  dragIdx.current = null;
                }}
                className={`glass-soft overflow-hidden rounded-2xl ${item.error ? "border border-[#dc2626]/60" : ""}`}
              >
                <div className="checker relative aspect-square">
                  {item.url && <img src={item.url} alt={item.name} className="h-full w-full object-contain p-2" />}
                  {item.kind === "animated" && <span className="absolute end-1.5 top-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-[#25D366]">{t.animatedBadge}</span>}
                  <button
                    type="button"
                    aria-label={t.delete}
                    className="absolute start-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-[#dc2626] text-white"
                    onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                  >
                    <X size={13} />
                  </button>
                  {idx === coverIdx && !item.error && (
                    <span className="absolute bottom-1.5 start-1.5 flex items-center gap-1 rounded-full bg-[#25D366] px-2 py-0.5 text-[10px] font-black text-[#04150a]">
                      <Check size={11} /> {t.cover}
                    </span>
                  )}
                </div>
                <div className="p-2">
                  {item.error ? (
                    <p className="text-[11px] font-bold text-[#f87171]">{item.error}</p>
                  ) : (
                    <>
                      <input
                        {...FIELDS.addSticker.name}
                        value={item.name}
                        onChange={(e) => setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, name: e.target.value } : x)))}
                        aria-label={t.stickerName}
                        className="w-full rounded-lg bg-white/5 px-2 py-1 text-xs font-bold outline-none"
                      />
                      <div className="mt-1.5 flex items-center gap-1">
                        <input
                          value={item.emoji}
                          onChange={(e) => setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, emoji: e.target.value.slice(0, 2) } : x)))}
                          aria-label={t.emojiLabel}
                          placeholder="😀"
                          className="w-11 rounded-lg bg-white/5 px-1.5 py-1 text-center text-sm outline-none"
                        />
                        <span className="text-[10px] font-bold text-[var(--dim)]">{formatBytes(item.file.size)}</span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <button type="button" className="glass-soft rounded-full px-2 py-1 text-[11px] font-bold" onClick={() => setCoverIdx(idx)}>
                          {t.setCover}
                        </button>
                        <label className="glass-soft flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-[11px] font-bold">
                          <Music size={11} /> {item.audioName ? t.audioAttached : t.attachAudio}
                          <input
                            type="file"
                            accept="audio/mpeg,audio/ogg,audio/webm,.mp3,.ogg,.webm"
                            className="hidden"
                            aria-label={t.attachAudio}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              if (!sniffAudioOk(f)) { toast(t.fileBadType, "err"); return; }
                              if (f.size > maxAudio) { toast(t.fileTooBig, "err"); return; }
                              setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, audioFile: f, audioName: f.name } : x)));
                              e.target.value = "";
                            }}
                          />
                        </label>
                        <AudioRecorder
                          onRecorded={(blob) => {
                            if (blob.size > maxAudio) { toast(t.fileTooBig, "err"); return; }
                            setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, audioFile: blob, audioName: "recording.webm" } : x)));
                          }}
                        />
                        {item.audioFile && (
                          <span className="flex items-center gap-1 rounded-full bg-[#35577D]/25 px-2 py-1 text-[11px] font-bold">
                            {item.audioName}
                            <button type="button" aria-label={t.removeAudioBtn} onClick={() => setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, audioFile: null, audioName: "" } : x)))}>
                              <X size={11} />
                            </button>
                          </span>
                        )}
                      </div>
                      {item.audioFile && (
                        <div className="mt-1.5">
                          <PendingAudio file={item.audioFile} />
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {progress >= 0 && (
          <div className="mt-5">
            <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full bg-[#25D366] transition-[width]" style={{ width: `${progress}%` }} />
            </div>
            <p className="mt-1 text-center text-xs font-bold text-[var(--dim)]">{t.uploading} {progress}%</p>
          </div>
        )}

        <button
          type="button"
          className="btn-primary mt-6 w-full rounded-2xl px-5 py-3.5 text-base"
          disabled={progress >= 0}
          onClick={() => void submit()}
        >
          {progress >= 0 ? t.uploading : t.createAndUpload}
        </button>
        <p className="mt-3 flex items-center justify-center gap-1 text-center text-[11px] text-[var(--dim)]">
          <CategoryIcon icon="volume-2" size={12} /> {t.audioNote}
        </p>
      </div>
    </div>
  );
}
