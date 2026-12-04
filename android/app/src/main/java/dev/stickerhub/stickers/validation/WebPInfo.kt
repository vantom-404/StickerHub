package dev.stickerhub.stickers.validation

/**
 * Minimal WebP container parser — enough to enforce the official
 * animated-sticker rules without a third-party image library (the
 * official sample uses Fresco's WebPImage for this; we deliberately
 * avoid Fresco and parse the RIFF chunks ourselves — see README.md
 * "Image decoding choice").
 *
 * RIFF layout: "RIFF" + size(4 LE) + "WEBP" + chunks.
 * Each chunk: FourCC(4) + size(4 LE) + payload + pad byte if size odd.
 *
 * - VP8X chunk: byte 0 bit 1 (0x02) = animation flag ("R" bit).
 * - ANIM chunk: present only in animated files.
 * - ANMF chunk: one per frame. Payload: x(3) y(3) w-1(3) h-1(3)
 *   duration_ms(3 LE) flags(1). Duration is in milliseconds.
 *
 * A file is animated iff it contains an ANIM chunk (equivalently, an
 * ANMF chunk). Frame count = number of ANMF chunks. If the structure
 * cannot be parsed at all, [parse] returns null and the caller must
 * treat the file as invalid (never silently assume static).
 */
object WebPInfo {

    data class Info(
        val isAnimated: Boolean,
        /** Duration of each frame in ms, in order. Empty for static. */
        val frameDurationsMs: List<Int>,
    ) {
        val frameCount: Int get() = if (isAnimated) frameDurationsMs.size else 1
        val totalDurationMs: Long get() = frameDurationsMs.sum().toLong()
    }

    fun parse(bytes: ByteArray): Info? {
        if (bytes.size < 12) return null
        if (String(bytes, 0, 4, Charsets.US_ASCII) != "RIFF") return null
        if (String(bytes, 8, 4, Charsets.US_ASCII) != "WEBP") return null
        var offset = 12
        var animated = false
        val durations = ArrayList<Int>()
        while (offset + 8 <= bytes.size) {
            val fourCC = String(bytes, offset, 4, Charsets.US_ASCII)
            val size = readU32LE(bytes, offset + 4)
            // Guard against corrupt sizes running past the buffer.
            // (Long arithmetic: a huge chunk size must not overflow
            // the bounds check into a false "fits".)
            if (size < 0 || offset.toLong() + 8 + size.toLong() > bytes.size) return null
            val payloadStart = offset + 8
            when (fourCC) {
                "ANIM" -> animated = true
                "ANMF" -> {
                    animated = true
                    // Duration: 3 bytes little-endian at payload offset 12.
                    if (size >= 16) {
                        val d = (bytes[payloadStart + 12].toInt() and 0xFF) or
                            ((bytes[payloadStart + 13].toInt() and 0xFF) shl 8) or
                            ((bytes[payloadStart + 14].toInt() and 0xFF) shl 16)
                        durations.add(d)
                    }
                }
            }
            // Chunks are padded to even sizes.
            offset = payloadStart + size + (size and 1)
        }
        return Info(isAnimated = animated, frameDurationsMs = durations)
    }

    private fun readU32LE(bytes: ByteArray, offset: Int): Int {
        return (bytes[offset].toInt() and 0xFF) or
            ((bytes[offset + 1].toInt() and 0xFF) shl 8) or
            ((bytes[offset + 2].toInt() and 0xFF) shl 16) or
            ((bytes[offset + 3].toInt() and 0xFF) shl 24)
    }
}
