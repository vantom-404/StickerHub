package dev.stickerhub.stickers.ui

import android.graphics.Bitmap
import android.graphics.Color
import kotlin.math.sqrt

/**
 * Local chroma-key background removal for Photo to Sticker (v1.7.0).
 *
 * Same idea as the website's local chroma-key fallback: sample the
 * background colour from the photo's corners, then make near-matching
 * pixels transparent with a soft feather. No network, no AI, nothing
 * leaves the device.
 *
 * Honest fallbacks (the original bitmap is ALWAYS kept when removal
 * would be wrong — the caller shows which case hit):
 * - Corners disagree (no solid-colour background) → keep original.
 * - Removal would erase almost everything (subject fills the frame)
 *   → keep original.
 * - Almost nothing removed (no background to remove) → keep original.
 *
 * Works on the 512×512 cropped sticker bitmap, so the key colour is
 * sampled from the exact pixels the sticker will show.
 */
object BackgroundRemoval {

    data class Result(
        val bitmap: Bitmap,
        /** 0..1 of pixels made fully transparent. */
        val removedFraction: Float,
        /** True when the returned bitmap is the untouched original. */
        val keptOriginal: Boolean,
        /** Machine-readable reason when keptOriginal is true. */
        val reason: String?,
    )

    private const val CORNER_PX = 24
    /** Corners must agree within this RGB distance to count as a
     *  solid background. */
    private const val CORNER_SPREAD_MAX = 60.0
    /** Below this distance a pixel is fully transparent. */
    private const val INNER_DIST = 48.0
    /** Above this distance a pixel is fully opaque; between the two
     *  the alpha feathers linearly. */
    private const val OUTER_DIST = 110.0
    /** Removal is a failure when it would erase this much of the frame. */
    private const val ERASE_MAX = 0.92f
    /** Removal is a no-op when it removes less than this. */
    private const val ERASE_MIN = 0.01f

    fun removeBackground(source: Bitmap): Result {
        val w = source.width
        val h = source.height
        if (w < 8 || h < 8) return Result(source, 0f, true, "too_small")

        val corners = listOf(
            sampleBlock(source, 0, 0),
            sampleBlock(source, w - CORNER_PX, 0),
            sampleBlock(source, 0, h - CORNER_PX),
            sampleBlock(source, w - CORNER_PX, h - CORNER_PX),
        )
        // A solid background means all four corners share one colour.
        var maxSpread = 0.0
        for (i in corners.indices) {
            for (j in i + 1 until corners.size) {
                maxSpread = maxOf(maxSpread, colorDistance(corners[i], corners[j]))
            }
        }
        if (maxSpread > CORNER_SPREAD_MAX) {
            return Result(source, 0f, true, "no_solid_background")
        }
        val keyR = corners.sumOf { Color.red(it) } / corners.size
        val keyG = corners.sumOf { Color.green(it) } / corners.size
        val keyB = corners.sumOf { Color.blue(it) } / corners.size

        val out = source.copy(Bitmap.Config.ARGB_8888, true)
        val pixels = IntArray(w * h)
        out.getPixels(pixels, 0, w, 0, 0, w, h)
        var removed = 0
        for (i in pixels.indices) {
            val px = pixels[i]
            val a = Color.alpha(px)
            if (a == 0) {
                removed++
                continue
            }
            val d = colorDistance(
                Color.red(px), Color.green(px), Color.blue(px),
                keyR, keyG, keyB,
            )
            val newA = when {
                d <= INNER_DIST -> 0
                d >= OUTER_DIST -> a
                else -> (a * (d - INNER_DIST) / (OUTER_DIST - INNER_DIST)).toInt()
                    .coerceIn(0, 255)
            }
            if (newA == 0) removed++
            if (newA != a) {
                pixels[i] = Color.argb(newA, Color.red(px), Color.green(px), Color.blue(px))
            }
        }
        val removedFraction = removed.toFloat() / pixels.size
        if (removedFraction > ERASE_MAX) {
            out.recycle()
            return Result(source, removedFraction, true, "would_erase_subject")
        }
        if (removedFraction < ERASE_MIN) {
            out.recycle()
            return Result(source, removedFraction, true, "nothing_to_remove")
        }
        out.setPixels(pixels, 0, w, 0, 0, w, h)
        return Result(out, removedFraction, false, null)
    }

    /** Mean colour of a CORNER_PX square starting at (x0, y0). */
    private fun sampleBlock(source: Bitmap, x0: Int, y0: Int): Int {
        var r = 0L
        var g = 0L
        var b = 0L
        var n = 0L
        for (y in y0 until (y0 + CORNER_PX).coerceAtMost(source.height)) {
            for (x in x0 until (x0 + CORNER_PX).coerceAtMost(source.width)) {
                val px = source.getPixel(x, y)
                r += Color.red(px)
                g += Color.green(px)
                b += Color.blue(px)
                n++
            }
        }
        if (n == 0L) return Color.BLACK
        return Color.rgb((r / n).toInt(), (g / n).toInt(), (b / n).toInt())
    }

    private fun colorDistance(a: Int, b: Int): Double =
        colorDistance(Color.red(a), Color.green(a), Color.blue(a),
            Color.red(b), Color.green(b), Color.blue(b))

    private fun colorDistance(
        r1: Int, g1: Int, b1: Int, r2: Int, g2: Int, b2: Int,
    ): Double {
        val dr = (r1 - r2).toDouble()
        val dg = (g1 - g2).toDouble()
        val db = (b1 - b2).toDouble()
        return sqrt(dr * dr + dg * dg + db * db)
    }
}
