// v23 — shared crop tool UI: rect state + overlay + live previews.
// Used by the SoundMaker frame crop ("قصّ الإطار") and the Maker image
// crop. The rect is fractions (0..1) of the source frame; the overlay
// works in rendered px via the measured content box passed in as `box`.
// v17 had ONE 20px bottom-right handle (left/top edges could not be
// dragged), no keyboard access, no grid, no zoom, no live output preview
// and no way to see where corner watermarks sit — all of that is here.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CROP_ASPECTS,
  CROP_MIN_SIDE,
  CROP_OUTPUT,
  CROP_SAFE_AREA_PCT,
  FULL_CROP,
  clampCropRect,
  drawCropRegion,
  fitAspectRect,
  nudgeCropRect,
  resizeCropRect,
  type CropAspect,
  type CropRect,
  type ResizeHandle,
} from "./cropMath";

export type { CropAspect, CropRect, ResizeHandle };
export { CROP_ASPECTS, CROP_OUTPUT, FULL_CROP };

// Measure where the picture actually renders inside its element (the
// element can letterbox when max-h caps a wide video, or object-fit
// contains a tall photo). Works for <video> and <img>.
export function measureContainBox(
  mediaEl: HTMLElement & {
    videoWidth?: number;
    videoHeight?: number;
    naturalWidth?: number;
    naturalHeight?: number;
  },
  wrapEl: HTMLElement,
): { left: number; top: number; width: number; height: number } {
  const vw = mediaEl.videoWidth || mediaEl.naturalWidth || 0;
  const vh = mediaEl.videoHeight || mediaEl.naturalHeight || 0;
  if (!vw || !vh) return { left: 0, top: 0, width: 0, height: 0 };
  const er = mediaEl.getBoundingClientRect();
  const wr = wrapEl.getBoundingClientRect();
  const scale = Math.min(er.width / vw, er.height / vh);
  const cw = vw * scale;
  const ch = vh * scale;
  return {
    left: er.left - wr.left + (er.width - cw) / 2,
    top: er.top - wr.top + (er.height - ch) / 2,
    width: cw,
    height: ch,
  };
}

