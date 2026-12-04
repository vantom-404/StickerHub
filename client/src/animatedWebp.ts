// v31 — animated WebP export in the browser.
//
// A direct port of the Android app's StickerExport.kt (AnimatedWebp +
// quality ladder): frames are drawn onto a 512×512 canvas with the exact
// same crop math as the live preview (drawCropRegion), encoded with the
// browser's own WebP encoder, and hand-assembled into a real animated
// WebP file (VP8X + ANIM + ANMF chunks). No new deps, no server.
//
// Quality ladder (same as the app): 10 fps q70 (adaptive) → 8 fps q40 →
// 6 fps q28. The first pass that lands at or under 500,000 bytes wins;
// otherwise the smallest pass is returned flagged over-limit, so the UI
// can say so honestly instead of shipping a sticker WhatsApp rejects.
//
// Honest by design: WebP carries NO sound. The animated sticker is the
// silent picture; the sound lives in the MP4 export.

import { CROP_OUTPUT, drawCropRegion, type CropRect } from "./cropMath";

export const MAX_WEBP_BYTES = 500_000;

export interface AnimatedWebpResult {
  blob: Blob;
  /** Final file size in bytes. */
  bytes: number;
  /** Frames per second of the pass that won. */
  fps: number;
  /** True when even the smallest pass exceeded 500,000 bytes. */
  overLimit: boolean;
}

function u32le(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
}

function put24(arr: Uint8Array, offset: number, value: number): void {
  arr[offset] = value & 0xff;
  arr[offset + 1] = (value >> 8) & 0xff;
  arr[offset + 2] = (value >> 16) & 0xff;
}

function writeChunk(out: number[], tag: string, data: Uint8Array): void {
  for (let i = 0; i < 4; i++) out.push(tag.charCodeAt(i));
  out.push(...u32le(data.length));
  out.push(...data);
  if (data.length % 2 === 1) out.push(0); // even-byte padding
}

/**
 * Pull the raw VP8 bitstream out of a complete simple (or extended) WebP
 * file by walking its chunks for the "VP8 " chunk — the same bytes the
 * browser's encoder emits, re-wrapped as animation frames.
 */
export function extractVp8Bitstream(webp: Uint8Array): Uint8Array | null {
  if (webp.length < 12) return null;
  if (webp[0] !== 0x52 || webp[8] !== 0x57) return null; // "RIFF" ... "WEBP"
  let pos = 12;
  while (pos + 8 <= webp.length) {
    const tag = String.fromCharCode(webp[pos] ?? 0, webp[pos + 1] ?? 0, webp[pos + 2] ?? 0, webp[pos + 3] ?? 0);
    const size = (webp[pos + 4] ?? 0) | ((webp[pos + 5] ?? 0) << 8) | ((webp[pos + 6] ?? 0) << 16) | ((webp[pos + 7] ?? 0) << 24);
    const dataStart = pos + 8;
    if (dataStart + size > webp.length) return null;
    if (tag === "VP8 ") return webp.slice(dataStart, dataStart + size);
    pos = dataStart + size + (size & 1);
  }
  return null;
}

/** Assemble (simple-WebP bytes, duration ms) frames into an animated WebP. */
export function buildAnimatedWebp(frames: Array<{ webp: Uint8Array; durationMs: number }>): Uint8Array {
  const out: number[] = [];
  out.push(...[0x52, 0x49, 0x46, 0x46]); // "RIFF"
  out.push(0, 0, 0, 0); // size, patched at the end
  out.push(...[0x57, 0x45, 0x42, 0x50]); // "WEBP"
  // VP8X: animation flag set, 512×512 canvas.
  writeChunk(
    out,
    "VP8X",
    new Uint8Array([0x20, 0, 0, 0, 0xff, 0x01, 0x00, 0xff, 0x01, 0x00]),
  );
  // ANIM: opaque black background, loop forever.
  writeChunk(out, "ANIM", new Uint8Array([0, 0, 0, 0xff, 0, 0]));
  for (const { webp, durationMs } of frames) {
    const vp8 = extractVp8Bitstream(webp);
    if (!vp8) throw new Error("webp-frame");
    const header = new Uint8Array(16);
    put24(header, 6, 511); // frame width-1
    put24(header, 9, 511); // frame height-1
    put24(header, 12, Math.min(0xffffff, Math.max(0, Math.round(durationMs))));
    header[15] = 0; // no disposal, no blending (full opaque frames)
    const payload = new Uint8Array(16 + vp8.length);
    payload.set(header, 0);
    payload.set(vp8, 16);
    writeChunk(out, "ANMF", payload);
  }
  const bytes = new Uint8Array(out);
  const riffSize = bytes.length - 8;
  bytes[4] = riffSize & 0xff;
  bytes[5] = (riffSize >> 8) & 0xff;
  bytes[6] = (riffSize >> 16) & 0xff;
  bytes[7] = (riffSize >> 24) & 0xff;
  return bytes;
}

