// Shared client state: language/direction, toasts, confirm dialog, and helpers
// (file validation by magic bytes, canvas sticker processing, ZIP export).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type ApiResponse } from "./api";
import { dicts, type Dict, type Lang } from "./i18n";

export type Pack = ApiResponse<typeof api, "listPacks">["packs"][number];
export type Sticker = ApiResponse<typeof api, "listStickers">["stickers"][number];
export type Category = ApiResponse<typeof api, "getBootstrap">["categories"][number];
export type Settings = ApiResponse<typeof api, "getBootstrap">["settings"];
export type BootstrapUser = ApiResponse<typeof api, "getBootstrap">["user"];

export type Route =
  | { name: "home" }
  | { name: "explore"; categoryId?: number | null; query?: string }
  | { name: "gallery" }
  | { name: "pack"; packId: number; addToWhatsApp?: boolean }
  | { name: "upload" }
  | { name: "maker"; sound?: boolean; video?: boolean }
  | { name: "categories" }
  // v34 (Phase 4.1): public creator profile — /creator/<profile uuid>.
  | { name: "creator"; userId: string }
  | { name: "profile"; tab?: "mine" | "favorites" | "following" }
  | { name: "admin" }
  | { name: "notFound" };

/** Parse a URL (pathname + search) into a route; unknown paths → notFound. */
export function parseRoute(pathname: string, search: string): Route {
  const path = pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(search);
  if (path === "/") return { name: "home" };
  if (path === "/explore") {
    const rawCat = params.get("category");
    const catNum = rawCat === null ? null : Number(rawCat);
    return {
      name: "explore",
      categoryId: catNum !== null && Number.isFinite(catNum) ? catNum : null,
      query: params.get("q") ?? undefined,
    };
  }
  if (path === "/gallery") return { name: "gallery" };
  const packMatch = /^\/pack\/(\d+)$/.exec(path);
  if (packMatch) {
    // ?addToWhatsApp=1 is the companion app's App Link arrival: the browser
    // loaded this URL, which means the app did NOT intercept it. The pack
    // page reads the flag and shows the honest "couldn't open the app"
    // panel instead of any fake success state.
    return { name: "pack", packId: Number(packMatch[1]), addToWhatsApp: params.get("addToWhatsApp") === "1" || undefined };
  }
  if (path === "/upload") return { name: "upload" };
  // 3.2: ?video=1 opens the Maker's video frame picker (pick video →
  // scrub to a frame → capture it as a photo sticker). ?sound=1 is the
  // SoundMaker mode; the two flags never combine.
  if (path === "/maker") return { name: "maker", sound: params.get("sound") === "1", video: params.get("video") === "1" };
  if (path === "/categories") return { name: "categories" };
  // v34 (Phase 4.1): /creator/<uuid> — a non-uuid id is not a creator
  // URL at all, so it falls through to notFound like any unknown path.
  const creatorMatch = /^\/creator\/([0-9a-fA-F-]{36})$/.exec(path);
  if (creatorMatch) return { name: "creator", userId: creatorMatch[1]!.toLowerCase() };
  if (path === "/profile") {
    // 2.1: deep-linkable profile tab (?tab=favorites opens the favorites
    // view; ?tab=following opens the following list — v34, Phase 4.1;
    // anything else falls back to "mine").
    const tab = params.get("tab");
    return { name: "profile", tab: tab === "favorites" || tab === "following" ? tab : undefined };
  }
  if (path === "/admin") return { name: "admin" };
  return { name: "notFound" };
}

/** Canonical URL string for a route. The current ?lang= param (if any) is
 *  carried over so links and pushState stay in the same language; the
 *  notFound route has no URL of its own and maps to "/". */
