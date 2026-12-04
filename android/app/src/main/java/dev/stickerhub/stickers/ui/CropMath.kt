package dev.stickerhub.stickers.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Spatial crop math for the in-app SoundMaker (v1.4.0).
 *
 * A Kotlin port of the website's cropMath.ts (v23) — same constants,
 * same anchor rules, same draw math, so the app and the site can never
 * disagree about what a crop rect means:
 *
 *  - The rect is fractions (0..1) of the source frame.
 *  - Min side 5% of the frame; the rect can never flip or escape.
 *  - Resizing keeps the corner/edge OPPOSITE the dragged handle fixed
 *    (the anchor never moves). With a locked aspect the free point is
 *    re-derived from the dominant pointer axis so w/h stays exact.
 *  - Export draws the region onto a 512×512 canvas, contain-fit on a
 *    black background — the SAME math the site uses, so the live
 *    preview and the export can never drift apart.
 */
object CropMath {

    data class CropRect(val x: Float, val y: Float, val w: Float, val h: Float) {
        fun isFullFrame(): Boolean = x <= 0f && y <= 0f && w >= 1f && h >= 1f
    }

    enum class CropAspect(val ratio: Float?) {
        FREE(null),
        SQUARE(1f),
        PORTRAIT_9_16(9f / 16f),
        PORTRAIT_4_5(4f / 5f),
    }

    val FULL_CROP = CropRect(0f, 0f, 1f, 1f)

    /** Enabling the crop tool starts from this centered 80% square. */
    val DEFAULT_CROP = CropRect(0.1f, 0.1f, 0.8f, 0.8f)

    const val CROP_OUTPUT = 512
    const val CROP_MIN_SIDE = 0.05f

    /** Corner watermark keep-out margin, as a fraction of the frame. */
    const val CROP_SAFE_AREA_PCT = 0.08f

    enum class ResizeHandle { NW, NE, SW, SE, N, S, E, W }

    private fun clamp(v: Float, lo: Float, hi: Float): Float = min(hi, max(lo, v))

    fun clampCropRect(c: CropRect): CropRect {
        val w = clamp(c.w, CROP_MIN_SIDE, 1f)
        val h = clamp(c.h, CROP_MIN_SIDE, 1f)
        val x = clamp(c.x, 0f, 1f - w)
        val y = clamp(c.y, 0f, 1f - h)
        return CropRect(x, y, w, h)
    }

    /** Largest rect of the wanted ratio that fits inside [c], centred on it. */
    fun fitAspectRect(c: CropRect, aspect: CropAspect): CropRect {
        val ratio = aspect.ratio ?: return c
        val cx = c.x + c.w / 2f
        val cy = c.y + c.h / 2f
        val w = min(c.w, c.h * ratio)
        val h = w / ratio
        return clampCropRect(CropRect(cx - w / 2f, cy - h / 2f, w, h))
    }

