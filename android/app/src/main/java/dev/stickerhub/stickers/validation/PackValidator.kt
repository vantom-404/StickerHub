package dev.stickerhub.stickers.validation

import android.graphics.BitmapFactory
import dev.stickerhub.stickers.api.Pack
import dev.stickerhub.stickers.api.StickerItem
import dev.stickerhub.stickers.data.PackCache.CachedSticker
import java.io.File

/**
 * Port of the official StickerPackValidator rules (contract doc §3,
 * checklist item 8) plus the tray rule. Every rule produces a
 * human-readable [ValidationIssue]; errors block the add flow, warnings
 * do not but are shown to the user.
 *
 * Exact numbers (official README + StickerPackValidator.java):
 * - sticker exactly 512×512 px, WebP only
 * - static ≤ 100 KB (100 × 1024 B), animated ≤ 500 KB (500 × 1024 B)
 * - tray 96×96 px (validator accepts 24–512; we require exactly 96,
 *   because we generate it ourselves at 96×96), static, ≤ 50 KB
 * - 3–30 stickers per pack, never a mix of static + animated
 * - name / publisher / identifier each ≤ 128 chars, non-empty
 * - identifier charset [\w\-.,'\s]+, must not contain ".."
 * - 1–3 emoji per sticker
 * - accessibility text ≤ 125 chars (static) / ≤ 255 (animated)
 * - animated: each frame ≥ 8 ms, total ≤ 10 s
 * - no empty or missing files
 *
 * Deliberately NOT "fixed" silently: a pack that fails a count or size
 * rule is rejected with the full error list. The only normalisation is
 * an empty emoji, which is defaulted to "😀" with an explicit warning —
 * this mirrors the website ZIP manifest (client/src/lib.tsx), which
 * substitutes "😀" when the server emoji is empty. Counts, dimensions
 * and sizes are never adjusted.
 *
 * Transparency: the official README requires a transparent background,
 * but the sample validator does not enforce it programmatically. We
 * check it and report a WARNING (not an error), so an opaque square is
 * flagged honestly without blocking packs the sample itself would pass.
 */
object PackValidator {

    const val STICKER_WIDTH = 512
    const val STICKER_HEIGHT = 512
    const val STATIC_MAX_BYTES = 100 * 1024L
    const val ANIMATED_MAX_BYTES = 500 * 1024L
    const val TRAY_SIZE = 96
    const val TRAY_MAX_BYTES = 50 * 1024L
    const val STICKERS_MIN = 3
    const val STICKERS_MAX = 30
    const val CHAR_MAX = 128
    const val EMOJI_MIN = 1
    const val EMOJI_MAX = 3
    const val A11Y_STATIC_MAX = 125
    const val A11Y_ANIMATED_MAX = 255
    const val ANIM_FRAME_MIN_MS = 8
    const val ANIM_TOTAL_MAX_MS = 10_000L

    private val IDENTIFIER_REGEX = Regex("""[\w\-.,'\s]+""")

    data class ValidationIssue(val message: String, val isError: Boolean)
    data class Result(val issues: List<ValidationIssue>) {
        val errors: List<String> get() = issues.filter { it.isError }.map { it.message }
        val warnings: List<String> get() = issues.filter { !it.isError }.map { it.message }
        val isValid: Boolean get() = errors.isEmpty()
    }

