// AI Sticker Maker: 5-step wizard — upload photos, background removal
// (AI vision or local chroma-key in the browser), canvas editor with
// stroke/shadow/text/emoji/templates, pack details, export & publish.

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, ClipboardPaste, Crop, Download, Eraser, Eye,
Film, ImagePlus, Layers, Redo2, Save, Send, Sparkles, Trash2, Undo2, Volume2, Wand2, X,
} from "lucide-react";
import { CROP_ASPECTS, CropMagnifier, CropOverlay, CropPreviewCanvas, measureContainBox, useCropTool } from "./cropTool";
import { cropRegionToCanvas } from "./cropMath";
import { api } from "./api";
import { FIELDS } from "./fields";
import {
buildPackZip, canvasToWebPBlob, chromaRemove, defaultStyle, downloadBlob,
fileToB64, formatBytes, loadImage, renderSticker, shareFiles, trimCanvas, useApp, usePasteFiles,
type StickerStyle, type TextLayer,
} from "./lib";
import { ImporterApps } from "./components";

// SoundMaker is a separate view behind the sound-mode toggle: lazy-load it
// so its MediaRecorder/crop code does not ship in the first paint (H-7).
const SoundStickerMaker = lazy(() =>
  import("./SoundMaker").then((m) => ({ default: m.SoundStickerMaker })),
);


interface Snapshot {
  style: StickerStyle;
  texts: TextLayer[];
}

interface MakerItem {
  id: number;
  file: File;
  originalUrl: string;
  source: HTMLCanvasElement | null;
  sourceUrl: string;
  mode: "none" | "ai" | "chroma" | "original";
  status: "idle" | "processing" | "done" | "error";
  error: string;
  style: StickerStyle;
  texts: TextLayer[];
  name: string;
  emoji: string;
  undo: Snapshot[];
  redo: Snapshot[];
  finalUrl: string;
  finalSize: number;
}

let seq = 1;
let layerSeq = 1;

const EMOJIS = ["😂", "❤️", "🔥", "😍", "👏", "😮", "🤣", "🥰", "😎", "💯", "✨", "🎉"];

// 3.2 — video frame picker: same 50 MB video cap as SoundMaker.
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const VIDEO_ACCEPT = "video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.webm,.mov,.m4v";