export function routeUrl(route: Route): string {
  const lang = new URLSearchParams(window.location.search).get("lang");
  const params = new URLSearchParams();
  if (lang === "ar" || lang === "en") params.set("lang", lang);
  const withParams = (base: string, extra?: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params);
    extra?.(p);
    const qs = p.toString();
    return qs ? `${base}?${qs}` : base;
  };
  switch (route.name) {
    case "home":
      return withParams("/");
    case "explore":
      return withParams("/explore", (p) => {
        if (route.categoryId) p.set("category", String(route.categoryId));
        if (route.query) p.set("q", route.query);
      });
    case "gallery":
      return withParams("/gallery");
    case "pack":
      return withParams(`/pack/${route.packId}`, (p) => {
        if (route.addToWhatsApp) p.set("addToWhatsApp", "1");
      });
    case "upload":
      return withParams("/upload");
    case "maker":
      return withParams("/maker", (p) => {
        if (route.sound) p.set("sound", "1");
        if (route.video) p.set("video", "1");
      });
    case "categories":
      return withParams("/categories");
    case "creator":
      return withParams(`/creator/${route.userId}`);
    case "profile":
      return withParams("/profile", (p) => {
        if (route.tab === "favorites") p.set("tab", "favorites");
        if (route.tab === "following") p.set("tab", "following");
      });
    case "admin":
      return withParams("/admin");
    case "notFound":
      return withParams("/");
  }
}

export type GallerySticker = ApiResponse<typeof api, "getGallery">["stickers"][number];

interface Toast {
  id: number;
  text: string;
  kind: "ok" | "err";
}

interface AppState {
  lang: Lang;
  t: Dict;
  dir: "rtl" | "ltr";
  setLang: (l: Lang) => void;
  route: Route;
  go: (r: Route) => void;
  toast: (text: string, kind?: "ok" | "err") => void;
  confirm: (text: string) => Promise<boolean>;
  user: BootstrapUser | null;
  categories: Category[];
  settings: Settings | null;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside provider");
  return v;
}

