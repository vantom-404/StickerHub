package dev.stickerhub.stickers.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import dev.stickerhub.stickers.ui.CropMath.CropAspect
import dev.stickerhub.stickers.ui.CropMath.CropRect
import dev.stickerhub.stickers.ui.CropMath.ResizeHandle
import kotlin.math.abs
import kotlin.math.min

/**
 * Touch crop overlay for the in-app SoundMaker (v1.4.0).
 *
 * Drawn over the video preview, mirroring the website's CropOverlay
 * (v23): dimmed area outside the rect, rule-of-thirds grid, 8%-inset
 * dashed amber safe-area corner guides (where TikTok/ON-style corner
 * logos sit — keep the frame inside them to cut logos out), and 8
 * drag handles (4 corners + 4 edges) with 28dp touch targets and
 * 12dp visible squares.
 *
 * Geometry: the video is shown contain-fit inside this view; the
 * crop rect is fractions of the VIDEO frame, so the overlay converts
 * between view pixels and frame fractions through the displayed
 * video rect ([setVideoAspect]).
 */
class CropOverlayView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : View(context, attrs, defStyleAttr) {

    interface Listener {
        fun onCropChanged(rect: CropRect, fromUser: Boolean)
    }

    var listener: Listener? = null

    var crop: CropRect = CropMath.FULL_CROP
        set(value) {
            field = CropMath.clampCropRect(value)
            invalidate()
        }

    var aspect: CropAspect = CropAspect.FREE
        set(value) {
            field = value
            crop = CropMath.fitAspectRect(crop, value)
        }

    /** Displayed (post-rotation) video size; 0 until a video is picked. */
    private var videoW = 0
    private var videoH = 0

    fun setVideoAspect(w: Int, h: Int) {
        videoW = w
        videoH = h
        invalidate()
    }

    // -- paints ---------------------------------------------------------