function canvasToWebp(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (!b) { reject(new Error("webp-encode")); return; }
        void b.arrayBuffer().then((ab) => resolve(new Uint8Array(ab))).catch(() => reject(new Error("webp-encode")));
      },
      "image/webp",
      Math.min(1, Math.max(0.01, quality / 100)),
    );
  });
}

function seekTo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      video.removeEventListener("seeked", onSeeked);
      reject(new Error("seek-timeout"));
    }, 5000);
    const onSeeked = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      resolve();
    };
    video.addEventListener("seeked", onSeeked);
    try {
      video.currentTime = Math.min(Math.max(0, t), Math.max(0, (video.duration || 0) - 0.05));
    } catch {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      reject(new Error("seek-failed"));
    }
  });
}

interface Attempt {
  fps: number;
  startQuality: number;
  adaptive: boolean;
}

const LADDER: Attempt[] = [
  { fps: 10, startQuality: 70, adaptive: true },
  { fps: 8, startQuality: 40, adaptive: false },
  { fps: 6, startQuality: 28, adaptive: false },
];

export interface ExportAnimatedWebpOpts {
  video: HTMLVideoElement;
  /** Clip start in seconds. */
  start: number;
  /** Clip duration in seconds (1–10). */
  duration: number;
  /** Crop rect (fractions of the frame); full frame when the crop is off. */
  crop: CropRect;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Export the selected clip as an animated WebP sticker (512×512, loop
 * forever, ≤500 KB when the ladder can get there). Seeks the video frame
 * by frame — the caller should pause playback first.
 */
export async function exportAnimatedWebp(opts: ExportAnimatedWebpOpts): Promise<AnimatedWebpResult> {
  const { video, start, duration, crop } = opts;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !Number.isFinite(video.duration)) throw new Error("no-video");
  const canvas = document.createElement("canvas");
  canvas.width = CROP_OUTPUT;
  canvas.height = CROP_OUTPUT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no-canvas");

  let best: AnimatedWebpResult | null = null;
  for (const attempt of LADDER) {
    const frameCount = Math.max(1, Math.ceil(duration * attempt.fps));
    const frameMs = Math.round(1000 / attempt.fps);
    let quality = attempt.startQuality;
    const frames: Array<{ webp: Uint8Array; durationMs: number }> = [];
    let totalBytes = 0;
    for (let i = 0; i < frameCount; i++) {
      const t = start + i / attempt.fps;
      await seekTo(video, t);
      drawCropRegion(ctx, video, vw, vh, crop, CROP_OUTPUT);
      const webp = await canvasToWebp(canvas, quality);
      frames.push({ webp, durationMs: frameMs });
      totalBytes += webp.length;
      opts.onProgress?.(i + 1, frameCount);
      if (attempt.adaptive) {
        // Project the pass total from the running average and steer the
        // quality so the pass lands under the limit (same rule as the app).
        const projected = (totalBytes / (i + 1)) * frameCount + 2048;
        if (projected > MAX_WEBP_BYTES * 0.94 && quality > 25) {
          quality = Math.max(25, quality - 10);
        } else if (projected < MAX_WEBP_BYTES * 0.66 && quality < 80) {
          quality = Math.min(80, quality + 5);
        }
      }
    }
    const bytes = buildAnimatedWebp(frames);
    const result: AnimatedWebpResult = {
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: "image/webp" }),
      bytes: bytes.length,
      fps: attempt.fps,
      overLimit: bytes.length > MAX_WEBP_BYTES,
    };
    if (!best || result.bytes < best.bytes) best = result;
    if (result.bytes <= MAX_WEBP_BYTES) return result;
  }
  // Every pass overshot: return the smallest, flagged honestly.
  return best as AnimatedWebpResult;
}