export function AppProvider({
  children,
  user,
  categories,
  settings,
}: {
  children: ReactNode;
  user: BootstrapUser | null;
  categories: Category[];
  settings: Settings | null;
}) {
  // Language: ?lang=ar|en in the URL wins (so the hreflang alternate URLs
  // are real), then the saved preference, then Arabic by default.
  const [lang, setLangState] = useState<Lang>(() => {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (param === "ar" || param === "en") return param;
    return (localStorage.getItem("sh-lang") as Lang) || "ar";
  });
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname, window.location.search));
  const [toasts, setToasts] = useState<Toast[]>([]);
  const confirmRef = useRef<{ resolve: (v: boolean) => void; text: string } | null>(null);
  const [, force] = useState(0);

  // Browser Back/Forward: re-parse the route from the URL.
  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname, window.location.search));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const setLang = useCallback((l: Lang) => {
    localStorage.setItem("sh-lang", l);
    // Keep the URL in sync so a refresh after toggling keeps the language.
    const url = new URL(window.location.href);
    url.searchParams.set("lang", l);
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    setLangState(l);
  }, []);

  const go = useCallback((r: Route) => {
    const url = routeUrl(r);
    if (url !== window.location.pathname + window.location.search) {
      window.history.pushState(null, "", url);
    }
    setRoute(r);
    window.scrollTo({ top: 0 });
  }, []);

  const toast = useCallback((text: string, kind: "ok" | "err" = "ok") => {
    const id = Date.now() + Math.random();
    // Don't stack the same message twice while it's still visible.
    setToasts((prev) => (prev.some((x) => x.text === text && x.kind === kind) ? prev : [...prev, { id, text, kind }]));
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 3400);
  }, []);

  const confirm = useCallback((text: string) => {
    return new Promise<boolean>((resolve) => {
      confirmRef.current = { resolve, text };
      force((n) => n + 1);
    });
  }, []);

  const value = useMemo<AppState>(
    () => ({
      lang,
      t: dicts[lang],
      dir: lang === "ar" ? "rtl" : "ltr",
      setLang,
      route,
      go,
      toast,
      confirm,
      user,
      categories,
      settings,
    }),
    [lang, route, go, toast, confirm, setLang, user, categories, settings],
  );

  const pending = confirmRef.current;

  return (
    <Ctx.Provider value={value}>
      {children}
      {/* Toasts */}
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[90] flex flex-col items-center gap-2 px-4 md:bottom-6">
        {toasts.map((x) => (
          <div
            key={x.id}
            className={`toast-in pointer-events-auto rounded-full px-4 py-2 text-sm font-bold shadow-xl ${
              x.kind === "ok" ? "bg-[#25D366] text-[#04150a]" : "bg-[#dc2626] text-white"
            }`}
          >
            {x.text}
          </div>
        ))}
      </div>
      {/* Confirm dialog */}
      {pending && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/60 p-4">
          <div className="glass fade-up w-full max-w-sm rounded-3xl p-5">
            <p className="text-base font-bold">{pending.text}</p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                className="flex-1 rounded-xl bg-[#dc2626] px-4 py-2.5 font-bold text-white"
                onClick={() => {
                  pending.resolve(true);
                  confirmRef.current = null;
                  force((n) => n + 1);
                }}
              >
                {dicts[lang].confirmDelete}
              </button>
              <button
                type="button"
                className="glass-soft flex-1 rounded-xl px-4 py-2.5 font-bold"
                onClick={() => {
                  pending.resolve(false);
                  confirmRef.current = null;
                  force((n) => n + 1);
                }}
              >
                {dicts[lang].cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

/* ---------------------------------- files ---------------------------------- */

export function fileToB64(file: Blob): Promise<{ dataBase64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve({ dataBase64: result.slice(comma + 1), mimeType: file.type || "application/octet-stream" });
    };
    reader.onerror = () => reject(new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

export async function sniffImageKind(file: Blob): Promise<{ ok: boolean; kind: "static" | "animated"; mime: string }> {
  const buf = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isWebp =
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  if (isPng) return { ok: true, kind: "static", mime: "image/png" };
  if (isJpeg) return { ok: true, kind: "static", mime: "image/jpeg" };
  if (isWebp) {
    const full = new Uint8Array(await file.arrayBuffer());
    let animated = false;
    const limit = Math.min(full.length - 4, 200000);
    for (let i = 0; i < limit; i++) {
      if (full[i] === 0x41 && full[i + 1] === 0x4e && full[i + 2] === 0x49 && full[i + 3] === 0x4d) {
        animated = true;
        break;
      }
    }
    return { ok: true, kind: animated ? "animated" : "static", mime: "image/webp" };
  }
  return { ok: false, kind: "static", mime: file.type };
}

/** Allow-list for pack ZIP links stored in the DB: only https: URLs on our
 *  own Supabase project host or the Worker origin. Anything else (notably
 *  a `javascript:` URL a malicious pack owner could store) returns null so
 *  the caller renders plain text instead of a link (v18/F8a). */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "hub.stikora.workers.dev" || host.endsWith(".supabase.co")) return url;
  return null;
}

/**
 * Clipboard paste (Ctrl+V) for upload zones: while `enabled`, any paste that
 * carries files (a copied image, sticker or audio file) is routed to
 * `onFiles` instead of being lost. Pastes of plain text are untouched, and
 * the files go through the exact same validation/preview path as files
 * picked or dropped, because callers pass them to the same add-files handler.
 */
export function usePasteFiles(onFiles: (files: File[]) => void, enabled = true) {
  const ref = useRef(onFiles);
  ref.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const files = Array.from(dt.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      ref.current(files);
    };
    document.addEventListener("paste", handler);
    return () => document.removeEventListener("paste", handler);
  }, [enabled]);
}