export function MakerPage() {
  const { t, go, toast, categories, lang, settings, route } = useApp();
  const queryClient = useQueryClient();
  const maxCount = settings?.maxStickersPerPack ?? 30;

  // Sound-sticker mode: opened from the "ملصقات صوتية" category or the
  // toggle below. The pack wizard stays untouched behind it.
  const [soundMode, setSoundMode] = useState(() => route.name === "maker" && !!route.sound);
  useEffect(() => { if (route.name === "maker" && route.sound) setSoundMode(true); }, [route]);

  const [step, setStep] = useState<number>(() => Number(localStorage.getItem("sh-maker-step") ?? 1) || 1);
  const [items, setItems] = useState<MakerItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [packName, setPackName] = useState(() => localStorage.getItem("sh-maker-name") ?? "");
  const [packDesc, setPackDesc] = useState(() => localStorage.getItem("sh-maker-desc") ?? "");
  const [categoryId, setCategoryId] = useState<number | null>(() => {
    const v = localStorage.getItem("sh-maker-cat");
    return v ? Number(v) : null;
  });
  const [coverId, setCoverId] = useState<number | null>(null);
  const [compare, setCompare] = useState(false);
  // v23 — image crop for the selected photo (shared ./cropTool): crops
  // the ORIGINAL image at native resolution; bg removal can re-run after.
  const [cropOpen, setCropOpen] = useState(false);
  const makerCrop = useCropTool();
  const [cropImgBox, setCropImgBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [cropImgSize, setCropImgSize] = useState({ w: 0, h: 0 });
  const [cropImgTick, setCropImgTick] = useState(0);
  const [makerMagnifierAt, setMakerMagnifierAt] = useState<{ x: number; y: number } | null>(null);
  const cropImgRef = useRef<HTMLImageElement>(null);
  const cropWrapRef = useRef<HTMLDivElement>(null);
  const [textInput, setTextInput] = useState("");
  const [textSize, setTextSize] = useState(44);
  const [textColor, setTextColor] = useState("#ffffff");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragIdx = useRef<number | null>(null);
  // 3.2 — video frame picker: pick a video, scrub to a frame, capture it
  // as a photo item. The captured frame is a plain PNG file, so it flows
  // through the exact same steps as any uploaded photo (bg removal,
  // editor, crop, pack details, export/publish). The picker stays open
  // after a capture so more frames can be taken from the same video.
  // Opened automatically when the Maker is reached with ?video=1 (the
  // homepage "Video to Sticker" card).
  const videoInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [frameTime, setFrameTime] = useState(0);
  const [framesCaptured, setFramesCaptured] = useState(0);
  const [framePickerOpen, setFramePickerOpen] = useState(
    () => route.name === "maker" && !!route.video,
  );

  useEffect(() => { localStorage.setItem("sh-maker-step", String(step)); }, [step]);
  useEffect(() => { localStorage.setItem("sh-maker-name", packName); }, [packName]);
  useEffect(() => { localStorage.setItem("sh-maker-desc", packDesc); }, [packDesc]);
  useEffect(() => { localStorage.setItem("sh-maker-cat", categoryId ? String(categoryId) : ""); }, [categoryId]);

  // Revoke the previous video object URL whenever it changes (or on
  // unmount) so a picked video never leaks a blob URL.
  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  const selected = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  // Measure the real exported WebP size for the selected sticker.
  useEffect(() => {
    if (!selected?.source) return;
    let cancelled = false;
    const canvas = renderSticker(selected.source, selected.style, selected.texts);
    canvasToWebPBlob(canvas, selected.style.quality)
      .then((b) => {
        if (cancelled) return;
        setItems((prev) => prev.map((it) => (it.id === selected.id && it.finalSize !== b.size ? { ...it, finalSize: b.size } : it)));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [selected?.id, selected?.source, selected?.style, selected?.texts]);

  const refreshFinal = useCallback((item: MakerItem): MakerItem => {
    if (!item.source) return { ...item, finalUrl: "", finalSize: 0 };
    const canvas = renderSticker(item.source, item.style, item.texts);
    return { ...item, finalUrl: canvas.toDataURL("image/png"), finalSize: 0 };
  }, []);

  const updateItem = useCallback((id: number, patch: Partial<MakerItem>, snapshot = false) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        let base = it;
        if (snapshot) {
          base = { ...it, undo: [...it.undo.slice(-30), { style: it.style, texts: it.texts }], redo: [] };
        }
        const merged = { ...base, ...patch };
        return merged.source ? refreshFinal(merged) : merged;
      }),
    );
  }, [refreshFinal]);

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => /image\/(jpeg|png|webp)/.test(f.type));
    const room = maxCount - items.length;
    const picked = list.slice(0, Math.max(0, room));
    const created: MakerItem[] = [];
    for (const f of picked) {
      const url = URL.createObjectURL(f);
      const img = await loadImage(url).catch(() => null);
      let source: HTMLCanvasElement | null = null;
      if (img) {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
        source = c;
      }
      const item: MakerItem = {
        id: seq++,
        file: f,
        originalUrl: url,
        source,
        sourceUrl: source ? source.toDataURL("image/png") : url,
        mode: "original",
        status: "done",
        error: "",
        style: { ...defaultStyle },
        texts: [],
        name: f.name.replace(/\.[^.]+$/, "").slice(0, 40),
        emoji: "😀",
        undo: [],
        redo: [],
        finalUrl: "",
        finalSize: 0,
      };
      created.push(source ? refreshFinal(item) : item);
    }
    setItems((prev) => [...prev, ...created]);
    if (created[0] && !selectedId) setSelectedId(created[0].id);
  };

  // 3.2 — video frame picker helpers.
  const pickVideoFile = (f: File | undefined | null) => {
    if (!f) return;
    const okType = f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name);
    if (!okType) { toast(t.fileBadType, "err"); return; }
    if (f.size > MAX_VIDEO_BYTES) { toast(t.fileTooBig, "err"); return; }
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setVideoFile(f);
    setVideoUrl(URL.createObjectURL(f));
    setVideoDuration(0);
    setFrameTime(0);
    setFramesCaptured(0);
    setFramePickerOpen(true);
  };

  // Capture the current video frame at native resolution as a PNG file
  // and add it through the same addFiles() path as an uploaded photo,
  // so bg removal, the editor, crop and pack steps all work unchanged.
  const captureFrame = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight || !videoFile) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(v, 0, 0);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!blob) { toast(t.errorGeneric, "err"); return; }
      const base = videoFile.name.replace(/\.[^.]+$/, "") || "video-frame";
      const file = new File([blob], `${base}-frame-${v.currentTime.toFixed(1)}s.png`, { type: "image/png" });
      await addFiles([file]);
      setFramesCaptured((n) => n + 1);
      toast(t.makerVideoFrameAdded);
    } catch {
      toast(t.errorGeneric, "err");
    }
  };

  const fmtVideoTime = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec < 10 ? "0" : ""}${sec.toFixed(1)}`;
  };

  // Ctrl+V on the upload step: a copied image pastes straight into the
  // maker, through the same type check and instant preview as picked files.
  usePasteFiles((files) => void addFiles(files), step === 1);

  /* ------------------------------ bg removal ------------------------------ */

  const processItem = async (item: MakerItem, mode: "ai" | "chroma" | "original") => {
    updateItem(item.id, { status: "processing", error: "" });
    try {
      const img = await loadImage(item.originalUrl);
      if (mode === "original") {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
        updateItem(item.id, { source: c, sourceUrl: c.toDataURL("image/png"), mode, status: "done" });
        return;
      }
      if (mode === "chroma") {
        const cut = chromaRemove(img);
        updateItem(item.id, { source: cut, sourceUrl: cut.toDataURL("image/png"), mode, status: "done" });
        return;
      }
      // AI: convert to jpeg/png base64 (vision accepts jpeg/png only)
      let dataBase64: string;
      let mimeType: string;
      if (item.file.type === "image/png" || item.file.type === "image/jpeg") {
        const r = await fileToB64(item.file);
        dataBase64 = r.dataBase64;
        mimeType = item.file.type;
      } else {
        const c = document.createElement("canvas");
        const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        const cx = c.getContext("2d");
        if (cx) { cx.fillStyle = "#ffffff"; cx.fillRect(0, 0, c.width, c.height); cx.drawImage(img, 0, 0, c.width, c.height); }
        const blob = await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("convert"))), "image/jpeg", 0.92));
        const r = await fileToB64(blob);
        dataBase64 = r.dataBase64;
        mimeType = "image/jpeg";
      }
      const res = await api.removeBackground({ dataBase64, mimeType });
      const clean = res.cutoutPngBase64.replace(/^data:image\/png;base64,/, "").trim();
      const cutImg = await loadImage(`data:image/png;base64,${clean}`);
      const c = document.createElement("canvas");
      c.width = cutImg.naturalWidth;
      c.height = cutImg.naturalHeight;
      c.getContext("2d")?.drawImage(cutImg, 0, 0);
      const trimmed = trimCanvas(c);
      updateItem(item.id, { source: trimmed, sourceUrl: trimmed.toDataURL("image/png"), mode, status: "done" });
      toast(t.bgDone);
    } catch (e) {
      updateItem(item.id, { status: "error", error: (e as Error).message || t.bgFailed });
    }
  };

  /* --------------------------- v23 image crop --------------------------- */

  const measureMakerCropBox = () => {
    const img = cropImgRef.current;
    const wrap = cropWrapRef.current;
    if (!img || !wrap) return;
    setCropImgBox(measureContainBox(img, wrap));
  };
  useEffect(() => {
    if (!cropOpen) return;
    const onResize = () => measureMakerCropBox();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [cropOpen]);

  const openMakerCrop = () => {
    if (!selected) return;
    makerCrop.enableCrop();
    setCropOpen(true);
    requestAnimationFrame(() => measureMakerCropBox());
  };

  const getMakerCropSource = () => {
    const img = cropImgRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;
    return { el: img as unknown as CanvasImageSource, w: img.naturalWidth, h: img.naturalHeight };
  };

  // Crop the ORIGINAL at native resolution and replace the item's source
  // with it (new File + object URL, so AI/chroma removal re-runs on the
  // cropped photo). Zoom/rotation reset — they were tuned for the
  // uncropped image; the reset is undoable via the existing undo stack.
  const applyMakerCrop = async () => {
    if (!selected) return;
    try {
      const img = await loadImage(selected.originalUrl);
      const canvas = cropRegionToCanvas(img, img.naturalWidth, img.naturalHeight, makerCrop.crop);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!blob) { toast(t.errorGeneric, "err"); return; }
      const file = new File([blob], selected.file.name.replace(/\.[^.]+$/, "") + "-crop.png", { type: "image/png" });
      const url = URL.createObjectURL(file);
      const oldUrl = selected.originalUrl;
      updateItem(selected.id, {
        file,
        originalUrl: url,
        source: canvas,
        sourceUrl: canvas.toDataURL("image/png"),
        mode: "original",
        status: "done",
        style: { ...defaultStyle },
      }, true);
      if (oldUrl.startsWith("blob:")) URL.revokeObjectURL(oldUrl);
      setCropOpen(false);
      toast(t.makerCropApplied);
    } catch {
      toast(t.errorGeneric, "err");
    }
  };

  /* -------------------------------- editor -------------------------------- */

  const applyTemplate = (tpl: string) => {
    if (!selected) return;
    const base: StickerStyle = { ...selected.style };
    if (tpl === "white") Object.assign(base, { strokeWidth: 16, strokeColor: "#ffffff", shadow: false });
    if (tpl === "black") Object.assign(base, { strokeWidth: 16, strokeColor: "#111111", shadow: false });
    if (tpl === "neon") Object.assign(base, { strokeWidth: 13, strokeColor: "#25D366", shadow: true });
    if (tpl === "cartoon") Object.assign(base, { strokeWidth: 22, strokeColor: "#FFC531", shadow: true });
    if (tpl === "meme") Object.assign(base, { strokeWidth: 8, strokeColor: "#ffffff", shadow: false });
    if (tpl === "minimal") Object.assign(base, { strokeWidth: 0, shadow: false });
    updateItem(selected.id, { style: base }, true);
  };

  const addTextLayer = (text: string, emoji: boolean) => {
    if (!selected || !text) return;
    const layer: TextLayer = {
      id: layerSeq++,
      text,
      x: 256,
      y: emoji ? 256 : 448,
      size: emoji ? 110 : textSize,
      color: emoji ? "#ffffff" : textColor,
      emoji,
    };
    updateItem(selected.id, { texts: [...selected.texts, layer] }, true);
    setTextInput("");
  };

  const doUndo = () => {
    if (!selected) return;
    const prev = selected.undo[selected.undo.length - 1];
    if (!prev) return;
    updateItem(selected.id, {
      style: prev.style,
      texts: prev.texts,
      undo: selected.undo.slice(0, -1),
      redo: [...selected.redo, { style: selected.style, texts: selected.texts }],
    });
  };
  const doRedo = () => {
    if (!selected) return;
    const nxt = selected.redo[selected.redo.length - 1];
    if (!nxt) return;
    updateItem(selected.id, {
      style: nxt.style,
      texts: nxt.texts,
      redo: selected.redo.slice(0, -1),
      undo: [...selected.undo, { style: selected.style, texts: selected.texts }],
    });
  };

  /* ------------------------------ final export ----------------------------- */

  const finalBlob = async (item: MakerItem): Promise<Blob> => {
    if (!item.source) throw new Error("no source");
    const canvas = renderSticker(item.source, item.style, item.texts);
    return canvasToWebPBlob(canvas, item.style.quality);
  };

  const buildZipBlobLocal = async (): Promise<Blob> => {
    const files = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it) continue;
      const blob = await finalBlob(it);
      const { dataBase64 } = await fileToB64(blob);
      files.push({
        name: `${String(i + 1).padStart(2, "0")}.webp`,
        stickerName: it.name,
        emoji: it.emoji,
        dataBase64,
        mimeType: "image/webp",
        audio: null,
      });
    }
    const coverItem = items.find((i) => i.id === coverId) ?? items[0];
    let tray = null;
    if (coverItem) {
      const blob = await finalBlob(coverItem);
      const { dataBase64 } = await fileToB64(blob);
      tray = { dataBase64, mimeType: "image/webp" };
    }
    return buildPackZip({ packName: packName || "My Stickers", publisher: "StickerHub Maker", tray, files });
  };

  const exportZipLocal = async () => {
    if (items.length === 0) return;
    setBusy(true);
    try {
      const zip = await buildZipBlobLocal();
      downloadBlob(zip, `${(packName || "stickers").replace(/\s+/g, "-")}.zip`);
      toast(t.saved);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  /** Share the pack ZIP through the system share sheet so a sticker
   *  importer app can add it to WhatsApp; downloads as a fallback. */
  const shareZipWhatsApp = async () => {
    if (items.length === 0) return;
    setBusy(true);
    toast(t.sharePackPreparing);
    try {
      const zip = await buildZipBlobLocal();
      const filename = `${(packName || "stickers").replace(/\s+/g, "-")}.zip`;
      const file = new File([zip], filename, { type: "application/zip" });
      const outcome = await shareFiles([file], packName || "StickerHub");
      if (outcome === "shared") {
        toast(t.sharePackDone);
      } else if (outcome === "unsupported") {
        downloadBlob(zip, filename);
        toast(t.shareUnsupported, "err");
      }
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  const savePack = async (publishMode: "draft" | "publish") => {
    if (!packName.trim()) { toast(t.packName, "err"); setStep(4); return; }
    setBusy(true);
    try {
      const { packId } = await api.createPack({
        name: packName.trim(),
        description: packDesc.trim(),
        categoryId,
        publish: publishMode,
      });
      const ids: number[] = [];
      for (const it of items) {
        const blob = await finalBlob(it);
        if (blob.size > (settings?.maxStickerBytes ?? 2097152)) throw new Error(`${it.name}: ${t.fileTooBig}`);
        const { dataBase64 } = await fileToB64(blob);
        const { stickerId } = await api.addSticker({
          packId,
          name: it.name,
          emoji: it.emoji,
          dataBase64,
          mimeType: "image/webp",
          kind: "static",
          width: 512,
          height: 512,
        });
        ids.push(stickerId);
      }
      const coverIdx = Math.max(0, items.findIndex((i) => i.id === coverId));
      const coverStickerId = ids[coverIdx] ?? ids[0];
      if (coverStickerId) await api.updatePack({ packId, coverStickerId });
      queryClient.invalidateQueries();
      localStorage.removeItem("sh-maker-step");
      toast(publishMode === "draft" ? t.packSavedDraft : t.packPublished);
      go({ name: "pack", packId });
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  /* ---------------------------------- UI ---------------------------------- */

  const stepLabels = [t.step1, t.step2, t.step3, t.step4, t.step5];
  const canNext = step === 1 ? items.length > 0 : step === 4 ? packName.trim().length > 0 : true;

  const slider = (label: string, value: number, min: number, max: number, onChange: (v: number) => void, suffix = "") => (
    <label className="block">
      <span className="flex justify-between text-xs font-bold text-[var(--dim)]"><span>{label}</span><span>{value}{suffix}</span></span>
      <input type="range" min={min} max={max} step={1} value={value} aria-label={label} className="w-full" onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );

  return (
    <div className="fade-up mx-auto max-w-4xl">
      <h1 className="flex items-center gap-2 text-2xl font-black md:text-3xl">
        <Wand2 className="text-[#8EB69B]" /> {t.makerTitle}
      </h1>
      <p className="mt-1 text-sm text-[var(--dim)]">{t.makerSubtitle}</p>

      {/* Mode toggle: pack wizard vs sound sticker */}
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={() => setSoundMode(false)}
          className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold transition ${!soundMode ? "btn-primary" : "glass-soft"}`}
        >
          <Wand2 size={15} /> {t.soundModePack}
        </button>
        <button
          type="button"
          onClick={() => setSoundMode(true)}
          className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold transition ${soundMode ? "btn-primary" : "glass-soft"}`}
        >
          <Volume2 size={15} /> {t.soundModeSound}
        </button>
      </div>

      {soundMode ? (
        <div className="mt-5">
          <Suspense fallback={<div className="skeleton mt-5 h-64 w-full" />}>
            <SoundStickerMaker />
          </Suspense>
        </div>
      ) : (
        <>

      {/* Progress */}
      <div className="mt-6">
        <div className="flex items-center gap-1.5">
          {stepLabels.map((label, i) => {
            const n = i + 1;
            const active = n === step;
            const done = n < step;
            return (
              <button
                key={n}
                type="button"
                className="flex-1"
                onClick={() => { if (n < step || items.length > 0) setStep(n); }}
                aria-label={label}
              >
                <span className={`flex h-9 items-center justify-center gap-1 rounded-full text-[11px] font-black transition md:text-xs ${active ? "btn-accent" : done ? "bg-[#25D366] text-[#04150a]" : "glass-soft text-[var(--dim)]"}`}>
                  {done ? <Check size={13} /> : <span>{n}</span>}
                  <span className="hidden sm:inline">{label}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-gradient-to-l from-[#25D366] to-[#35577D] transition-[width]" style={{ width: `${(step / 5) * 100}%` }} />
        </div>
      </div>

      {/* STEP 1 — upload */}
      {step === 1 && (
        <div className="glass mt-5 rounded-3xl p-5">
          <div
            className="rounded-3xl border-2 border-dashed border-white/20 p-6 text-center"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const fs = e.dataTransfer.files;
              if (!fs) return;
              // 3.2: a dropped video opens the frame picker; images go
              // through the normal photo path.
              const vid = Array.from(fs).find((f) => f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name));
              if (vid) pickVideoFile(vid);
              else void addFiles(fs);
            }}
          >
            <ImagePlus size={34} className="mx-auto text-[#25D366]" />
            <p className="mt-2 text-sm font-extrabold">{t.dropHere}</p>
            <p className="mt-1 text-xs text-[var(--dim)]">{t.makerDropHint.replace("{max}", String(maxCount))}</p>
            <p className="mx-auto mt-2.5 flex max-w-md items-center justify-center gap-1.5 rounded-full bg-[#25D366]/12 px-3.5 py-1.5 text-xs font-bold text-[#8EB69B]">
              <ClipboardPaste size={14} className="shrink-0" /> {t.pasteHintImages}
            </p>
            <button type="button" className="btn-primary mt-3 rounded-full px-5 py-2 text-sm" onClick={() => fileRef.current?.click()}>
              {t.addFiles}
            </button>
            <button type="button" className="glass-soft mt-3 ms-2 rounded-full px-5 py-2 text-sm font-bold" onClick={() => videoInputRef.current?.click()}>
              <Film size={14} className="me-1 inline" /> {t.makerVideoAdd}
            </button>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" aria-label={t.addFiles}
              onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
            <input ref={videoInputRef} type="file" accept={VIDEO_ACCEPT} className="hidden" aria-label={t.makerVideoAdd}
              onChange={(e) => { pickVideoFile(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
          {/* 3.2 — video frame picker: scrub to a frame and capture it as
              a photo sticker. Opens automatically from ?video=1. */}
          {framePickerOpen && (
            <div className="mt-4 rounded-3xl border border-white/10 bg-white/5 p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-black"><Film size={15} className="me-1 inline text-[#25D366]" />{t.makerVideoTitle}</p>
                <button type="button" className="glass-soft rounded-full px-3 py-1.5 text-xs font-bold" onClick={() => setFramePickerOpen(false)}>
                  {t.makerVideoDone}
                </button>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.makerVideoHint}</p>
              {!videoUrl ? (
                <button type="button" className="btn-primary mt-3 rounded-full px-5 py-2 text-sm" onClick={() => videoInputRef.current?.click()}>
                  {t.makerVideoAdd}
                </button>
              ) : (
                <>
                  <div className="relative mx-auto mt-3 max-w-[480px] overflow-hidden rounded-2xl bg-black">
                    <video
                      ref={videoRef}
                      src={videoUrl}
                      className="max-h-[400px] w-full"
                      playsInline
                      muted
                      controls
                      preload="metadata"
                      onLoadedMetadata={(e) => { setVideoDuration(e.currentTarget.duration || 0); setFrameTime(0); }}
                      onTimeUpdate={(e) => setFrameTime(e.currentTarget.currentTime)}
                      onSeeked={(e) => setFrameTime(e.currentTarget.currentTime)}
                    />
                  </div>
                  <div className="mx-auto mt-3 max-w-[480px]">
                    <div className="flex items-center justify-between gap-2 text-xs font-bold">
                      <span>{t.makerVideoTitle}</span>
                      <span>{fmtVideoTime(frameTime)} / {fmtVideoTime(videoDuration)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, videoDuration - 0.05)}
                      step={0.1}
                      value={Math.min(frameTime, Math.max(0, videoDuration - 0.05))}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        setFrameTime(v);
                        const el = videoRef.current;
                        if (el) { try { el.currentTime = v; } catch { /* ignore */ } }
                      }}
                      className="mt-1 w-full"
                      aria-label={t.makerVideoTitle}
                    />
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                      <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" disabled={!videoDuration} onClick={() => void captureFrame()}>
                        {t.makerVideoUseFrame}
                      </button>
                      <button type="button" className="glass-soft rounded-full px-4 py-2.5 text-xs font-bold" onClick={() => videoInputRef.current?.click()}>
                        {t.makerVideoChange}
                      </button>
                      {framesCaptured > 0 && (
                        <span className="text-xs font-bold text-[#25D366]">{t.makerVideoFrames.replace("{n}", String(framesCaptured))}</span>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
          {items.length > 0 && (
            <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-6">
              {items.map((it, idx) => (
                <div
                  key={it.id}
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
                  className="group relative aspect-square overflow-hidden rounded-2xl border border-white/10"
                >
                  <img src={it.originalUrl} alt={it.name} className="h-full w-full object-cover" />
                  <button type="button" aria-label={t.delete} className="absolute start-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-[#dc2626] text-white opacity-90"
                    onClick={() => setItems((prev) => prev.filter((x) => x.id !== it.id))}>
                    <X size={12} />
                  </button>
                  <span className="absolute bottom-1 end-1 rounded-full bg-black/60 px-1.5 text-[10px] font-bold">{idx + 1}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* STEP 2 — background removal */}
      {step === 2 && (
        <div className="glass mt-5 rounded-3xl p-5">
          <div className="mb-4 flex flex-wrap gap-2">
            <button type="button" className="btn-accent rounded-full px-4 py-2 text-sm" disabled={!selected || selected.status === "processing"}
              onClick={() => { for (const it of items) void processItem(it, "ai"); }}>
              <Sparkles size={14} className="me-1 inline" />{t.removeBgAi} — {t.step2}
            </button>
            <button type="button" className="glass-soft rounded-full px-4 py-2 text-sm font-bold"
              onClick={() => { for (const it of items) void processItem(it, "chroma"); }}>
              <Eraser size={14} className="me-1 inline" />{t.removeBgChroma}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {items.map((it) => (
              <div key={it.id} className="glass-soft overflow-hidden rounded-2xl">
                <div className="checker relative aspect-square">
                  <img src={it.sourceUrl} alt={it.name} className="h-full w-full object-contain p-1.5" />
                  {it.status === "processing" && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm font-bold">{t.processing}</span>
                  )}
                </div>
                <div className="p-2">
                  <p className="line-clamp-1 text-xs font-bold">{it.name}</p>
                  {it.status === "error" && <p className="mt-0.5 text-[11px] font-bold text-[#f87171]">{it.error || t.bgFailed}</p>}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <button type="button" className="rounded-full bg-[#35577D]/30 px-2 py-1 text-[11px] font-bold" disabled={it.status === "processing"} onClick={() => void processItem(it, "ai")}>
                      AI
                    </button>
                    <button type="button" className="glass-soft rounded-full px-2 py-1 text-[11px] font-bold" disabled={it.status === "processing"} onClick={() => void processItem(it, "chroma")}>
                      {t.removeBgChroma.split(" ")[0]}
                    </button>
                    <button type="button" className="glass-soft rounded-full px-2 py-1 text-[11px] font-bold" onClick={() => void processItem(it, "original")}>
                      {t.keepOriginal}
                    </button>
                    {it.status === "error" && (
                      <button type="button" className="rounded-full bg-[#dc2626]/70 px-2 py-1 text-[11px] font-bold text-white" onClick={() => void processItem(it, "ai")}>
                        {t.retry}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* STEP 3 — editor */}
      {step === 3 && selected && cropOpen && (
        <div className="glass mt-5 rounded-3xl p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-black">{t.makerCropTitle}</p>
            <button type="button" className="glass-soft rounded-full px-3 py-1.5 text-xs font-bold" onClick={() => setCropOpen(false)}>
              {t.makerCropCancel}
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.makerCropHint}</p>
          <div ref={cropWrapRef} className="checker relative mx-auto mt-3 max-w-[440px] overflow-hidden rounded-2xl">
            <img
              ref={cropImgRef}
              src={selected.originalUrl}
              alt={selected.name}
              className="max-h-[480px] w-full object-contain"
              onLoad={(e) => {
                setCropImgSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
                setCropImgTick((v) => v + 1);
                requestAnimationFrame(() => measureMakerCropBox());
              }}
            />
            {cropImgBox.width > 0 && (
              <CropOverlay
                box={cropImgBox}
                crop={makerCrop.crop}
                aspect={makerCrop.cropAspect}
                frameWidth={cropImgSize.w}
                frameHeight={cropImgSize.h}
                onChange={makerCrop.setCrop}
                onNudge={makerCrop.nudge}
                onHoverPoint={setMakerMagnifierAt}
                labels={{ area: t.cropAreaLabel, move: t.cropMoveLabel, resize: t.cropResizeLabel }}
              />
            )}
          </div>
          <div className="mx-auto mt-3 flex max-w-[440px] flex-wrap gap-1.5">
            {CROP_ASPECTS.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => makerCrop.applyCropAspect(a.id)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${makerCrop.cropAspect === a.id ? "bg-[#25D366] text-[#0B1020]" : "glass-soft"}`}
              >
                {a.id === "free" ? t.soundCropFree : a.id === "1:1" ? t.soundCropSquare : a.id === "9:16" ? t.soundCropPortrait : t.soundCropClassic}
              </button>
            ))}
          </div>
          <div className="mx-auto mt-3 grid max-w-[440px] grid-cols-4 gap-2 text-xs font-bold">
            {([
              ["x", t.soundCropX, Math.round(makerCrop.crop.x * 1000) / 10, (v: number) => makerCrop.setCropField("x", v)],
              ["y", t.soundCropY, Math.round(makerCrop.crop.y * 1000) / 10, (v: number) => makerCrop.setCropField("y", v)],
              ["w", t.soundCropW, Math.round(makerCrop.crop.w * 1000) / 10, (v: number) => makerCrop.setCropField("w", v)],
              ["h", t.soundCropH, Math.round(makerCrop.crop.h * 1000) / 10, (v: number) => makerCrop.setCropField("h", v)],
            ] as const).map(([key, label, value, set]) => (
              <label key={key} className="block">
                <span className="text-[var(--dim)]">{label}</span>
                <span className="mt-1 flex items-center gap-1">
                  <input
                    type="number"
                    min={key === "w" || key === "h" ? 5 : 0}
                    max={100}
                    step={0.1}
                    value={value}
                    onChange={(e) => set(parseFloat(e.target.value))}
                    className="w-full min-w-0 rounded-lg border border-white/15 bg-white/5 px-1 py-1 text-center text-xs"
                    aria-label={label}
                  />
                  <span className="text-[var(--dim)]">{t.soundCropPercent}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex items-start justify-center gap-4">
            <div className="text-center">
              <CropPreviewCanvas
                getSource={getMakerCropSource}
                crop={makerCrop.crop}
                redrawKey={cropImgTick}
                className="h-28 w-28 rounded-xl border border-white/15 bg-black object-contain"
              />
              <p className="mt-1 text-[11px] font-bold text-[var(--dim)]">{t.cropPreview}</p>
            </div>
            <div className="text-center">
              <CropMagnifier
                getSource={getMakerCropSource}
                center={makerMagnifierAt ?? { x: makerCrop.crop.x + makerCrop.crop.w / 2, y: makerCrop.crop.y + makerCrop.crop.h / 2 }}
                crop={makerCrop.crop}
                redrawKey={cropImgTick}
                className="h-20 w-[150px] rounded-xl border border-white/15 bg-black"
              />
              <p className="mt-1 text-[11px] font-bold text-[var(--dim)]">{t.cropMagnifier}</p>
            </div>
          </div>
          <p className="mt-2 text-center text-[11px] leading-relaxed text-[var(--dim)]">{t.cropSafeHint}</p>
          <p className="mt-1 text-center text-[11px] leading-relaxed text-[var(--dim)]">{t.cropKeysHint}</p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" onClick={() => void applyMakerCrop()}>
              {t.makerCropApply}
            </button>
            <button type="button" className="glass-soft rounded-full px-5 py-2.5 text-sm font-bold" onClick={() => setCropOpen(false)}>
              {t.makerCropCancel}
            </button>
          </div>
        </div>
      )}
      {step === 3 && selected && (
        <div className="mt-5 grid gap-4 md:grid-cols-[1fr_320px]">
          <div className="glass rounded-3xl p-4">
            <div className="checker relative mx-auto aspect-square w-full max-w-[440px] overflow-hidden rounded-3xl">
              <img src={compare ? selected.originalUrl : selected.finalUrl || selected.sourceUrl} alt={selected.name} className="h-full w-full object-contain" />
              <span className="absolute bottom-2 start-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold">512×512 WebP</span>
              {selected.finalSize > 0 && <span className="absolute bottom-2 end-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold">{t.finalSize}: {formatBytes(selected.finalSize)}</span>}
            </div>
            {selected.finalSize > 100 * 1024 && (
              <p className="mx-auto mt-2 max-w-[440px] rounded-xl bg-[#FFC531]/15 px-3 py-2 text-center text-xs font-bold text-[#FFC531]">{t.tooLargeWarn}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
              {items.map((it) => (
                <button key={it.id} type="button" onClick={() => setSelectedId(it.id)} aria-label={it.name}
                  className={`h-14 w-14 overflow-hidden rounded-xl border-2 ${selected.id === it.id ? "border-[#25D366]" : "border-white/10"}`}>
                  <img src={it.finalUrl || it.sourceUrl} alt="" className="checker h-full w-full object-contain" />
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-center gap-2">
              <button type="button" className="glass-soft flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold" onClick={doUndo} disabled={selected.undo.length === 0}>
                <Undo2 size={13} /> {t.undo}
              </button>
              <button type="button" className="glass-soft flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold" onClick={doRedo} disabled={selected.redo.length === 0}>
                <Redo2 size={13} /> {t.redo}
              </button>
              <button type="button" className="glass-soft rounded-full px-3 py-1.5 text-xs font-bold"
                onClick={() => updateItem(selected.id, { style: { ...defaultStyle }, texts: [] }, true)}>
                {t.reset}
              </button>
              <button type="button" className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold ${compare ? "btn-primary" : "glass-soft"}`}
                onClick={() => setCompare((v) => !v)}>
                <Eye size={13} /> {t.compare}
              </button>
              <button type="button" className="glass-soft flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold" onClick={openMakerCrop}>
                <Crop size={13} /> {t.makerCropTitle}
              </button>
            </div>
          </div>

          <div className="glass max-h-[720px] overflow-y-auto rounded-3xl p-4">
            <h2 className="flex items-center gap-1.5 text-sm font-black"><Layers size={15} /> {t.editorTools}</h2>
            <div className="mt-3 space-y-3">
              {slider(t.zoom, Math.round(selected.style.scale * 100), 40, 100, (v) => updateItem(selected.id, { style: { ...selected.style, scale: v / 100 } }, true), "%")}
              {slider(t.rotate, selected.style.rotation, -45, 45, (v) => updateItem(selected.id, { style: { ...selected.style, rotation: v } }, true), "°")}
              {slider("X", selected.style.offsetX, -160, 160, (v) => updateItem(selected.id, { style: { ...selected.style, offsetX: v } }, true))}
              {slider("Y", selected.style.offsetY, -160, 160, (v) => updateItem(selected.id, { style: { ...selected.style, offsetY: v } }, true))}
              {slider(t.strokeWidth, selected.style.strokeWidth, 0, 36, (v) => updateItem(selected.id, { style: { ...selected.style, strokeWidth: v } }, true), "px")}
              <label className="flex items-center justify-between text-xs font-bold text-[var(--dim)]">
                <span>{t.strokeColor}</span>
                <input type="color" value={selected.style.strokeColor} aria-label={t.strokeColor} className="h-8 w-12 cursor-pointer rounded-lg bg-transparent"
                  onChange={(e) => updateItem(selected.id, { style: { ...selected.style, strokeColor: e.target.value } }, true)} />
              </label>
              <label className="flex cursor-pointer items-center justify-between text-xs font-bold text-[var(--dim)]">
                <span>{t.shadow}</span>
                <input type="checkbox" checked={selected.style.shadow} aria-label={t.shadow} className="h-5 w-5 accent-[#25D366]"
                  onChange={(e) => updateItem(selected.id, { style: { ...selected.style, shadow: e.target.checked } }, true)} />
              </label>
              {slider(t.quality, Math.round(selected.style.quality * 100), 50, 100, (v) => updateItem(selected.id, { style: { ...selected.style, quality: v / 100 } }, true), "%")}
            </div>

            <h3 className="mt-5 text-xs font-black text-[var(--dim)]">{t.templates}</h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {([
                ["white", t.tplWhite], ["black", t.tplBlack], ["neon", t.tplNeon],
                ["cartoon", t.tplCartoon], ["meme", t.tplMeme], ["minimal", t.tplMinimal],
              ] as const).map(([key, label]) => (
                <button key={key} type="button" className="glass-soft rounded-full px-3 py-1.5 text-xs font-bold" onClick={() => applyTemplate(key)}>
                  {label}
                </button>
              ))}
            </div>

            <h3 className="mt-5 text-xs font-black text-[var(--dim)]">{t.textLabel}</h3>
            <div className="mt-2 flex gap-1.5">
              <input value={textInput} onChange={(e) => setTextInput(e.target.value)} placeholder={t.textLabel} aria-label={t.textLabel} maxLength={30}
                className="glass-soft min-w-0 flex-1 rounded-xl px-3 py-2 text-sm outline-none" />
              <input type="color" value={textColor} aria-label={t.textColor} className="h-9 w-10 cursor-pointer rounded-lg bg-transparent" onChange={(e) => setTextColor(e.target.value)} />
              <button type="button" className="btn-primary rounded-xl px-3 text-sm" onClick={() => addTextLayer(textInput.trim(), false)} disabled={!textInput.trim()}>
                {t.addText}
              </button>
            </div>
            {slider(t.textSize, textSize, 20, 90, setTextSize, "px")}
            <div className="mt-2 flex flex-wrap gap-1">
              {EMOJIS.map((e) => (
                <button key={e} type="button" className="glass-soft flex h-9 w-9 items-center justify-center rounded-xl text-lg" onClick={() => addTextLayer(e, true)} aria-label={`emoji ${e}`}>
                  {e}
                </button>
              ))}
            </div>

            {selected.texts.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {selected.texts.map((layer) => (
                  <div key={layer.id} className="glass-soft flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-bold">
                    <span className="min-w-0 flex-1 truncate">{layer.text}</span>
                    <input type="range" min={40} max={472} value={layer.y} aria-label="Y" className="w-20"
                      onChange={(e) => updateItem(selected.id, { texts: selected.texts.map((x) => (x.id === layer.id ? { ...x, y: Number(e.target.value) } : x)) }, true)} />
                    <button type="button" aria-label={t.delete} className="text-[#f87171]" onClick={() => updateItem(selected.id, { texts: selected.texts.filter((x) => x.id !== layer.id) }, true)}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP 4 — pack details */}
      {step === 4 && (
        <div className="glass mt-5 rounded-3xl p-5">
          <label className="block text-sm font-bold" htmlFor="mk-name">{t.packName}</label>
          <input {...FIELDS.createPack.name} id="mk-name" value={packName} onChange={(e) => setPackName(e.target.value)}
            className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none" placeholder={t.packName} />
          <label className="mt-4 block text-sm font-bold" htmlFor="mk-desc">{t.packDesc}</label>
          <textarea {...FIELDS.createPack.description} id="mk-desc" value={packDesc} onChange={(e) => setPackDesc(e.target.value)} rows={2}
            className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none" />
          <label className="mt-4 block text-sm font-bold" htmlFor="mk-cat">{t.packCategory}</label>
          <select id="mk-cat" value={categoryId ?? ""} onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}
            className="glass-soft mt-1.5 w-full rounded-2xl px-3.5 py-2.5 text-sm outline-none">
            <option value="">—</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{lang === "ar" ? c.nameAr : c.nameEn}</option>)}
          </select>
          <p className="mt-5 text-sm font-bold">{t.chooseCover}</p>
          <div className="mt-3 space-y-2">
            {items.map((it, idx) => (
              <div key={it.id} className="glass-soft flex items-center gap-3 rounded-2xl p-2">
                <img src={it.finalUrl || it.sourceUrl} alt="" className="checker h-14 w-14 shrink-0 rounded-xl object-contain" />
                <input {...FIELDS.addSticker.name} value={it.name} onChange={(e) => updateItem(it.id, { name: e.target.value })} aria-label={t.stickerName}
                  className="min-w-0 flex-1 rounded-lg bg-white/5 px-2.5 py-2 text-sm font-bold outline-none" />
                <input value={it.emoji} onChange={(e) => updateItem(it.id, { emoji: e.target.value.slice(0, 2) })} aria-label={t.emojiLabel}
                  className="w-12 rounded-lg bg-white/5 px-1.5 py-2 text-center text-base outline-none" />
                <button type="button" aria-label="up" className="glass-soft flex h-8 w-8 items-center justify-center rounded-full" disabled={idx === 0}
                  onClick={() => setItems((prev) => { const c = [...prev]; const [m] = c.splice(idx, 1); if (m) c.splice(idx - 1, 0, m); return c; })}>
                  <ArrowUp size={14} />
                </button>
                <button type="button" aria-label="down" className="glass-soft flex h-8 w-8 items-center justify-center rounded-full" disabled={idx === items.length - 1}
                  onClick={() => setItems((prev) => { const c = [...prev]; const [m] = c.splice(idx, 1); if (m) c.splice(idx + 1, 0, m); return c; })}>
                  <ArrowDown size={14} />
                </button>
                <button type="button" className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-black ${coverId === it.id ? "btn-primary" : "glass-soft"}`}
                  onClick={() => setCoverId(it.id)}>
                  {t.cover}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* STEP 5 — preview & export */}
      {step === 5 && (
        <div className="glass mt-5 rounded-3xl p-5">
          <h2 className="text-lg font-black">{packName || "—"} · {items.length} {t.stickersCount}</h2>
          {packDesc && <p className="mt-1 text-sm text-[var(--dim)]">{packDesc}</p>}
          <div className="mt-4 grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
            {items.map((it) => (
              <div key={it.id} className="glass-soft overflow-hidden rounded-2xl">
                <div className="checker relative aspect-square">
                  <img src={it.finalUrl || it.sourceUrl} alt={it.name} className="h-full w-full object-contain p-1.5" />
                  {coverId === it.id && <span className="absolute bottom-1 start-1 rounded-full bg-[#25D366] px-1.5 py-0.5 text-[10px] font-black text-[#04150a]">{t.cover}</span>}
                </div>
                <p className="line-clamp-1 px-2 py-1.5 text-center text-xs font-bold">{it.name} {it.emoji}</p>
              </div>
            ))}
          </div>
          <div className="glass-soft mt-4 rounded-2xl p-3">
            <p className="text-sm leading-relaxed text-[#CBD5E1]">{t.importSteps}</p>
            <ImporterApps />
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="btn-primary flex items-center gap-2 rounded-full px-5 py-3 text-sm" disabled={busy} onClick={() => void shareZipWhatsApp()}>
              <Send size={16} /> {t.addToWhatsApp}
            </button>
            <button type="button" className="btn-accent flex items-center gap-2 rounded-full px-5 py-3 text-sm" disabled={busy} onClick={() => void exportZipLocal()}>
              <Download size={16} /> {t.exportZip}
            </button>
            <button type="button" className="glass-soft flex items-center gap-2 rounded-full px-5 py-3 text-sm font-bold" disabled={busy} onClick={() => void savePack("draft")}>
              <Save size={16} /> {t.saveDraft}
            </button>
            <button type="button" className="btn-primary flex items-center gap-2 rounded-full px-5 py-3 text-sm" disabled={busy} onClick={() => void savePack("publish")}>
              <Send size={16} /> {busy ? t.processing : t.publishPack}
            </button>
          </div>
        </div>
      )}

      {/* Nav */}
      <div className="mt-6 flex items-center justify-between">
        <button type="button" className="glass-soft flex items-center gap-1 rounded-full px-5 py-2.5 text-sm font-bold disabled:opacity-40" disabled={step === 1}
          onClick={() => setStep((s) => Math.max(1, s - 1))}>
          {lang === "ar" ? <ChevronRight size={16} /> : <ChevronLeft size={16} />} {t.back}
        </button>
        <span className="text-xs font-bold text-[var(--dim)]">{step} / 5 — {stepLabels[step - 1]}</span>
        <button type="button" className="btn-primary flex items-center gap-1 rounded-full px-5 py-2.5 text-sm disabled:opacity-40" disabled={step === 5 || !canNext}
          onClick={() => setStep((s) => Math.min(5, s + 1))}>
          {t.next} {lang === "ar" ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
        </button>
      </div>
      </>
      )}
    </div>
  );
}
