// v23 — pure crop math (no DOM, no React): unit-testable in node.
// The rect is fractions (0..1) of the source frame (video frame or photo).
// The overlay works in rendered px; only the rect travels between them.

export type CropRect = { x: number; y: number; w: number; h: number };
export type CropAspect = "free" | "1:1" | "9:16" | "4:5";

export const CROP_ASPECTS: { id: CropAspect; ratio: number | null }[] = [
  { id: "free", ratio: null },
  { id: "1:1", ratio: 1 },
  { id: "9:16", ratio: 9 / 16 },
  { id: "4:5", ratio: 4 / 5 },
];

export const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 };
export const CROP_OUTPUT = 512;
export const CROP_MIN_SIDE = 0.05;
// Corner watermark keep-out margin, as a percent of the frame: TikTok /
/// ON-style corner logos live inside this band, so the safe-area guides
// sit at exactly this inset.
export const CROP_SAFE_AREA_PCT = 8;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// The rect is clamped so it always stays inside the frame (min side 5%).
// Dragging keeps the size and stops at the edge; resizing keeps the
// anchor fixed instead (see resizeCropRect).
export function clampCropRect(c: CropRect): CropRect {
  const w = clamp(c.w, CROP_MIN_SIDE, 1);
  const h = clamp(c.h, CROP_MIN_SIDE, 1);
  const x = clamp(c.x, 0, 1 - w);
  const y = clamp(c.y, 0, 1 - h);
  return { x, y, w, h };
}

// Largest rect of the wanted ratio that fits inside `c`, centred on it.
export function fitAspectRect(c: CropRect, aspect: CropAspect): CropRect {
  if (aspect === "free") return c;
  const ratio = CROP_ASPECTS.find((a) => a.id === aspect)?.ratio ?? 1;
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  const w = Math.min(c.w, c.h * ratio);
  const h = w / ratio;
  return clampCropRect({ x: cx - w / 2, y: cy - h / 2, w, h });
}

// Arrow-key nudge: move the rect by whole source pixels (dxPx/dyPx are
// frame pixels; Shift = 10px is applied by the caller). The numeric
// inputs render from the same state, so they stay in sync.
export function nudgeCropRect(c: CropRect, dxPx: number, dyPx: number, frameW: number, frameH: number): CropRect {
  if (!frameW || !frameH) return c;
  return clampCropRect({ ...c, x: c.x + dxPx / frameW, y: c.y + dyPx / frameH });
}

export type ResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