// Rect state: enabled + rect + aspect. Enabling starts from a centered
// 80% square so the user sees the selector immediately; disabling resets
// to the full frame. Numeric inputs move an edge and shrink the size to
// fit (X=50 with W=80 gives W=50, never snaps X back).
export function useCropTool() {
  const [cropEnabled, setCropEnabled] = useState(false);
  const [crop, setCropState] = useState<CropRect>(FULL_CROP);
  const [cropAspect, setCropAspectState] = useState<CropAspect>("free");

  const setCrop = useCallback((c: CropRect) => setCropState(clampCropRect(c)), []);
  const setCropField = useCallback((field: "x" | "y" | "w" | "h", pct: number) => {
    setCropState((prev) => {
      const v = Number.isFinite(pct) ? pct / 100 : 0;
      if (field === "x") {
        const x = Math.min(Math.max(0, v), 1 - CROP_MIN_SIDE);
        return { ...prev, x, w: Math.min(prev.w, 1 - x) };
      }
      if (field === "y") {
        const y = Math.min(Math.max(0, v), 1 - CROP_MIN_SIDE);
        return { ...prev, y, h: Math.min(prev.h, 1 - y) };
      }
      if (field === "w") return { ...prev, w: Math.min(Math.max(CROP_MIN_SIDE, v), 1 - prev.x) };
      return { ...prev, h: Math.min(Math.max(CROP_MIN_SIDE, v), 1 - prev.y) };
    });
  }, []);
  const enableCrop = useCallback(() => {
    setCropEnabled(true);
    setCropState({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    setCropAspectState("free");
  }, []);
  const disableCrop = useCallback(() => {
    setCropEnabled(false);
    setCropState(FULL_CROP);
    setCropAspectState("free");
  }, []);
  const toggleCrop = useCallback(() => {
    if (cropEnabled) disableCrop();
    else enableCrop();
  }, [cropEnabled, disableCrop, enableCrop]);
  const applyCropAspect = useCallback((aspect: CropAspect) => {
    setCropAspectState(aspect);
    if (aspect === "free") return;
    setCropState((prev) => fitAspectRect(prev, aspect));
  }, []);
  // Arrow-key nudge: dxPx/dyPx are whole source pixels (Shift = 10px).
  const nudge = useCallback((dxPx: number, dyPx: number, frameW: number, frameH: number) => {
    setCropState((prev) => nudgeCropRect(prev, dxPx, dyPx, frameW, frameH));
  }, []);
  const cropActive =
    cropEnabled && !(crop.x <= 0.001 && crop.y <= 0.001 && crop.w >= 0.999 && crop.h >= 0.999);

  return {
    cropEnabled,
    crop,
    cropAspect,
    cropActive,
    setCrop,
    setCropField,
    toggleCrop,
    enableCrop,
    disableCrop,
    applyCropAspect,
    nudge,
  };
}

export type CropBox = { left: number; top: number; width: number; height: number };

// The 8 handles: corners resize from the opposite (anchored) corner,
// edges move one side only. Every handle has a 28px touch target with a
// 12px visible square — v17's single 20px handle was nearly unhittable
// on a phone.
const HANDLES: { id: ResizeHandle | "move"; cursor: string; pos: (c: CropRect) => { left: string; top: string } }[] = [
  { id: "nw", cursor: "nwse-resize", pos: () => ({ left: "-14px", top: "-14px" }) },
  { id: "ne", cursor: "nesw-resize", pos: () => ({ left: "calc(100% - 14px)", top: "-14px" }) },
  { id: "sw", cursor: "nesw-resize", pos: () => ({ left: "-14px", top: "calc(100% - 14px)" }) },
  { id: "se", cursor: "nwse-resize", pos: () => ({ left: "calc(100% - 14px)", top: "calc(100% - 14px)" }) },
  { id: "n", cursor: "ns-resize", pos: () => ({ left: "calc(50% - 14px)", top: "-14px" }) },
  { id: "s", cursor: "ns-resize", pos: () => ({ left: "calc(50% - 14px)", top: "calc(100% - 14px)" }) },
  { id: "e", cursor: "ew-resize", pos: () => ({ left: "calc(100% - 14px)", top: "calc(50% - 14px)" }) },
  { id: "w", cursor: "ew-resize", pos: () => ({ left: "-14px", top: "calc(50% - 14px)" }) },
];

export function CropOverlay(props: {
  box: CropBox;
  crop: CropRect;
  aspect: CropAspect;
  frameWidth: number;
  frameHeight: number;
  onChange: (c: CropRect) => void;
  onNudge: (dxPx: number, dyPx: number, frameW: number, frameH: number) => void;
  onHoverPoint?: (p: { x: number; y: number } | null) => void;
  labels: { area: string; move: string; resize: string };
  safeAreaPct?: number;
}) {
  const { box, crop, aspect, frameWidth, frameHeight, onChange, onNudge, onHoverPoint, labels } = props;
  const safePct = props.safeAreaPct ?? CROP_SAFE_AREA_PCT;
  const dragRef = useRef<null | {
    handle: ResizeHandle | "move";
    px: number;
    py: number;
    start: CropRect;
  }>(null);

  const pointerDown = (e: React.PointerEvent, handle: ResizeHandle | "move") => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { handle, px: e.clientX, py: e.clientY, start: { ...crop } };
  };
  const pointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const bw = Math.max(1, box.width);
    const bh = Math.max(1, box.height);
    // The magnifier follows the pointer even while not dragging.
    if (onHoverPoint) {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      onHoverPoint({
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width))),
        y: Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height))),
      });
    }
    if (!d) return;
    const dx = (e.clientX - d.px) / bw;
    const dy = (e.clientY - d.py) / bh;
    const s = d.start;
    if (d.handle === "move") {
      onChange(clampCropRect({ x: s.x + dx, y: s.y + dy, w: s.w, h: s.h }));
      return;
    }
    const ratio = aspect === "free" ? null : CROP_ASPECTS.find((a) => a.id === aspect)?.ratio ?? null;
    onChange(resizeCropRect(s, d.handle, dx, dy, ratio));
  };
  const pointerUp = () => {
    dragRef.current = null;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowLeft") { e.preventDefault(); onNudge(-step, 0, frameWidth, frameHeight); }
    else if (e.key === "ArrowRight") { e.preventDefault(); onNudge(step, 0, frameWidth, frameHeight); }
    else if (e.key === "ArrowUp") { e.preventDefault(); onNudge(0, -step, frameWidth, frameHeight); }
    else if (e.key === "ArrowDown") { e.preventDefault(); onNudge(0, step, frameWidth, frameHeight); }
  };

  const pct = (v: number) => `${v * 100}%`;
  return (
    <div
      className="pointer-events-none absolute"
      style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onPointerLeave={() => onHoverPoint?.(null)}
    >
      {/* Dim the area outside the selection. */}
      <div className="absolute bg-black/60" style={{ left: 0, top: 0, width: "100%", height: pct(crop.y) }} />
      <div className="absolute bg-black/60" style={{ left: 0, top: pct(crop.y + crop.h), width: "100%", height: pct(1 - crop.y - crop.h) }} />
      <div className="absolute bg-black/60" style={{ left: 0, top: pct(crop.y), width: pct(crop.x), height: pct(crop.h) }} />
      <div className="absolute bg-black/60" style={{ left: pct(crop.x + crop.w), top: pct(crop.y), width: pct(1 - crop.x - crop.w), height: pct(crop.h) }} />
      {/* Safe-area corner guides: dashed amber brackets at the keep-out
          inset — corner watermarks/logos (TikTok, ON…) sit inside this
          band, so framing the rect inside the brackets cuts them out. */}
      {[
        { left: `${safePct}%`, top: `${safePct}%`, borderLeft: true, borderTop: true },
        { left: `${100 - safePct}%`, top: `${safePct}%`, borderRight: true, borderTop: true },
        { left: `${safePct}%`, top: `${100 - safePct}%`, borderLeft: true, borderBottom: true },
        { left: `${100 - safePct}%`, top: `${100 - safePct}%`, borderRight: true, borderBottom: true },
      ].map((g, i) => (
        <div
          key={i}
          className="absolute h-6 w-6"
          style={{
            left: g.left,
            top: g.top,
            transform: "translate(-50%, -50%)",
            borderLeft: g.borderLeft ? "2px dashed #FFC531" : undefined,
            borderRight: g.borderRight ? "2px dashed #FFC531" : undefined,
            borderTop: g.borderTop ? "2px dashed #FFC531" : undefined,
            borderBottom: g.borderBottom ? "2px dashed #FFC531" : undefined,
          }}
        />
      ))}
      {/* Selection: rule-of-thirds grid + 8 handles. Focusable so the
          arrow keys nudge it (1px, Shift = 10px). */}
      <div
        className="pointer-events-auto absolute touch-none cursor-move border-2 border-[#25D366] outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        style={{ left: pct(crop.x), top: pct(crop.y), width: pct(crop.w), height: pct(crop.h) }}
        onPointerDown={(e) => pointerDown(e, "move")}
        tabIndex={0}
        role="group"
        aria-label={labels.area}
        onKeyDown={onKeyDown}
      >
        <div className="pointer-events-none absolute inset-y-0 left-1/3 w-px bg-white/60" />
        <div className="pointer-events-none absolute inset-y-0 left-2/3 w-px bg-white/60" />
        <div className="pointer-events-none absolute inset-x-0 top-1/3 h-px bg-white/60" />
        <div className="pointer-events-none absolute inset-x-0 top-2/3 h-px bg-white/60" />
        {HANDLES.map((h) => (
          <div
            key={h.id}
            className="absolute flex h-7 w-7 touch-none items-center justify-center"
            style={{ left: h.pos(crop).left, top: h.pos(crop).top, cursor: h.cursor }}
            role="slider"
            aria-label={labels.resize}
            aria-valuenow={Math.round(crop.w * 100)}
            onPointerDown={(e) => pointerDown(e, h.id as ResizeHandle)}
          >
            <div className="h-3 w-3 rounded-[3px] border-2 border-[#25D366] bg-white shadow" />
          </div>
        ))}
        <span className="sr-only">{labels.move}</span>
      </div>
    </div>
  );
}

