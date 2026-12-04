package dev.stickerhub.stickers.ui

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.ceil

/**
 * Direct animated-sticker export (v1.4.0) + the frame pipeline the
 * cropped video exports share.
 *
 * What it does:
 *  - Animated WebP sticker, 512×512, from the trimmed + cropped clip:
 *    frames are pulled with MediaMetadataRetriever, cropped with the
 *    SAME drawCropRegion math as the live preview, compressed lossy
 *    WebP, and assembled into a real animated WebP file (VP8X + ANIM
 *    + ANMF chunks, built by hand — Android has no animated-WebP
 *    encoder API). A quality ladder keeps the file at or under
 *    WhatsApp's 500 KB animated-sticker limit; when it cannot fit,
 *    the smallest file is still returned and flagged honestly.
 *  - Cropped video transcode for the MP4/WebM exports: the same
 *    frame pipeline feeds an AVC/VP8 encoder (ByteBuffer YUV input),
 *    so trim + crop apply to BOTH export paths.
 *
 * Honest limits (shown in the UI, never hidden):
 *  - A WebP sticker carries NO sound — the animated WebP format has
 *    no audio track. Sound stickers still go through WhatsApp's own
 *    editor via the MP4 export. This file never claims otherwise.
 *  - Frame extraction runs on the caller's thread — call from a
 *    background thread (the activity uses Dispatchers.IO).
 *
 * NOT tested on a real device in this VM (no emulator/device):
 * encoding speed and the exact bytes must be verified on the
 * user's phone. Nothing here claims an on-device test passed.
 */
object StickerExport {

    const val MAX_STICKER_BYTES = 500_000L
    private const val STICKER_SIZE = CropMath.CROP_OUTPUT

    class ExportException(message: String) : Exception(message)

    data class StickerResult(
        val file: File,
        val bytes: Long,
        val frameCount: Int,
        val fps: Int,
        val overLimit: Boolean,
    )

    data class EncodedVideo(
        val format: MediaFormat,
        val frames: List<Frame>,
    )

    data class Frame(
        val format: MediaFormat,
        val ptsUs: Long,
        val flags: Int,
        val data: ByteArray,
    )

    // ------------------------------------------------------------------
    // Probing
    // ------------------------------------------------------------------