// Resize from a handle. The corner/edge opposite the handle is the anchor
// and NEVER moves: the free point is clamped into the frame and kept at
// least CROP_MIN_SIDE away from the anchor, so the rect can never flip or
// escape (v17's single bottom-right handle had no anchor at all — the
// left/top edges could not be adjusted by dragging). With a locked ratio
// the free point is re-derived from the dominant pointer axis so w/h
// stays exact, then shrunk to fit the frame if needed.
export function resizeCropRect(
  start: CropRect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  ratio: number | null,
): CropRect {
  // Edge handles move one edge only; the other axis stays fixed.
  if (handle === "e" || handle === "w" || handle === "n" || handle === "s") {
    if (handle === "e") {
      const w = clamp(start.w + dx, CROP_MIN_SIDE, 1 - start.x);
      if (ratio) {
        const h = clamp(w / ratio, CROP_MIN_SIDE, 1);
        const cy = start.y + start.h / 2;
        return clampCropRect({ x: start.x, y: cy - h / 2, w, h });
      }
      return { ...start, w };
    }
    if (handle === "w") {
      const right = start.x + start.w;
      const x = clamp(start.x + dx, 0, right - CROP_MIN_SIDE);
      const w = right - x;
      if (ratio) {
        const h = clamp(w / ratio, CROP_MIN_SIDE, 1);
        const cy = start.y + start.h / 2;
        return clampCropRect({ x, y: cy - h / 2, w, h });
      }
      return { ...start, x, w };
    }
    if (handle === "s") {
      const h = clamp(start.h + dy, CROP_MIN_SIDE, 1 - start.y);
      if (ratio) {
        const w = clamp(h * ratio, CROP_MIN_SIDE, 1);
        const cx = start.x + start.w / 2;
        return clampCropRect({ x: cx - w / 2, y: start.y, w, h });
      }
      return { ...start, h };
    }
    // "n"
    const bottom = start.y + start.h;
    const y = clamp(start.y + dy, 0, bottom - CROP_MIN_SIDE);
    const h = bottom - y;
    if (ratio) {
      const w = clamp(h * ratio, CROP_MIN_SIDE, 1);
      const cx = start.x + start.w / 2;
      return clampCropRect({ x: cx - w / 2, y, w, h });
    }
    return { ...start, y, h };
  }

  // Corner handles: anchor = opposite corner, free = handle corner.
  const anchor =
    handle === "se" ? { x: start.x, y: start.y } :
    handle === "nw" ? { x: start.x + start.w, y: start.y + start.h } :
    handle === "ne" ? { x: start.x, y: start.y + start.h } :
    { x: start.x + start.w, y: start.y }; // sw
  const freeStart =
    handle === "se" ? { x: start.x + start.w, y: start.y + start.h } :
    handle === "nw" ? { x: start.x, y: start.y } :
    handle === "ne" ? { x: start.x + start.w, y: start.y } :
    { x: start.x, y: start.y + start.h }; // sw
  // The free point stays on its own side of the anchor (no flipping).
  const freeOnRight = freeStart.x >= anchor.x;
  const freeBelow = freeStart.y >= anchor.y;
  let fx = clamp(freeStart.x + dx, 0, 1);
  let fy = clamp(freeStart.y + dy, 0, 1);
  fx = freeOnRight ? Math.max(fx, anchor.x + CROP_MIN_SIDE) : Math.min(fx, anchor.x - CROP_MIN_SIDE);
  fy = freeBelow ? Math.max(fy, anchor.y + CROP_MIN_SIDE) : Math.min(fy, anchor.y - CROP_MIN_SIDE);
  if (ratio) {
    // Dominant pointer axis drives the size; the other follows the ratio.
    if (Math.abs(dx) >= Math.abs(dy)) {
      const w = Math.abs(fx - anchor.x);
      let h = w / ratio;
      if (freeBelow) h = Math.min(h, 1 - anchor.y);
      else h = Math.min(h, anchor.y);
      const w2 = h * ratio;
      fx = anchor.x + (freeOnRight ? w2 : -w2);
      fy = anchor.y + (freeBelow ? h : -h);
    } else {
      const h = Math.abs(fy - anchor.y);
      let w = h * ratio;
      if (freeOnRight) w = Math.min(w, 1 - anchor.x);
      else w = Math.min(w, anchor.x);
      const h2 = w / ratio;
      fx = anchor.x + (freeOnRight ? w : -w);
      fy = anchor.y + (freeBelow ? h2 : -h2);
    }
  }
  return {
    x: Math.min(anchor.x, fx),
    y: Math.min(anchor.y, fy),
    w: Math.abs(fx - anchor.x),
    h: Math.abs(fy - anchor.y),
  };
}

// Draw the selected region onto a size×size canvas, contain-fit on a
// black background — the SAME math the v17 export uses, factored out so
// the live preview and the export can never drift apart.
export function drawCropRegion(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sw: number,
  sh: number,
  crop: CropRect,
  size: number,
): void {
  const sx = crop.x * sw;
  const sy = crop.y * sh;
  const w = crop.w * sw;
  const h = crop.h * sh;
  const scale = Math.min(size / w, size / h);
  const dw = Math.max(1, Math.round(w * scale));
  const dh = Math.max(1, Math.round(h * scale));
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(source, sx, sy, w, h, (size - dw) / 2, (size - dh) / 2, dw, dh);
}

// Crop the region at native resolution (Maker apply path): the returned
// canvas is the region itself, no 512 scaling, no black bars.
export function cropRegionToCanvas(
  source: CanvasImageSource,
  sw: number,
  sh: number,
  crop: CropRect,
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(crop.w * sw));
  c.height = Math.max(1, Math.round(crop.h * sh));
  const ctx = c.getContext("2d");
  if (ctx) ctx.drawImage(source, crop.x * sw, crop.y * sh, crop.w * sw, crop.h * sh, 0, 0, c.width, c.height);
  return c;
}