export function sniffAudioOk(file: File): boolean {
  return ["audio/mpeg", "audio/mp3", "audio/ogg", "audio/webm", "video/webm"].includes(file.type) || /\.(mp3|ogg|webm)$/i.test(file.name);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function downloadUrl(url: string, filename: string) {
  const res = await fetch(url);
  const blob = await res.blob();
  downloadBlob(blob, filename);
}

export function whatsAppShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/* --------------------- WhatsApp file sharing (Web Share) -------------------- */
/*
 * WhatsApp has no web API that installs a sticker pack directly: packs enter
 * WhatsApp only through a sticker importer app (WAStickerApps on Android,
 * Sticker Maker Studio on iOS) or WhatsApp's own in-chat sticker creator.
 * The honest, working routes this app uses:
 *  1. Share the real files (pack ZIP / sticker WebP) through the system
 *     share sheet (Web Share API Level 2) — the user picks the importer app
 *     (or WhatsApp itself for a single sticker) and finishes there.
 *  2. Fall back to downloading the files plus step-by-step import guidance.
 *  3. wa.me text shares for telling friends about a pack.
 */

export function canShareFiles(files: File[]): boolean {
  try {
    return typeof navigator !== "undefined" && "canShare" in navigator && navigator.canShare({ files });
  } catch {
    return false;
  }
}

export type ShareOutcome = "shared" | "aborted" | "unsupported";

export async function shareFiles(files: File[], text: string): Promise<ShareOutcome> {
  if (!canShareFiles(files)) return "unsupported";
  try {
    await navigator.share({ files, text });
    return "shared";
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return "aborted";
    return "unsupported";
  }
}

export async function fetchFile(url: string, filename: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("fetch failed");
  const blob = await res.blob();
  return new File([blob], filename, { type: blob.type || "image/webp" });
}

export function isIOSDevice(): boolean {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function isAndroidDevice(): boolean {
  return /Android/i.test(navigator.userAgent);
}

/** Sticker importer apps that can add a pack ZIP's WebP files to WhatsApp.
 *  Store URLs verified from live store listings (see DATA-PLAN.md). */
export const IMPORTER_APPS: Array<{ name: string; android: string | null; ios: string | null }> = [
  {
    name: "Sticker Maker",
    android: "https://play.google.com/store/apps/details?id=com.stickify.stickermaker&hl=en",
    ios: "https://apps.apple.com/us/app/sticker-maker-studio/id1443326857",
  },
  {
    name: "WSTicK",
    android: "https://play.google.com/store/apps/details?id=com.wstick.hk&pcampaignid=web_share",
    ios: null,
  },
];

/* --------------------------- canvas sticker engine --------------------------- */

export interface StickerStyle {
  scale: number; // 0.4..1 of canvas
  offsetX: number; // -200..200 px on 512 canvas
  offsetY: number;
  rotation: number; // degrees
  strokeWidth: number; // 0..40
  strokeColor: string;
  shadow: boolean;
  quality: number; // 0.5..1
}

export const defaultStyle: StickerStyle = {
  scale: 0.92,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
  strokeWidth: 0,
  strokeColor: "#ffffff",
  shadow: false,
  quality: 0.92,
};

export interface TextLayer {
  id: number;
  text: string;
  x: number; // 0..512
  y: number;
  size: number;
  color: string;
  emoji: boolean;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image load failed"));
    img.src = src;
  });
}

/** Trim fully transparent borders; returns a canvas of the subject only. */
export function trimCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = src.getContext("2d");
  if (!ctx) return src;
  const { width, height } = src;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3] ?? 0;
      if (a > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return src;
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")?.drawImage(src, minX, minY, w, h, 0, 0, w, h);
  return out;
}

/** Chroma-key background removal: flood fill from edges removing near-bg colors. */
export function chromaRemove(img: HTMLImageElement, tolerance = 42): HTMLCanvasElement {
  const maxSide = 640;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  const d = imageData.data;
  const px = (x: number, y: number) => (y * w + x) * 4;
  // Sample background color from the four corners (average).
  const corners = [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)];
  let br = 0, bg = 0, bb = 0;
  for (const c of corners) {
    br += d[c] ?? 0;
    bg += d[c + 1] ?? 0;
    bb += d[c + 2] ?? 0;
  }
  br /= 4; bg /= 4; bb /= 4;
  const dist = (i: number) => {
    const dr = (d[i] ?? 0) - br;
    const dg = (d[i + 1] ?? 0) - bg;
    const db = (d[i + 2] ?? 0) - bb;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };
  const visited = new Uint8Array(w * h);
  const queue: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (visited[idx]) return;
    visited[idx] = 1;
    if (dist(px(x, y)) <= tolerance) queue.push(idx);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (queue.length) {
    const idx = queue.pop() as number;
    const x = idx % w;
    const y = Math.floor(idx / w);
    const i = px(x, y);
    const dd = dist(i);
    d[i + 3] = dd > tolerance * 0.75 ? Math.round(255 * ((dd / tolerance) - 0.75) * 4) : 0;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
  ctx.putImageData(imageData, 0, 0);
  return trimCanvas(canvas);
}