    /**
     * @param pack the pack as returned by getPack
     * @param cached the downloaded files, in pack order (same order as
     *   [Pack.stickers]); each entry pairs the sticker with its local file
     * @param trayFile the generated 96×96 tray PNG (or null if generation failed)
     */
    fun validate(pack: Pack, cached: List<CachedSticker>, trayFile: File?): Result {
        val issues = ArrayList<ValidationIssue>()
        fun error(msg: String) = issues.add(ValidationIssue(msg, true))
        fun warn(msg: String) = issues.add(ValidationIssue(msg, false))

        // --- pack-level ---
        if (pack.name.isBlank() || pack.name.length > CHAR_MAX) {
            error("Pack name must be 1–$CHAR_MAX characters (got ${pack.name.length}).")
        }
        if (pack.publisher.isBlank() || pack.publisher.length > CHAR_MAX) {
            error("Publisher name must be 1–$CHAR_MAX characters (got ${pack.publisher.length}).")
        }
        val id = pack.identifier
        if (id.isBlank() || id.length > CHAR_MAX || !IDENTIFIER_REGEX.matches(id) || id.contains("..")) {
            error("Pack identifier \"$id\" is not valid (allowed: letters, digits, _ - . ' space; max $CHAR_MAX chars; no \"..\").")
        }
        if (pack.stickers.size < STICKERS_MIN) {
            error(
                "Pack needs at least $STICKERS_MIN stickers — it has ${pack.stickers.size}. " +
                    "WhatsApp rejects packs below the minimum.",
            )
        }
        if (pack.stickers.size > STICKERS_MAX) {
            error("Pack has ${pack.stickers.size} stickers — the maximum is $STICKERS_MAX.")
        }
        if (cached.size != pack.stickers.size) {
            error("Only ${cached.size} of ${pack.stickers.size} sticker files could be downloaded.")
        }

        // --- per-sticker ---
        var sawStatic = false
        var sawAnimated = false
        for ((index, entry) in cached.withIndex()) {
            val sticker = entry.sticker
            val label = "Sticker ${index + 1} (\"${sticker.name.ifBlank { "unnamed" }}\")"
            val file = entry.file
            if (!file.exists() || file.length() == 0L) {
                error("$label: file is missing or empty.")
                continue
            }
            val bytes = runCatching { file.readBytes() }.getOrNull()
            if (bytes == null) {
                error("$label: file could not be read.")
                continue
            }
            // Dimensions — decode bounds only, no full bitmap needed here.
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
            if (opts.outWidth != STICKER_WIDTH || opts.outHeight != STICKER_HEIGHT) {
                error(
                    "$label: must be exactly ${STICKER_WIDTH}×${STICKER_HEIGHT} px " +
                        "(got ${opts.outWidth}×${opts.outHeight}).",
                )
            }
            if (opts.outMimeType != "image/webp") {
                error("$label: must be WebP (got ${opts.outMimeType ?: "unknown"}).")
            }
            // Animated-ness is derived from the bytes, not trusted from
            // the server's client-asserted `kind` field.
            val webp = WebPInfo.parse(bytes)
            if (webp == null) {
                error("$label: file is not a readable WebP image.")
                continue
            }
            if (webp.isAnimated) sawAnimated = true else sawStatic = true
            if (webp.isAnimated && sticker.kind == "static") {
                warn("$label: server says \"static\" but the file is animated — treating it as animated.")
            }
            if (!webp.isAnimated && sticker.kind == "animated") {
                warn("$label: server says \"animated\" but the file has a single frame — treating it as static.")
            }
            val limit = if (webp.isAnimated) ANIMATED_MAX_BYTES else STATIC_MAX_BYTES
            if (file.length() > limit) {
                error(
                    "$label: file is ${file.length() / 1024} KB — " +
                        if (webp.isAnimated) "animated stickers must be ≤ 500 KB."
                        else "static stickers must be ≤ 100 KB.",
                )
            }
            // Animated frame rules.
            if (webp.isAnimated) {
                if (webp.frameDurationsMs.isEmpty()) {
                    warn("$label: animated file has no readable frame durations — frame rules could not be checked.")
                } else {
                    val tooShort = webp.frameDurationsMs.filter { it < ANIM_FRAME_MIN_MS }
                    if (tooShort.isNotEmpty()) {
                        error("$label: ${tooShort.size} frame(s) are shorter than $ANIM_FRAME_MIN_MS ms.")
                    }
                    if (webp.totalDurationMs > ANIM_TOTAL_MAX_MS) {
                        error("$label: total animation is ${webp.totalDurationMs} ms — the maximum is $ANIM_TOTAL_MAX_MS ms.")
                    }
                }
            }
            // Emoji: 1–3. Empty is normalised to the default with a warning
            // (mirrors the website ZIP manifest); more than 3 is an error.
            val emojis = splitEmojis(sticker.emoji)
            if (emojis.isEmpty()) {
                warn("$label: no emoji set — using \"😀\" as the default (as the website export does).")
            } else if (emojis.size > EMOJI_MAX) {
                error("$label: has ${emojis.size} emoji — the maximum is $EMOJI_MAX.")
            }
            // Accessibility text: the sticker name is used as the label.
            val a11yLimit = if (webp.isAnimated) A11Y_ANIMATED_MAX else A11Y_STATIC_MAX
            if (sticker.name.length > a11yLimit) {
                error("$label: name is ${sticker.name.length} characters — accessibility text must be ≤ $a11yLimit.")
            }
            // Transparency (warning only — see class doc).
            if (!hasAnyTransparentPixel(bytes)) {
                warn("$label: image has no transparent pixels — it will appear as a solid square in WhatsApp. A transparent background is recommended.")
            }
        }
        if (sawStatic && sawAnimated) {
            error("Pack mixes static and animated stickers — a pack must be all-static or all-animated.")
        }

        // --- tray ---
        if (trayFile == null || !trayFile.exists() || trayFile.length() == 0L) {
            error("Tray image could not be generated from the pack cover.")
        } else {
            if (trayFile.length() > TRAY_MAX_BYTES) {
                error("Tray image is ${trayFile.length() / 1024} KB — the maximum is 50 KB.")
            }
            val tOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(trayFile.absolutePath, tOpts)
            if (tOpts.outWidth != TRAY_SIZE || tOpts.outHeight != TRAY_SIZE) {
                error("Tray image must be ${TRAY_SIZE}×${TRAY_SIZE} px (got ${tOpts.outWidth}×${tOpts.outHeight}).")
            }
        }
        return Result(issues)
    }

    /** Emojis arrive as a single string; split into individual emoji.
     *  The server stores them unseparated (e.g. "😀😂") or empty. Splitting
     *  on Unicode code points is a good approximation for counting. */
    fun splitEmojis(emoji: String): List<String> {
        val out = ArrayList<String>()
        var i = 0
        while (i < emoji.length) {
            val cp = emoji.codePointAt(i)
            val len = Character.charCount(cp)
            val s = emoji.substring(i, i + len)
            if (!s.isBlank()) out.add(s)
            i += len
        }
        return out
    }

    /** The emoji string the provider must return for a sticker:
     *  the server emoji, comma-joined, or the default when empty. */
    fun providerEmoji(sticker: StickerItem): String {
        val emojis = splitEmojis(sticker.emoji)
        return if (emojis.isEmpty()) "😀" else emojis.joinToString(",")
    }

    /** True if at least one pixel is fully transparent. Decodes the full
     *  bitmap once per sticker; 512×512 is small enough for a background
     *  thread. A sampled scan would be faster but could miss a thin
     *  transparent border, so the full scan is used. */
    private fun hasAnyTransparentPixel(bytes: ByteArray): Boolean {
        val bitmap = runCatching {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }.getOrNull() ?: return false
        return try {
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            pixels.any { (it ushr 24) < 255 }
        } finally {
            bitmap.recycle()
        }
    }
}