// Live preview of the final 512×512 output: draws the current crop
// region from the live source (video frame or photo) with the exact
// export math, so what you see is what the export will contain.
export function CropPreviewCanvas(props: {
  getSource: () => { el: CanvasImageSource; w: number; h: number } | null;
  crop: CropRect;
  redrawKey: unknown;
  size?: number;
  className?: string;
}) {
  const { getSource, crop, redrawKey, size = CROP_OUTPUT, className } = props;
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    const src = getSource();
    if (!canvas || !ctx || !src || !src.w || !src.h) return;
    if (canvas.width !== size) canvas.width = size;
    if (canvas.height !== size) canvas.height = size;
    drawCropRegion(ctx, src.el, src.w, src.h, crop, size);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crop, redrawKey, size]);
  return <canvas ref={ref} width={size} height={size} className={className} />;
}

// 2× magnifier: shows the area around `center` (frame fractions — the
// pointer while dragging, the crop centre otherwise) zoomed 2×, with a
// crosshair on the exact point. On a 341px frame the displayed video is
// ~480px wide, so without this the edges are placed half-blind.
export function CropMagnifier(props: {
  getSource: () => { el: CanvasImageSource; w: number; h: number } | null;
  center: { x: number; y: number };
  crop: CropRect;
  redrawKey: unknown;
  zoom?: number;
  width?: number;
  height?: number;
  className?: string;
}) {
  const { getSource, center, crop, redrawKey, zoom = 2, width = 240, height = 160, className } = props;
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    const src = getSource();
    if (!canvas || !ctx || !src || !src.w || !src.h) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const sw = width / zoom;
    const sh = height / zoom;
    let sx = center.x * src.w - sw / 2;
    let sy = center.y * src.h - sh / 2;
    sx = Math.min(Math.max(0, sx), Math.max(0, src.w - sw));
    sy = Math.min(Math.max(0, sy), Math.max(0, src.h - sh));
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(src.el, sx, sy, sw, sh, 0, 0, width, height);
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(width / 2, 0);
    ctx.lineTo(width / 2, height);
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center, crop, redrawKey, zoom, width, height]);
  return <canvas ref={ref} width={width} height={height} className={className} />;
}