function drawWithStroke(
  ctx: CanvasRenderingContext2D,
  src: HTMLCanvasElement,
  cx: number,
  cy: number,
  drawW: number,
  drawH: number,
  style: StickerStyle,
) {
  const sw = style.strokeWidth;
  if (sw <= 0) {
    if (style.shadow) {
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 8;
      ctx.drawImage(src, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(src, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
    }
    return;
  }
  // Build silhouette mask from alpha, dilate by stroking the mask repeatedly.
  const pad = sw + 4;
  const mask = document.createElement("canvas");
  mask.width = Math.ceil(drawW) + pad * 2;
  mask.height = Math.ceil(drawH) + pad * 2;
  const mctx = mask.getContext("2d");
  if (!mctx) return;
  mctx.drawImage(src, pad, pad, drawW, drawH);
  const mdata = mctx.getImageData(0, 0, mask.width, mask.height);
  const md = mdata.data;
  const color = style.strokeColor;
  const cr = parseInt(color.slice(1, 3), 16);
  const cg = parseInt(color.slice(3, 5), 16);
  const cb = parseInt(color.slice(5, 7), 16);
  for (let i = 0; i < md.length; i += 4) {
    if ((md[i + 3] ?? 0) > 10) {
      md[i] = cr; md[i + 1] = cg; md[i + 2] = cb; md[i + 3] = 255;
    } else {
      md[i + 3] = 0;
    }
  }
  mctx.putImageData(mdata, 0, 0);
  const steps = 14;
  ctx.save();
  if (style.shadow) {
    ctx.shadowColor = "rgba(0,0,0,0.4)";
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 7;
  }
  for (let s = 0; s < steps; s++) {
    const ang = (s / steps) * Math.PI * 2;
    ctx.drawImage(mask, cx - drawW / 2 - pad + Math.cos(ang) * sw, cy - drawH / 2 - pad + Math.sin(ang) * sw);
  }
  ctx.restore();
  ctx.drawImage(src, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
}

/** Render the final 512×512 sticker canvas from a (possibly cut-out) source canvas. */
export function renderSticker(subject: HTMLCanvasElement, style: StickerStyle, texts: TextLayer[]): HTMLCanvasElement {
  const S = 512;
  const out = document.createElement("canvas");
  out.width = S;
  out.height = S;
  const ctx = out.getContext("2d");
  if (!ctx) return out;
  const trimmed = trimCanvas(subject);
  const fit = Math.min(S / trimmed.width, S / trimmed.height) * style.scale;
  const drawW = trimmed.width * fit;
  const drawH = trimmed.height * fit;
  ctx.save();
  ctx.translate(S / 2 + style.offsetX, S / 2 + style.offsetY);
  ctx.rotate((style.rotation * Math.PI) / 180);
  ctx.translate(-S / 2, -S / 2);
  drawWithStroke(ctx, trimmed, S / 2, S / 2, drawW, drawH, style);
  ctx.restore();
  for (const layer of texts) {
    ctx.save();
    ctx.font = layer.emoji
      ? `${layer.size}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`
      : `800 ${layer.size}px Cairo, Tajawal, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (!layer.emoji) {
      ctx.lineWidth = Math.max(3, layer.size / 7);
      ctx.strokeStyle = "rgba(11,16,32,0.85)";
      ctx.strokeText(layer.text, layer.x, layer.y);
    }
    ctx.fillStyle = layer.color;
    ctx.fillText(layer.text, layer.x, layer.y);
    ctx.restore();
  }
  return out;
}

export function canvasToWebPBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/webp", quality);
  });
}

/* -------------------------------- ZIP export -------------------------------- */

interface ExportData {
  packName: string;
  publisher: string;
  tray: { dataBase64?: string; url?: string; mimeType: string } | null;
  files: Array<{
    name: string;
    stickerName: string;
    emoji: string;
    dataBase64?: string;
    url?: string;
    mimeType: string;
    audio: { dataBase64?: string; url?: string; mimeType: string; fileName: string } | null;
  }>;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function resolveBytes(part: { dataBase64?: string; url?: string }): Promise<Uint8Array> {
  if (part.dataBase64) return b64ToBytes(part.dataBase64);
  if (part.url) {
    const res = await fetch(part.url);
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error("missing file data");
}

/* ------------------------- minimal stored ZIP writer ------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (CRC_TABLE[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStore(files: Array<{ name: string; data: Uint8Array }>): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 filename flag
    local.setUint16(8, 0, true); // stored (no compression)
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + f.data.length;
  }
  let centralSize = 0;
  for (const c of central) centralSize += c.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const parts: BlobPart[] = [];
  for (const c of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    parts.push(c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength) as ArrayBuffer);
  }
  return new Blob(parts, { type: "application/zip" });
}

export async function buildPackZip(data: ExportData): Promise<Blob> {
  const files: Array<{ name: string; data: Uint8Array }> = [];
  const manifestStickers: Array<{ file: string; name: string; emoji: string }> = [];
  for (const f of data.files) {
    files.push({ name: `stickers/${f.name}`, data: await resolveBytes(f) });
    if (f.audio) files.push({ name: `stickers/${f.audio.fileName}`, data: await resolveBytes(f.audio) });
    manifestStickers.push({ file: f.name, name: f.stickerName, emoji: f.emoji || "😀" });
  }
  if (data.tray) {
    const ext = data.tray.mimeType.includes("png") ? "png" : "webp";
    files.push({ name: `stickers/tray.${ext}`, data: await resolveBytes(data.tray) });
  }
  const manifest = {
    identifier: `stickerhub-${data.packName.toLowerCase().replace(/\s+/g, "-").slice(0, 40)}`,
    name: data.packName,
    publisher: data.publisher,
    tray_image: data.tray ? `tray.${data.tray.mimeType.includes("png") ? "png" : "webp"}` : (data.files[0]?.name ?? ""),
    stickers: manifestStickers,
    generated_by: "StickerHub",
    note: "Import via a WhatsApp sticker importer app (e.g. Sticker Maker / WStick): create a pack, add these WebP files and the tray image, then tap Add to WhatsApp. Audio files are standalone companions; WhatsApp does not support native audio stickers.",
  };
  const enc = new TextEncoder();
  files.push({ name: "stickers/manifest.json", data: enc.encode(JSON.stringify(manifest, null, 2)) });  files.push({
    name: "stickers/README-استيراد.txt",
    data: enc.encode(`حزمة: ${data.packName}\nالناشر: ${data.publisher}\n\nخطوات الاستيراد إلى واتساب:\n1) فك ضغط هذا الملف — أو شارك ملف ZIP نفسه من هاتفك إلى تطبيق الاستيراد مباشرة.\n2) افتح تطبيق استيراد ملصقات (Sticker Maker أو WSTicK).\n3) أنشئ حزمة جديدة وأضف ملفات WebP بالترتيب، واختر صورة tray كأيقونة للحزمة.\n4) اضغط "إضافة إلى واتساب".\n\nملاحظة: ملفات الصوت (إن وجدت) ملفات مستقلة مرافقة للملصقات داخل StickerHub فقط؛ واتساب لا يدعم الملصقات الصوتية أصلاً.\n`),
  });
  return zipStore(files);
}

/* ------------------------- ZIP import (pack reader) ------------------------- */
/*
 * Reads a sticker-pack ZIP back in — e.g. a pack exported from StickerHub,
 * or sticker files a user pulled out of WhatsApp (Android keeps received
 * stickers as .webp files under Android/media/com.whatsapp/WhatsApp/Media/
 * "WhatsApp Stickers"). Supports stored and deflated entries, reads the
 * StickerHub manifest.json when present for names/emojis/cover.
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function u8ToArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as { DecompressionStream?: typeof DecompressionStream }).DecompressionStream;
  if (!DS) throw new Error("deflate unsupported in this browser");
  const stream = new Blob([u8ToArrayBuffer(data)]).stream().pipeThrough(new DS("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZipEntries(input: ArrayBuffer): Promise<ZipEntry[]> {
  const view = new DataView(input);
  const bytes = new Uint8Array(input);
  let eocd = -1;
  const scanFloor = Math.max(0, bytes.length - 22 - 65536);
  for (let i = bytes.length - 22; i >= scanFloor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > bytes.length || view.getUint32(off, true) !== 0x02014b50) break;
    const method = view.getUint16(off + 10, true);
    const compSize = view.getUint32(off + 20, true);
    const nameLen = view.getUint16(off + 28, true);
    const extraLen = view.getUint16(off + 30, true);
    const commentLen = view.getUint16(off + 32, true);
    const localOff = view.getUint32(off + 42, true);
    const name = dec.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = bytes.subarray(dataStart, dataStart + compSize);
    let data: Uint8Array;
    if (method === 0) data = new Uint8Array(comp);
    else if (method === 8) data = await inflateRaw(comp);
    else throw new Error("unsupported zip compression");
    if (!name.endsWith("/")) entries.push({ name, data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export interface ImportedPackZip {
  name: string;
  files: File[];
  names: string[];
  emojis: string[];
  coverIndex: number;
}

export async function readPackZip(file: File): Promise<ImportedPackZip> {
  const entries = await readZipEntries(await file.arrayBuffer());
  const base = (p: string) => p.split("/").pop() ?? p;
  const picked: Array<{ entry: ZipEntry; stickerName: string; emoji: string }> = [];
  let name = "";
  let coverIndex = 0;

  const manifestEntry = entries.find((e) => base(e.name) === "manifest.json");
  if (manifestEntry) {
    try {
      const m = JSON.parse(new TextDecoder().decode(manifestEntry.data)) as {
        name?: unknown;
        tray_image?: unknown;
        stickers?: Array<{ file?: unknown; name?: unknown; emoji?: unknown }>;
      };
      if (typeof m.name === "string") name = m.name;
      const list = Array.isArray(m.stickers) ? m.stickers : [];
      for (const s of list) {
        const f = typeof s?.file === "string" ? s.file : "";
        if (!f) continue;
        const entry = entries.find((e) => e.name === f || base(e.name) === f);
        if (entry) {
          picked.push({
            entry,
            stickerName: typeof s.name === "string" ? s.name : "",
            emoji: typeof s.emoji === "string" ? s.emoji : "",
          });
        }
      }
      const tray = typeof m.tray_image === "string" ? m.tray_image : "";
      const ci = list.findIndex((s) => s?.file === tray);
      if (ci >= 0 && ci < picked.length) coverIndex = ci;
    } catch {
      // fall through to the loose-file scan below
    }
  }

  if (picked.length === 0) {
    const images = entries
      .filter((e) => /\.(webp|png)$/i.test(e.name) && !/^tray\.(webp|png)$/i.test(base(e.name)))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const e of images) {
      picked.push({ entry: e, stickerName: base(e.name).replace(/\.[^.]+$/, ""), emoji: "" });
    }
  }

  if (picked.length === 0) throw new Error("no stickers found in zip");

  const files = picked.map((p, i) => {
    const isPng = p.entry.name.toLowerCase().endsWith(".png");
    const type = isPng ? "image/png" : "image/webp";
    const fname = base(p.entry.name) || `sticker-${i + 1}.webp`;
    return new File([u8ToArrayBuffer(p.entry.data)], fname, { type });
  });

  return {
    name,
    files,
    names: picked.map((p) => p.stickerName),
    emojis: picked.map((p) => p.emoji),
    coverIndex,
  };
}