    /**
     * Resize from a handle. [dx]/[dy] are fractions of the frame.
     * The corner/edge opposite the handle is the anchor and NEVER moves.
     */
    fun resizeCropRect(
        start: CropRect,
        handle: ResizeHandle,
        dx: Float,
        dy: Float,
        ratio: Float?,
    ): CropRect {
        if (handle == ResizeHandle.E || handle == ResizeHandle.W ||
            handle == ResizeHandle.N || handle == ResizeHandle.S
        ) {
            return when (handle) {
                ResizeHandle.E -> {
                    val w = clamp(start.w + dx, CROP_MIN_SIDE, 1f - start.x)
                    if (ratio != null) {
                        val h = clamp(w / ratio, CROP_MIN_SIDE, 1f)
                        val cy = start.y + start.h / 2f
                        clampCropRect(CropRect(start.x, cy - h / 2f, w, h))
                    } else {
                        CropRect(start.x, start.y, w, start.h)
                    }
                }
                ResizeHandle.W -> {
                    val right = start.x + start.w
                    val x = clamp(start.x + dx, 0f, right - CROP_MIN_SIDE)
                    val w = right - x
                    if (ratio != null) {
                        val h = clamp(w / ratio, CROP_MIN_SIDE, 1f)
                        val cy = start.y + start.h / 2f
                        clampCropRect(CropRect(x, cy - h / 2f, w, h))
                    } else {
                        CropRect(x, start.y, w, start.h)
                    }
                }
                ResizeHandle.S -> {
                    val h = clamp(start.h + dy, CROP_MIN_SIDE, 1f - start.y)
                    if (ratio != null) {
                        val w = clamp(h * ratio, CROP_MIN_SIDE, 1f)
                        val cx = start.x + start.w / 2f
                        clampCropRect(CropRect(cx - w / 2f, start.y, w, h))
                    } else {
                        CropRect(start.x, start.y, start.w, h)
                    }
                }
                else -> { // N
                    val bottom = start.y + start.h
                    val y = clamp(start.y + dy, 0f, bottom - CROP_MIN_SIDE)
                    val h = bottom - y
                    if (ratio != null) {
                        val w = clamp(h * ratio, CROP_MIN_SIDE, 1f)
                        val cx = start.x + start.w / 2f
                        clampCropRect(CropRect(cx - w / 2f, y, w, h))
                    } else {
                        CropRect(start.x, y, start.w, h)
                    }
                }
            }
        }

        // Corner handles: anchor = opposite corner, free = handle corner.
        val anchor = when (handle) {
            ResizeHandle.SE -> Pair(start.x, start.y)
            ResizeHandle.NW -> Pair(start.x + start.w, start.y + start.h)
            ResizeHandle.NE -> Pair(start.x, start.y + start.h)
            else -> Pair(start.x + start.w, start.y) // SW
        }
        val freeStart = when (handle) {
            ResizeHandle.SE -> Pair(start.x + start.w, start.y + start.h)
            ResizeHandle.NW -> Pair(start.x, start.y)
            ResizeHandle.NE -> Pair(start.x + start.w, start.y)
            else -> Pair(start.x, start.y + start.h) // SW
        }
        val freeOnRight = freeStart.first >= anchor.first
        val freeBelow = freeStart.second >= anchor.second
        var fx = clamp(freeStart.first + dx, 0f, 1f)
        var fy = clamp(freeStart.second + dy, 0f, 1f)
        fx = if (freeOnRight) max(fx, anchor.first + CROP_MIN_SIDE)
            else min(fx, anchor.first - CROP_MIN_SIDE)
        fy = if (freeBelow) max(fy, anchor.second + CROP_MIN_SIDE)
            else min(fy, anchor.second - CROP_MIN_SIDE)
        if (ratio != null) {
            if (abs(dx) >= abs(dy)) {
                val w = abs(fx - anchor.first)
                var h = w / ratio
                h = if (freeBelow) min(h, 1f - anchor.second) else min(h, anchor.second)
                val w2 = h * ratio
                fx = anchor.first + if (freeOnRight) w2 else -w2
                fy = anchor.second + if (freeBelow) h else -h
            } else {
                val h = abs(fy - anchor.second)
                var w = h * ratio
                w = if (freeOnRight) min(w, 1f - anchor.first) else min(w, anchor.first)
                val h2 = w / ratio
                fx = anchor.first + if (freeOnRight) w else -w
                fy = anchor.second + if (freeBelow) h2 else -h2
            }
        }
        return CropRect(
            min(anchor.first, fx),
            min(anchor.second, fy),
            abs(fx - anchor.first),
            abs(fy - anchor.second),
        )
    }

    /**
     * Set one numeric field (percent, 0..100), mirroring the website's
     * setCropField: X/Y move an edge and shrink the size to fit, W/H
     * clamp to the remaining space — never snaps X/Y back.
     */
    fun setCropField(c: CropRect, field: CropField, pct: Float): CropRect {
        val v = if (pct.isFinite()) pct / 100f else 0f
        return when (field) {
            CropField.X -> {
                val x = clamp(v, 0f, 1f - CROP_MIN_SIDE)
                CropRect(x, c.y, min(c.w, 1f - x), c.h)
            }
            CropField.Y -> {
                val y = clamp(v, 0f, 1f - CROP_MIN_SIDE)
                CropRect(c.x, y, c.w, min(c.h, 1f - y))
            }
            CropField.W -> CropRect(c.x, c.y, clamp(v, CROP_MIN_SIDE, 1f - c.x), c.h)
            CropField.H -> CropRect(c.x, c.y, c.w, clamp(v, CROP_MIN_SIDE, 1f - c.y))
        }
    }

    enum class CropField { X, Y, W, H }

    /**
     * Draw the selected region onto a [size]×[size] canvas, contain-fit
     * on a black background — the same math as the website's
     * drawCropRegion, so the live preview and the export can never
     * drift apart. Returns a new Bitmap (caller owns it).
     */
    fun drawCropRegion(source: Bitmap, crop: CropRect, size: Int = CROP_OUTPUT): Bitmap {
        val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        canvas.drawColor(Color.BLACK)
        val sx = crop.x * source.width
        val sy = crop.y * source.height
        val w = crop.w * source.width
        val h = crop.h * source.height
        val scale = min(size / w, size / h)
        val dw = max(1, (w * scale).roundToInt())
        val dh = max(1, (h * scale).roundToInt())
        val dst = android.graphics.RectF(
            (size - dw) / 2f, (size - dh) / 2f,
            (size + dw) / 2f, (size + dh) / 2f,
        )
        val src = android.graphics.Rect(
            sx.roundToInt(), sy.roundToInt(),
            (sx + w).roundToInt(), (sy + h).roundToInt(),
        )
        canvas.drawBitmap(source, src, dst, null)
        return out
    }
}