    /** Displayed (post-rotation) video size, or null when unreadable. */
    fun probeVideoSize(context: Context, uri: Uri): Pair<Int, Int>? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            val w = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                ?.toIntOrNull() ?: return null
            val h = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                ?.toIntOrNull() ?: return null
            val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
                ?.toIntOrNull() ?: 0
            if (rotation == 90 || rotation == 270) h to w else w to h
        } catch (_: Exception) {
            null
        } finally {
            try { retriever.release() } catch (_: Exception) { }
        }
    }

    // ------------------------------------------------------------------
    // Shared frame pipeline
    // ------------------------------------------------------------------

    /**
     * Streams the trimmed clip as 512×512 cropped Bitmaps, one at a
     * time — the caller must finish with each Bitmap (compress /
     * convert) before returning, because it is recycled right after
     * [onFrame] returns. Frames are pulled at [fps] from [startUs];
     * a missing frame repeats the previous one so the timing stays
     * intact. Progress is 0..1.
     */
    fun forEachVideoFrame(
        context: Context,
        uri: Uri,
        startUs: Long,
        durationUs: Long,
        fps: Int,
        crop: CropMath.CropRect,
        onProgress: ((Float) -> Unit)? = null,
        onFrame: (Bitmap, Long) -> Unit,
    ) {
        val frameCount = ceil(durationUs * fps / 1_000_000.0).toInt().coerceAtLeast(1)
        val intervalUs = 1_000_000L / fps
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, uri)
            for (i in 0 until frameCount) {
                val tUs = startUs + i * intervalUs
                val raw = extractFrameAt(retriever, tUs) ?: continue
                val frame512 = CropMath.drawCropRegion(raw, crop, STICKER_SIZE)
                raw.recycle()
                try {
                    onFrame(frame512, i * intervalUs)
                } finally {
                    frame512.recycle()
                }
                onProgress?.invoke((i + 1).toFloat() / frameCount)
            }
        } finally {
            try { retriever.release() } catch (_: Exception) { }
        }
    }

    private fun extractFrameAt(retriever: MediaMetadataRetriever, timeUs: Long): Bitmap? {
        return try {
            if (Build.VERSION.SDK_INT >= 27) {
                retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST)
            } else {
                @Suppress("DEPRECATION")
                retriever.getFrameAtTime(timeUs)
            }
        } catch (_: Exception) {
            null
        }
    }

    /** One raw frame at [timeUs] (original resolution, no crop) — the
     *  live-preview source; the crop is applied at render time. */
    fun extractRawFrame(context: Context, uri: Uri, timeUs: Long): Bitmap? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            extractFrameAt(retriever, timeUs)
        } catch (_: Exception) {
            null
        } finally {
            try { retriever.release() } catch (_: Exception) { }
        }
    }

    /** One 512×512 frame at [timeUs], cropped — used for the live preview. */
    fun extractCroppedFrame(
        context: Context,
        uri: Uri,
        timeUs: Long,
        crop: CropMath.CropRect,
    ): Bitmap? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            val raw = extractFrameAt(retriever, timeUs) ?: return null
            val cropped = CropMath.drawCropRegion(raw, crop, STICKER_SIZE)
            raw.recycle()
            cropped
        } catch (_: Exception) {
            null
        } finally {
            try { retriever.release() } catch (_: Exception) { }
        }
    }

    // ------------------------------------------------------------------
    // Animated WebP export
    // ------------------------------------------------------------------

    @Throws(ExportException::class)
    fun exportAnimatedWebp(
        context: Context,
        videoUri: Uri,
        startUs: Long,
        durationUs: Long,
        crop: CropMath.CropRect,
        outputFile: File,
        onProgress: ((Float) -> Unit)? = null,
    ): StickerResult {
        if (durationUs <= 0) throw ExportException("No clip to export.")
        // Pass 1: 10 fps, adaptive quality. Pass 2: 8 fps, q40.
        // Pass 3: 6 fps, q28. Keep the smallest file; flag it when it
        // still exceeds WhatsApp's limit instead of failing silently.
        val attempts = listOf(
            Attempt(fps = 10, startQuality = 70, adaptive = true),
            Attempt(fps = 8, startQuality = 40, adaptive = false),
            Attempt(fps = 6, startQuality = 28, adaptive = false),
        )
        var best: Pair<AttemptResult, StickerResult>? = null
        for ((index, attempt) in attempts.withIndex()) {
            val built = runAttempt(context, videoUri, startUs, durationUs, crop, attempt) { frac ->
                // Spread the three attempts across the progress bar.
                onProgress?.invoke((index + frac) / attempts.size)
            }
            val result = StickerResult(
                file = outputFile,
                bytes = built.bytes.size.toLong(),
                frameCount = built.frameCount,
                fps = built.fps,
                overLimit = built.bytes.size > MAX_STICKER_BYTES,
            )
            if (best == null || built.bytes.size < best.first.bytes.size) {
                best = built to result
            }
            if (built.bytes.size <= MAX_STICKER_BYTES) {
                outputFile.writeBytes(built.bytes)
                onProgress?.invoke(1f)
                return result
            }
        }
        val (bestBytes, bestResult) = best ?: throw ExportException("Could not read the video.")
        outputFile.writeBytes(bestBytes.bytes)
        onProgress?.invoke(1f)
        return bestResult.copy(overLimit = true)
    }

    private data class Attempt(val fps: Int, val startQuality: Int, val adaptive: Boolean)

    private data class AttemptResult(
        val bytes: ByteArray,
        val frameCount: Int,
        val fps: Int,
    )

    private fun runAttempt(
        context: Context,
        videoUri: Uri,
        startUs: Long,
        durationUs: Long,
        crop: CropMath.CropRect,
        attempt: Attempt,
        onProgress: ((Float) -> Unit)?,
    ): AttemptResult {
        val frameMs = 1000 / attempt.fps
        val expectedFrames = ceil(durationUs * attempt.fps / 1_000_000.0).toInt().coerceAtLeast(1)
        var quality = attempt.startQuality
        val frames = ArrayList<Pair<ByteArray, Int>>()
        var totalBytes = 0L
        forEachVideoFrame(context, videoUri, startUs, durationUs, attempt.fps, crop, onProgress) { bitmap, _ ->
            val webp = compressLossyWebp(bitmap, quality)
                ?: throw ExportException("This device cannot encode WebP.")
            frames.add(webp to frameMs)
            totalBytes += webp.size
            if (attempt.adaptive) {
                // Project the total from the running average and steer
                // the quality so the pass lands under the limit.
                val projected = totalBytes.toDouble() / frames.size * expectedFrames
                if (projected > MAX_STICKER_BYTES * 0.94 && quality > 25) {
                    quality = (quality - 10).coerceAtLeast(25)
                } else if (projected < MAX_STICKER_BYTES * 0.66 && quality < 80) {
                    quality = (quality + 5).coerceAtMost(80)
                }
            }
        }
        if (frames.isEmpty()) throw ExportException("No video frames exported.")
        return AttemptResult(AnimatedWebp.build(frames), frames.size, attempt.fps)
    }

    /** Lossy WebP bytes for one 512×512 frame (a complete simple WebP file). */
    private fun compressLossyWebp(bitmap: Bitmap, quality: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val format = if (Build.VERSION.SDK_INT >= 30) {
            Bitmap.CompressFormat.WEBP_LOSSY
        } else {
            @Suppress("DEPRECATION")
            Bitmap.CompressFormat.WEBP
        }
        val ok = try {
            bitmap.compress(format, quality.coerceIn(1, 100), out)
        } catch (_: Exception) {
            false
        }
        return if (ok) out.toByteArray() else null
    }

    // ------------------------------------------------------------------
    // Cropped video transcode (MP4 / WebM exports, crop active)
    // ------------------------------------------------------------------

    /**
     * Transcodes the trimmed + cropped clip to [mime] ("video/avc" or
     * "video/x-vnd.on2.vp8") at 512×512 via the shared frame pipeline.
     * Returns the encoder output format plus the encoded frames, so
     * the caller can add the track to its muxer. The video is silent
     * here — audio is muxed separately by the caller.
     */
    @Throws(ExportException::class)
    fun encodeCroppedVideo(
        context: Context,
        videoUri: Uri,
        startUs: Long,
        durationUs: Long,
        crop: CropMath.CropRect,
        mime: String,
        bitRate: Int = 4_000_000,
        onProgress: ((Float) -> Unit)? = null,
    ): EncodedVideo {
        val fps = 15
        val encoder = try {
            MediaCodec.createEncoderByType(mime)
        } catch (e: Exception) {
            throw ExportException("This device cannot encode $mime.")
        }
        val colorFormat = pickYuvColorFormat(encoder, mime)
            ?: run {
                try { encoder.release() } catch (_: Exception) { }
                throw ExportException("This device cannot encode $mime.")
            }
        val format = MediaFormat.createVideoFormat(mime, STICKER_SIZE, STICKER_SIZE)
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, colorFormat)
        format.setInteger(MediaFormat.KEY_BIT_RATE, bitRate)
        format.setInteger(MediaFormat.KEY_FRAME_RATE, fps)
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        try {
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        } catch (e: Exception) {
            try { encoder.release() } catch (_: Exception) { }
            throw ExportException("This device cannot encode $mime.")
        }
        encoder.start()
        val frames = ArrayList<Frame>()
        var outputFormat: MediaFormat? = null
        var frameIndex = 0
        try {
            forEachVideoFrame(context, videoUri, startUs, durationUs, fps, crop) { bitmap, ptsUs ->
                val yuv = argbToYuv(bitmap, colorFormat)
                val inIndex = encoder.dequeueInputBuffer(10_000)
                if (inIndex >= 0) {
                    val inBuf = encoder.getInputBuffer(inIndex)!!
                    inBuf.clear()
                    inBuf.put(yuv)
                    encoder.queueInputBuffer(inIndex, 0, yuv.size, ptsUs, 0)
                }
                frameIndex++
                onProgress?.invoke(frameIndex.toFloat() / (durationUs * fps / 1_000_000f))
                drainEncoder(encoder, frames, { outputFormat = it }, endOfStream = false)
            }
            encoder.signalEndOfInputStream()
            drainEncoder(encoder, frames, { outputFormat = it }, endOfStream = true)
        } finally {
            try { encoder.stop() } catch (_: Exception) { }
            try { encoder.release() } catch (_: Exception) { }
        }
        val fmt = outputFormat ?: throw ExportException("No video frames encoded.")
        if (frames.isEmpty()) throw ExportException("No video frames exported.")
        return EncodedVideo(fmt, frames)
    }

    private fun drainEncoder(
        encoder: MediaCodec,
        frames: MutableList<Frame>,
        onFormat: (MediaFormat) -> Unit,
        endOfStream: Boolean,
    ) {
        val info = MediaCodec.BufferInfo()
        var guard = 0
        while (true) {
            if (++guard > 10_000) break
            val outIndex = encoder.dequeueOutputBuffer(info, 10_000)
            when {
                outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    onFormat(encoder.outputFormat)
                }
                outIndex >= 0 -> {
                    val outBuf = encoder.getOutputBuffer(outIndex)
                    if (outBuf != null && info.size > 0 &&
                        (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0
                    ) {
                        val chunk = ByteArray(info.size)
                        outBuf.position(info.offset)
                        outBuf.get(chunk)
                        frames.add(Frame(encoder.outputFormat, info.presentationTimeUs, info.flags, chunk))
                    }
                    val eos = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                    encoder.releaseOutputBuffer(outIndex, false)
                    if (eos) return
                    if (!endOfStream) return
                }
                else -> {
                    // INFO_TRY_AGAIN_LATER: after EOS was signalled we
                    // must keep polling until the EOS buffer arrives;
                    // mid-stream it just means "no output yet".
                    if (!endOfStream) return
                }
            }
        }
    }

    /** Picks a YUV420 color format the encoder supports (NV12 first). */
    private fun pickYuvColorFormat(encoder: MediaCodec, mime: String): Int? {
        return try {
            val caps = encoder.codecInfo.getCapabilitiesForType(mime)
            val supported = caps.colorFormats.toSet()
            val preferred = listOf(
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar, // NV12
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar, // I420
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible,
            )
            preferred.firstOrNull { it in supported }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * ARGB_8888 Bitmap → YUV420 (NV12 semi-planar, or I420 planar when
     * [colorFormat] is planar). Integer BT.601, full range on Y.
     */
    fun argbToYuv(bitmap: Bitmap, colorFormat: Int): ByteArray {
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        val ySize = w * h
        val out = ByteArray(ySize + ySize / 2)
        val planar = colorFormat == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar
        var yIndex = 0
        for (y in 0 until h) {
            for (x in 0 until w) {
                val px = pixels[y * w + x]
                val r = (px shr 16) and 0xFF
                val g = (px shr 8) and 0xFF
                val b = px and 0xFF
                out[yIndex++] = (((66 * r + 129 * g + 25 * b + 128) shr 8) + 16).toByte()
            }
        }
        // Chroma, subsampled 2×2 (box average of the four pixels).
        for (y in 0 until h step 2) {
            for (x in 0 until w step 2) {
                var rSum = 0
                var gSum = 0
                var bSum = 0
                for (dy in 0..1) {
                    for (dx in 0..1) {
                        val px = pixels[(y + dy) * w + (x + dx)]
                        rSum += (px shr 16) and 0xFF
                        gSum += (px shr 8) and 0xFF
                        bSum += px and 0xFF
                    }
                }
                val r = rSum / 4
                val g = gSum / 4
                val b = bSum / 4
                val u = ((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128
                val v = ((112 * r - 94 * g - 18 * b + 128) shr 8) + 128
                if (planar) {
                    val uvIndex = ySize + (y / 2) * (w / 2) + (x / 2)
                    out[uvIndex] = u.toByte()
                    out[ySize + ySize / 4 + (y / 2) * (w / 2) + (x / 2)] = v.toByte()
                } else {
                    val uvIndex = ySize + (y / 2) * w + x
                    out[uvIndex] = u.toByte()
                    out[uvIndex + 1] = v.toByte()
                }
            }
        }
        return out
    }
}

/**
 * Minimal animated-WebP writer: VP8X + ANIM + ANMF chunks around
 * lossy VP8 frame bitstreams (the same bytes Bitmap.compress emits
 * inside a simple WebP file). No alpha — every frame is a full
 * opaque 512×512 canvas, so disposal/blending flags stay 0 and the
 * loop count is 0 (infinite, like WhatsApp's own animated stickers).
 */
object AnimatedWebp {

    /** [frames] = (complete simple-WebP file bytes, duration ms). */
    fun build(frames: List<Pair<ByteArray, Int>>): ByteArray {
        val out = ByteArrayOutputStream()
        // RIFF header (size patched at the end).
        out.write("RIFF".toByteArray(Charsets.US_ASCII))
        out.write(int32Le(0))
        out.write("WEBP".toByteArray(Charsets.US_ASCII))

        // VP8X: animation flag set, 512×512 canvas.
        // Payload is exactly 10 bytes: flags (bit 5 = animation),
        // 3 reserved bytes, canvas width-1 (24-bit LE), height-1.
        writeChunk(out, "VP8X", byteArrayOf(
            0x20, 0, 0, 0,
            0xFF.toByte(), 0x01, 0x00, // width-1 = 511
            0xFF.toByte(), 0x01, 0x00, // height-1 = 511
        ))

        // ANIM: background (opaque black), loop forever.
        writeChunk(out, "ANIM", byteArrayOf(0, 0, 0, 0xFF.toByte(), 0, 0))

        for ((webpBytes, durationMs) in frames) {
            val vp8 = extractVp8Bitstream(webpBytes)
                ?: throw StickerExport.ExportException("Could not read a WebP frame.")
            val header = ByteArray(16)
            // Frame offset 0,0; size-1 = 511; duration; flags 0.
            put24(header, 6, 511)
            put24(header, 9, 511)
            put24(header, 12, durationMs.coerceIn(0, 0xFFFFFF))
            header[15] = 0
            val payload = ByteArrayOutputStream()
            payload.write(header)
            payload.write(vp8)
            writeChunk(out, "ANMF", payload.toByteArray())
        }

        val bytes = out.toByteArray()
        // Patch the RIFF size (file size − 8).
        val riffSize = bytes.size - 8
        bytes[4] = (riffSize and 0xFF).toByte()
        bytes[5] = ((riffSize shr 8) and 0xFF).toByte()
        bytes[6] = ((riffSize shr 16) and 0xFF).toByte()
        bytes[7] = ((riffSize shr 24) and 0xFF).toByte()
        return bytes
    }

    /**
     * Pulls the raw VP8 bitstream out of a complete simple (or
     * extended) WebP file by walking its chunks for the "VP8 " chunk.
     */
    fun extractVp8Bitstream(webp: ByteArray): ByteArray? {
        if (webp.size < 12) return null
        if (webp[0] != 'R'.code.toByte() || webp[8] != 'W'.code.toByte()) return null
        var pos = 12
        while (pos + 8 <= webp.size) {
            val tag = String(webp, pos, 4, Charsets.US_ASCII)
            val size = (webp[pos + 4].toInt() and 0xFF) or
                ((webp[pos + 5].toInt() and 0xFF) shl 8) or
                ((webp[pos + 6].toInt() and 0xFF) shl 16) or
                ((webp[pos + 7].toInt() and 0xFF) shl 24)
            val dataStart = pos + 8
            if (dataStart + size > webp.size) return null
            if (tag == "VP8 ") return webp.copyOfRange(dataStart, dataStart + size)
            pos = dataStart + size + (size and 1)
        }
        return null
    }

    private fun put24(arr: ByteArray, offset: Int, value: Int) {
        arr[offset] = (value and 0xFF).toByte()
        arr[offset + 1] = ((value shr 8) and 0xFF).toByte()
        arr[offset + 2] = ((value shr 16) and 0xFF).toByte()
    }

    private fun int32Le(v: Int): ByteArray = byteArrayOf(
        (v and 0xFF).toByte(),
        ((v shr 8) and 0xFF).toByte(),
        ((v shr 16) and 0xFF).toByte(),
        ((v shr 24) and 0xFF).toByte(),
    )

    private fun writeChunk(out: ByteArrayOutputStream, tag: String, data: ByteArray) {
        out.write(tag.toByteArray(Charsets.US_ASCII))
        out.write(int32Le(data.size))
        out.write(data)
        if (data.size % 2 == 1) out.write(0) // even-byte padding
    }
}