    private val dimPaint = Paint().apply {
        color = Color.argb(153, 0, 0, 0) // black/60, like the site
        style = Paint.Style.FILL
    }
    private val borderPaint = Paint().apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeWidth = dp(2f)
        isAntiAlias = true
    }
    private val gridPaint = Paint().apply {
        color = Color.argb(128, 255, 255, 255)
        style = Paint.Style.STROKE
        strokeWidth = dp(1f)
        isAntiAlias = true
    }
    private val safePaint = Paint().apply {
        color = Color.parseColor("#FBBF24") // amber-400, like the site
        style = Paint.Style.STROKE
        strokeWidth = dp(2f)
        pathEffect = DashPathEffect(floatArrayOf(dp(8f), dp(6f)), 0f)
        isAntiAlias = true
    }
    private val handleFillPaint = Paint().apply {
        color = Color.WHITE
        style = Paint.Style.FILL
        isAntiAlias = true
    }
    private val handleStrokePaint = Paint().apply {
        color = Color.parseColor("#0B1020")
        style = Paint.Style.STROKE
        strokeWidth = dp(1.5f)
        isAntiAlias = true
    }

    private fun dp(v: Float): Float = v * resources.displayMetrics.density

    private val handleTouchPx: Float get() = dp(28f)
    private val handleVisiblePx: Float get() = dp(12f)

    // -- geometry -------------------------------------------------------

    /** The rect the video actually occupies inside this view (contain-fit). */
    fun displayedRect(): RectF {
        if (videoW <= 0 || videoH <= 0 || width <= 0 || height <= 0) {
            return RectF(0f, 0f, width.toFloat(), height.toFloat())
        }
        val scale = min(width.toFloat() / videoW, height.toFloat() / videoH)
        val cw = videoW * scale
        val ch = videoH * scale
        val left = (width - cw) / 2f
        val top = (height - ch) / 2f
        return RectF(left, top, left + cw, top + ch)
    }

    private fun cropRectPx(): RectF {
        val d = displayedRect()
        return RectF(
            d.left + crop.x * d.width(),
            d.top + crop.y * d.height(),
            d.left + (crop.x + crop.w) * d.width(),
            d.top + (crop.y + crop.h) * d.height(),
        )
    }

    private fun handleCenters(r: RectF): Map<ResizeHandle, Pair<Float, Float>> {
        val cx = r.centerX()
        val cy = r.centerY()
        return mapOf(
            ResizeHandle.NW to (r.left to r.top),
            ResizeHandle.NE to (r.right to r.top),
            ResizeHandle.SW to (r.left to r.bottom),
            ResizeHandle.SE to (r.right to r.bottom),
            ResizeHandle.N to (cx to r.top),
            ResizeHandle.S to (cx to r.bottom),
            ResizeHandle.W to (r.left to cy),
            ResizeHandle.E to (r.right to cy),
        )
    }

    // -- drawing ----------------------------------------------------------

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (videoW <= 0 || videoH <= 0) return
        val d = displayedRect()
        val r = cropRectPx()

        // Dim everything outside the rect (four bands, like the site).
        canvas.drawRect(0f, 0f, width.toFloat(), r.top, dimPaint)
        canvas.drawRect(0f, r.bottom, width.toFloat(), height.toFloat(), dimPaint)
        canvas.drawRect(0f, r.top, r.left, r.bottom, dimPaint)
        canvas.drawRect(r.right, r.top, width.toFloat(), r.bottom, dimPaint)

        // Rule-of-thirds grid inside the rect.
        val tx1 = r.left + r.width() / 3f
        val tx2 = r.left + 2f * r.width() / 3f
        val ty1 = r.top + r.height() / 3f
        val ty2 = r.top + 2f * r.height() / 3f
        canvas.drawLine(tx1, r.top, tx1, r.bottom, gridPaint)
        canvas.drawLine(tx2, r.top, tx2, r.bottom, gridPaint)
        canvas.drawLine(r.left, ty1, r.right, ty1, gridPaint)
        canvas.drawLine(r.left, ty2, r.right, ty2, gridPaint)

        // Safe-area corner guides: 8% inset of the whole frame.
        val s = CropMath.CROP_SAFE_AREA_PCT
        val sx1 = d.left + s * d.width()
        val sx2 = d.right - s * d.width()
        val sy1 = d.top + s * d.height()
        val sy2 = d.bottom - s * d.height()
        val leg = min(d.width(), d.height()) * 0.12f
        // Top-left
        canvas.drawLine(sx1, sy1, sx1 + leg, sy1, safePaint)
        canvas.drawLine(sx1, sy1, sx1, sy1 + leg, safePaint)
        // Top-right
        canvas.drawLine(sx2, sy1, sx2 - leg, sy1, safePaint)
        canvas.drawLine(sx2, sy1, sx2, sy1 + leg, safePaint)
        // Bottom-left
        canvas.drawLine(sx1, sy2, sx1 + leg, sy2, safePaint)
        canvas.drawLine(sx1, sy2, sx1, sy2 - leg, safePaint)
        // Bottom-right
        canvas.drawLine(sx2, sy2, sx2 - leg, sy2, safePaint)
        canvas.drawLine(sx2, sy2, sx2, sy2 - leg, safePaint)

        // Border + handles.
        canvas.drawRect(r, borderPaint)
        val half = handleVisiblePx / 2f
        for ((_, c) in handleCenters(r)) {
            canvas.drawRect(c.first - half, c.second - half, c.first + half, c.second + half, handleFillPaint)
            canvas.drawRect(c.first - half, c.second - half, c.first + half, c.second + half, handleStrokePaint)
        }
    }

    // -- touch ------------------------------------------------------------

    private enum class DragMode { NONE, MOVE, RESIZE }

    private var dragMode = DragMode.NONE
    private var dragHandle: ResizeHandle? = null
    private var dragStartCrop: CropRect = CropMath.FULL_CROP

    // Pointer position at ACTION_DOWN; all drags are computed from the
    // TOTAL travel since down, so the rect never drifts with rounding.
    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f

    private fun hitHandle(x: Float, y: Float): ResizeHandle? {
        val r = cropRectPx()
        val t = handleTouchPx / 2f
        // Corners first (they overlap the edge hit areas).
        for ((handle, c) in handleCenters(r)) {
            if (abs(x - c.first) <= t && abs(y - c.second) <= t) return handle
        }
        return null
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val d = displayedRect()
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val handle = hitHandle(event.x, event.y)
                if (handle != null) {
                    dragMode = DragMode.RESIZE
                    dragHandle = handle
                } else if (cropRectPx().contains(event.x, event.y)) {
                    dragMode = DragMode.MOVE
                } else {
                    return false
                }
                dragStartCrop = crop
                downX = event.x
                downY = event.y
                lastX = event.x
                lastY = event.y
                parent?.requestDisallowInterceptTouchEvent(true)
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                if (dragMode == DragMode.NONE) return false
                val dxFrac = (event.x - downX) / d.width()
                val dyFrac = (event.y - downY) / d.height()
                crop = when (dragMode) {
                    DragMode.MOVE -> CropMath.clampCropRect(
                        CropRect(
                            dragStartCrop.x + dxFrac,
                            dragStartCrop.y + dyFrac,
                            dragStartCrop.w,
                            dragStartCrop.h,
                        ),
                    )
                    DragMode.RESIZE -> CropMath.resizeCropRect(
                        dragStartCrop,
                        dragHandle ?: ResizeHandle.SE,
                        dxFrac,
                        dyFrac,
                        aspect.ratio,
                    )
                    else -> crop
                }
                lastX = event.x
                lastY = event.y
                listener?.onCropChanged(crop, true)
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                dragMode = DragMode.NONE
                dragHandle = null
                parent?.requestDisallowInterceptTouchEvent(false)
                return true
            }
        }
        return super.onTouchEvent(event)
    }
}
