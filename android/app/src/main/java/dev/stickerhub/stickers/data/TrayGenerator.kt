package dev.stickerhub.stickers.data

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.File
import java.io.FileOutputStream

/**
 * Tray generation.
 *
 * THE SITE HAS NO 96×96 TRAY (01-analysis.md §2.4): the pack "cover" is
 * just a full-size 512×512 sticker file, reused as-is in the ZIP and in
 * getPackExport. WhatsApp requires a 96×96 tray ≤ 50 KB, so the app
 * generates it itself at import time by downscaling the cover to
 * exactly 96×96 and encoding it as PNG (the official sample serves the
 * tray as PNG; getType() returns image/png for it).
 *
 * The tray is the first sticker's image when the pack has no separate
 * cover URL. Downscaling a 512×512 source to 96×96 with bilinear
 * filtering keeps the art recognisable; no cropping is applied (the
 * whole sticker is scaled to fit).
 *
 * @return true if a valid 96×96 PNG ≤ 50 KB was written to [dest].
 */
object TrayGenerator {

    const val TRAY_PX = 96
    private const val TRAY_MAX_BYTES = 50 * 1024L

    fun generate(coverFile: File, dest: File): Boolean {
        val source = BitmapFactory.decodeFile(coverFile.absolutePath) ?: return false
        return try {
            val scaled = Bitmap.createScaledBitmap(source, TRAY_PX, TRAY_PX, true)
            try {
                FileOutputStream(dest).use { out ->
                    // PNG is lossless; quality is ignored. A 96×96 PNG is
                    // normally far below 50 KB; if it is not, the validator
                    // will reject the pack rather than silently degrading
                    // the tray.
                    scaled.compress(Bitmap.CompressFormat.PNG, 100, out)
                }
                dest.exists() && dest.length() in 1..TRAY_MAX_BYTES
            } finally {
                if (scaled !== source) scaled.recycle()
            }
        } finally {
            source.recycle()
        }
    }
}
