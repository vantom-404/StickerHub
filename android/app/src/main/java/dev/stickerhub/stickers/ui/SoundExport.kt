package dev.stickerhub.stickers.ui

import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.view.Surface
import java.io.File
import java.nio.ByteBuffer

/**
 * Sound-sticker export engine (in-app SoundMaker).
 *
 * What it does, mirroring the website's SoundMaker:
 *  - Trims a video to a window [startUs, startUs + durationUs]
 *    (duration capped to 1–10 s, same as the site).
 *  - Audio: keep the video's original audio, replace it with an
 *    attached audio file / voice recording, or export video-only.
 *  - Output: MP4 (H.264 video + AAC audio) via MediaMuxer when the
 *    device has an AVC encoder (practically every device). WebM
 *    (VP8 video + Opus audio) fallback when no AVC encoder exists.
 *
 * What it does NOT do (honest limits, same as the site):
 *  - It does NOT create a WhatsApp sound sticker directly — the
 *    official pack route cannot carry sound. The exported video is
 *    for WhatsApp's own sticker editor, exactly like the site's MP4.
 *  - Spatial crop (v1.4.0): when the crop is not the full frame,
 *    the video is re-encoded at 512×512 through the shared frame
 *    pipeline (StickerExport) — trim + crop apply to BOTH export
 *    paths. With the full frame, the MP4 path still sample-copies
 *    the video (fast, lossless); only a real crop re-encodes.
 *  - It does NOT mix the original audio with an attached file: the
 *    attached audio replaces it, starting at the clip start.
 *
 * All work runs on the caller's thread — call from a background
 * thread (the activity uses Dispatchers.IO).
 *
 * NOT tested on a real device in this VM (no emulator/device):
 * the export code paths compile, but video/audio encoding and
 * playback must be verified on the user's phone.
 */
object SoundExport {

    enum class AudioMode { ORIGINAL, REPLACE, NONE }
    enum class Format { MP4, WEBM }

    data class Request(
        val videoUri: Uri,
        val startUs: Long,
        val durationUs: Long,
        val audioMode: AudioMode,
        val audioUri: Uri?,
        /** Spatial crop, fractions of the frame (v1.4.0). Full = no crop. */
        val crop: CropMath.CropRect = CropMath.FULL_CROP,
    )

    data class Result(
        val file: File,
        val format: Format,
        val durationUs: Long,
        val hasAudio: Boolean,
        val note: String? = null,
    )

    class ExportException(message: String) : Exception(message)

    const val MIN_CLIP_US: Long = 1_000_000L
    const val MAX_CLIP_US: Long = 10_000_000L
    private const val TIMEOUT_US = 10_000L

    /**
     * Advertised pick-time caps (Phase 3.4; same as the website's
     * SoundMaker: MAX_VIDEO_BYTES = 50 MB, MAX_AUDIO_BYTES = 16 MB).
     * Enforced in SoundMakerActivity when a video/audio file is
     * picked — an oversized pick is rejected with a clear error
     * instead of failing late during export.
     */
    const val MAX_VIDEO_BYTES: Long = 50L * 1024 * 1024
    const val MAX_AUDIO_BYTES: Long = 16L * 1024 * 1024

    /**
     * File size in bytes for a content:// Uri, or -1 when unknown.
     * Tries OpenableColumns.SIZE first, then the file descriptor's
     * stat size. Unknown size fails open (the caller allows the
     * pick) — a cap is only enforced when it is measurable.
     */
    fun probeFileSize(context: Context, uri: Uri): Long {
        try {
            context.contentResolver.query(
                uri, arrayOf(android.provider.OpenableColumns.SIZE), null, null, null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE)
                    if (idx >= 0) {
                        val size = cursor.getLong(idx)
                        if (size >= 0) return size
                    }
                }
            }
        } catch (_: Exception) { }
        return try {
            context.contentResolver.openFileDescriptor(uri, "r")?.use { pfd ->
                pfd.statSize.takeIf { it >= 0 } ?: -1L
            } ?: -1L
        } catch (_: Exception) {
            -1L
        }
    }

    // ------------------------------------------------------------------
    // Capability probes
    // ------------------------------------------------------------------

    private fun hasEncoder(mime: String): Boolean {
        return try {
            MediaCodecList(MediaCodecList.REGULAR_CODECS)
                .findEncoderForFormat(MediaFormat.createVideoFormat(mime, 320, 240)) != null
        } catch (_: Exception) {
            false
        }
    }

    fun hasAvcEncoder(): Boolean = hasEncoder(MediaFormat.MIMETYPE_VIDEO_AVC)

    fun hasAacEncoder(): Boolean {
        return try {
            MediaCodecList(MediaCodecList.REGULAR_CODECS)
                .findEncoderForFormat(MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 44100, 2)) != null
        } catch (_: Exception) {
            false
        }
    }

    fun hasVp8Encoder(): Boolean = hasEncoder("video/x-vnd.on2.vp8")

    fun hasOpusEncoder(): Boolean {
        return try {
            MediaCodecList(MediaCodecList.REGULAR_CODECS)
                .findEncoderForFormat(MediaFormat.createAudioFormat("audio/opus", 48000, 2)) != null
        } catch (_: Exception) {
            false
        }
    }

    // ------------------------------------------------------------------
    // Probing helpers
    // ------------------------------------------------------------------

    /** Video duration in microseconds, or -1 when unknown. */
    fun probeDurationUs(context: Context, uri: Uri): Long {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            val ms = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull() ?: return -1L
            ms * 1000L
        } catch (_: Exception) {
            -1L
        } finally {
            try { retriever.release() } catch (_: Exception) { }
        }
    }

    /** True when the video has an audio track. */
    fun probeHasAudio(context: Context, uri: Uri): Boolean {
        val (extractor, pfd) = openExtractor(context, uri) ?: return false
        return try {
            (0 until extractor.trackCount).any { i ->
                extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                    ?.startsWith("audio/") == true
            }
        } catch (_: Exception) {
            false
        } finally {
            extractor.release()
            try { pfd?.close() } catch (_: Exception) { }
        }
    }

    /**
     * Opens a MediaExtractor on a content:// Uri.
     * MediaExtractor has no setDataSource(Context, Uri) overload (only
     * the 3-arg form with headers, API 26+), so on API 21–25 a
     * FileDescriptor is used instead. Returns the extractor plus the
     * ParcelFileDescriptor the caller must close (null on API 26+).
     */
    private fun openExtractor(
        context: Context,
        uri: Uri,
    ): Pair<MediaExtractor, android.os.ParcelFileDescriptor?>? {
        val extractor = MediaExtractor()
        return try {
            if (Build.VERSION.SDK_INT >= 26) {
                extractor.setDataSource(context, uri, null)
                extractor to null
            } else {
                val pfd = context.contentResolver.openFileDescriptor(uri, "r")
                    ?: return null
                extractor.setDataSource(pfd.fileDescriptor)
                extractor to pfd
            }
        } catch (_: Exception) {
            try { extractor.release() } catch (_: Exception) { }
            null
        }
    }

    // ------------------------------------------------------------------
    // Entry point
    // ------------------------------------------------------------------

    @Throws(ExportException::class)
    fun export(
        context: Context,
        request: Request,
        outputFile: File,
        onProgress: ((Float) -> Unit)? = null,
    ): Result {
        val videoDurationUs = probeDurationUs(context, request.videoUri)
        if (videoDurationUs <= 0) {
            throw ExportException("Could not read the video (unsupported file?).")
        }
        val startUs = request.startUs.coerceIn(0L, (videoDurationUs - MIN_CLIP_US).coerceAtLeast(0L))
        val durationUs = request.durationUs
            .coerceIn(MIN_CLIP_US, MAX_CLIP_US)
            .coerceAtMost((videoDurationUs - startUs).coerceAtLeast(MIN_CLIP_US))
        val endUs = startUs + durationUs

        return if (hasAvcEncoder()) {
            if (request.crop.isFullFrame()) {
                exportMp4(context, request, outputFile, startUs, durationUs, endUs, onProgress)
            } else {
                exportMp4Cropped(context, request, outputFile, startUs, durationUs, endUs, onProgress)
            }
        } else {
            if (request.crop.isFullFrame()) {
                exportWebm(context, request, outputFile, startUs, durationUs, endUs, onProgress)
            } else {
                exportWebmCropped(context, request, outputFile, startUs, durationUs, endUs, onProgress)
            }
        }
    }

    // ------------------------------------------------------------------
    // MP4 path: sample-copy video (+ original audio), transcode audio
    // to AAC only when it is replaced.
    // ------------------------------------------------------------------

    @Throws(ExportException::class)
    private fun exportMp4(
        context: Context,
        request: Request,
        outputFile: File,
        startUs: Long,
        durationUs: Long,
        endUs: Long,
        onProgress: ((Float) -> Unit)?,
    ): Result {
        if (request.audioMode == AudioMode.REPLACE && !hasAacEncoder()) {
            throw ExportException("This device cannot encode AAC audio.")
        }
        val (extractor, extractorPfd) = openExtractor(context, request.videoUri)
            ?: throw ExportException("Could not read the video (unsupported file?).")
        var muxer: MediaMuxer? = null
        try {
            val videoTrack = findTrack(extractor, "video/")
            if (videoTrack < 0) throw ExportException("No video track in this file.")
            val videoFormat = extractor.getTrackFormat(videoTrack)
            val audioTrack = findTrack(extractor, "audio/")

            // Replaced audio is transcoded FIRST (into memory — at most
            // 10 s of 128 kbps AAC, ~160 KB) so the muxer tracks can be
            // added before any sample is written.
            val encodedAudio: List<EncodedFrame>? =
                if (request.audioMode == AudioMode.REPLACE && request.audioUri != null) {
                    transcodeAudio(
                        context = context,
                        audioUri = request.audioUri,
                        mime = MediaFormat.MIMETYPE_AUDIO_AAC,
                        maxDurationUs = durationUs,
                    )
                } else {
                    null
                }

            muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val muxVideoTrack = muxer.addTrack(videoFormat)
            var muxAudioTrack = -1
            if (request.audioMode == AudioMode.ORIGINAL && audioTrack >= 0) {
                muxAudioTrack = muxer.addTrack(extractor.getTrackFormat(audioTrack))
            } else if (encodedAudio != null && encodedAudio.isNotEmpty()) {
                muxAudioTrack = muxer.addTrack(encodedAudio.first().format)
            }
            muxer.start()

            // Video: sample copy, windowed + rebased.
            copyTrackSamples(extractor, videoTrack, muxer, muxVideoTrack, startUs, endUs) { frac ->
                onProgress?.invoke(frac * 0.8f)
            }
            var hasAudio = false
            var note: String? = null
            when {
                request.audioMode == AudioMode.ORIGINAL && audioTrack >= 0 -> {
                    copyTrackSamples(extractor, audioTrack, muxer, muxAudioTrack, startUs, endUs, null)
                    hasAudio = true
                }
                request.audioMode == AudioMode.ORIGINAL -> {
                    note = "no-audio-track"
                }
                encodedAudio != null && encodedAudio.isNotEmpty() -> {
                    writeFrames(muxer, muxAudioTrack, encodedAudio)
                    hasAudio = true
                }
                request.audioMode == AudioMode.REPLACE -> {
                    note = "audio-unreadable"
                }
                else -> {
                    note = "no-audio"
                }
            }
            onProgress?.invoke(1f)
            return Result(outputFile, Format.MP4, durationUs, hasAudio, note)
        } catch (e: ExportException) {
            throw e
        } catch (e: Exception) {
            throw ExportException("Export failed: ${e.message}")
        } finally {
            try { muxer?.stop() } catch (_: Exception) { }
            try { muxer?.release() } catch (_: Exception) { }
            extractor.release()
            try { extractorPfd?.close() } catch (_: Exception) { }
        }
    }

    // ------------------------------------------------------------------
    // Cropped exports (v1.4.0): the video is re-encoded at 512×512
    // through the shared frame pipeline, so trim + crop apply to both
    // export paths. Audio handling mirrors the sample-copy paths.
    // ------------------------------------------------------------------

    @Throws(ExportException::class)
    private fun exportMp4Cropped(
        context: Context,
        request: Request,
        outputFile: File,
        startUs: Long,
        durationUs: Long,
        endUs: Long,
        onProgress: ((Float) -> Unit)?,
    ): Result {
        if (request.audioMode == AudioMode.REPLACE && !hasAacEncoder()) {
            throw ExportException("This device cannot encode AAC audio.")
        }
        val (extractor, extractorPfd) = openExtractor(context, request.videoUri)
            ?: throw ExportException("Could not read the video (unsupported file?).")
        var muxer: MediaMuxer? = null
        try {
            val videoTrack = findTrack(extractor, "video/")
            if (videoTrack < 0) throw ExportException("No video track in this file.")
            val audioTrack = findTrack(extractor, "audio/")

            val encodedAudio: List<EncodedFrame>? =
                if (request.audioMode == AudioMode.REPLACE && request.audioUri != null) {
                    transcodeAudio(
                        context = context,
                        audioUri = request.audioUri,
                        mime = MediaFormat.MIMETYPE_AUDIO_AAC,
                        maxDurationUs = durationUs,
                    )
                } else {
                    null
                }

            val encodedVideo = try {
                StickerExport.encodeCroppedVideo(
                    context = context,
                    videoUri = request.videoUri,
                    startUs = startUs,
                    durationUs = durationUs,
                    crop = request.crop,
                    mime = MediaFormat.MIMETYPE_VIDEO_AVC,
                ) { frac -> onProgress?.invoke(frac * 0.7f) }
            } catch (e: StickerExport.ExportException) {
                throw ExportException(e.message ?: "Video crop failed.")
            }

            muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val muxVideoTrack = muxer.addTrack(encodedVideo.format)
            var muxAudioTrack = -1
            if (request.audioMode == AudioMode.ORIGINAL && audioTrack >= 0) {
                muxAudioTrack = muxer.addTrack(extractor.getTrackFormat(audioTrack))
            } else if (encodedAudio != null && encodedAudio.isNotEmpty()) {
                muxAudioTrack = muxer.addTrack(encodedAudio.first().format)
            }
            muxer.start()

            writeFrames(
                muxer, muxVideoTrack,
                encodedVideo.frames.map {
                    EncodedFrame(it.format, it.ptsUs, it.flags, it.data)
                },
            )
            var hasAudio = false
            var note: String? = null
            when {
                request.audioMode == AudioMode.ORIGINAL && audioTrack >= 0 -> {
                    copyTrackSamples(extractor, audioTrack, muxer, muxAudioTrack, startUs, endUs, null)
                    hasAudio = true
                }
                request.audioMode == AudioMode.ORIGINAL -> note = "no-audio-track"
                encodedAudio != null && encodedAudio.isNotEmpty() -> {
                    writeFrames(muxer, muxAudioTrack, encodedAudio)
                    hasAudio = true
                }
                request.audioMode == AudioMode.REPLACE -> note = "audio-unreadable"
                else -> note = "no-audio"
            }
            onProgress?.invoke(1f)
            return Result(outputFile, Format.MP4, durationUs, hasAudio, note)
        } catch (e: ExportException) {
            throw e
        } catch (e: Exception) {
            throw ExportException("Export failed: ${e.message}")
        } finally {
            try { muxer?.stop() } catch (_: Exception) { }
            try { muxer?.release() } catch (_: Exception) { }
            extractor.release()
            try { extractorPfd?.close() } catch (_: Exception) { }
        }
    }

    @Throws(ExportException::class)
    private fun exportWebmCropped(
        context: Context,
        request: Request,
        outputFile: File,
        startUs: Long,
        durationUs: Long,
        endUs: Long,
        onProgress: ((Float) -> Unit)?,
    ): Result {
        if (!hasVp8Encoder()) {
            throw ExportException("This device has no video encoder for export.")
        }
        val (extractor, extractorPfd) = openExtractor(context, request.videoUri)
            ?: throw ExportException("Could not read the video (unsupported file?).")
        var muxer: MediaMuxer? = null
        try {
            val videoTrack = findTrack(extractor, "video/")
            if (videoTrack < 0) throw ExportException("No video track in this file.")

            val encodedAudio: List<EncodedFrame>? =
                if (request.audioMode == AudioMode.REPLACE && request.audioUri != null) {
                    transcodeAudio(
                        context = context,
                        audioUri = request.audioUri,
                        mime = "audio/opus",
                        maxDurationUs = durationUs,
                    )
                } else {
                    null
                }

            val encodedVideo = try {
                StickerExport.encodeCroppedVideo(
                    context = context,
                    videoUri = request.videoUri,
                    startUs = startUs,
                    durationUs = durationUs,
                    crop = request.crop,
                    mime = "video/x-vnd.on2.vp8",
                    bitRate = 2_000_000,
                ) { frac -> onProgress?.invoke(frac * 0.7f) }
            } catch (e: StickerExport.ExportException) {
                throw ExportException(e.message ?: "Video crop failed.")
            }

            muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM)
            val muxVideoTrack = muxer.addTrack(encodedVideo.format)
            var muxAudioTrack = -1
            if (encodedAudio != null && encodedAudio.isNotEmpty()) {
                muxAudioTrack = muxer.addTrack(encodedAudio.first().format)
            }
            muxer.start()
            writeFrames(
                muxer, muxVideoTrack,
                encodedVideo.frames.map {
                    EncodedFrame(it.format, it.ptsUs, it.flags, it.data)
                },
            )
            var hasAudio = false
            var note: String? = null
            if (encodedAudio != null && encodedAudio.isNotEmpty()) {
                writeFrames(muxer, muxAudioTrack, encodedAudio)
                hasAudio = true
            } else if (request.audioMode == AudioMode.ORIGINAL) {
                note = "webm-original-audio-dropped"
            } else if (request.audioMode == AudioMode.REPLACE) {
                note = "audio-unreadable"
            } else {
                note = "no-audio"
            }
            onProgress?.invoke(1f)
            return Result(outputFile, Format.WEBM, durationUs, hasAudio, note)
        } catch (e: ExportException) {
            throw e
        } catch (e: Exception) {
            throw ExportException("Export failed: ${e.message}")
        } finally {
            try { muxer?.stop() } catch (_: Exception) { }
            try { muxer?.release() } catch (_: Exception) { }
            extractor.release()
            try { extractorPfd?.close() } catch (_: Exception) { }
        }
    }

    // ------------------------------------------------------------------
    // WebM fallback: transcode video to VP8 via Surface, audio to Opus
    // when the source sample rate is one Opus supports.
    // ------------------------------------------------------------------

    @Throws(ExportException::class)
    private fun exportWebm(
        context: Context,
        request: Request,
        outputFile: File,
        startUs: Long,
        durationUs: Long,
        endUs: Long,
        onProgress: ((Float) -> Unit)?,
    ): Result {
        if (!hasVp8Encoder()) {
            throw ExportException("This device has no video encoder for export.")
        }
        val (extractor, extractorPfd) = openExtractor(context, request.videoUri)
            ?: throw ExportException("Could not read the video (unsupported file?).")
        var muxer: MediaMuxer? = null
        var decoder: MediaCodec? = null
        var encoder: MediaCodec? = null
        try {
            val videoTrack = findTrack(extractor, "video/")
            if (videoTrack < 0) throw ExportException("No video track in this file.")
            val videoFormat = extractor.getTrackFormat(videoTrack)
            val srcW = videoFormat.getInteger(MediaFormat.KEY_WIDTH, 512)
            val srcH = videoFormat.getInteger(MediaFormat.KEY_HEIGHT, 512)
            val (outW, outH) = fitWithin512(srcW, srcH)
            val frameRate = videoFormat.getInteger(MediaFormat.KEY_FRAME_RATE, 30).coerceIn(1, 60)

            val encodedAudio: List<EncodedFrame>? =
                if (request.audioMode == AudioMode.REPLACE && request.audioUri != null) {
                    transcodeAudio(
                        context = context,
                        audioUri = request.audioUri,
                        mime = "audio/opus",
                        maxDurationUs = durationUs,
                    )
                } else {
                    null
                }

            val encFormat = MediaFormat.createVideoFormat("video/x-vnd.on2.vp8", outW, outH)
            encFormat.setInteger(MediaFormat.KEY_BIT_RATE, 2_000_000)
            encFormat.setInteger(MediaFormat.KEY_FRAME_RATE, frameRate)
            encFormat.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            encFormat.setInteger(
                MediaFormat.KEY_COLOR_FORMAT,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface,
            )
            encoder = MediaCodec.createEncoderByType("video/x-vnd.on2.vp8")
            val inputSurface: Surface = encoder.createInputSurface()
            encoder.configure(encFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            encoder.start()

            val decMime = videoFormat.getString(MediaFormat.KEY_MIME) ?: "video/avc"
            decoder = MediaCodec.createDecoderByType(decMime)
            decoder.configure(videoFormat, inputSurface, null, 0)
            decoder.start()

            val videoFrames = transcodeVideoSurface(
                extractor = extractor,
                videoTrack = videoTrack,
                decoder = decoder,
                encoder = encoder,
                startUs = startUs,
                endUs = endUs,
            )
            onProgress?.invoke(0.7f)

            muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM)
            if (videoFrames.isEmpty()) {
                throw ExportException("No video frames exported.")
            }
            val muxVideoTrack = muxer.addTrack(videoFrames.first().format)
            var muxAudioTrack = -1
            if (request.audioMode == AudioMode.ORIGINAL) {
                // Original audio cannot be copied into WebM (source codec
                // is usually AAC) — it would need an Opus transcode too;
                // the ORIGINAL track is dropped with an honest note.
            } else if (encodedAudio != null && encodedAudio.isNotEmpty()) {
                muxAudioTrack = muxer.addTrack(encodedAudio.first().format)
            }
            muxer.start()
            writeFrames(muxer, muxVideoTrack, videoFrames)
            var hasAudio = false
            var note: String? = null
            if (encodedAudio != null && encodedAudio.isNotEmpty()) {
                writeFrames(muxer, muxAudioTrack, encodedAudio)
                hasAudio = true
            } else if (request.audioMode == AudioMode.ORIGINAL) {
                note = "webm-original-audio-dropped"
            } else if (request.audioMode == AudioMode.REPLACE) {
                note = "audio-unreadable"
            } else {
                note = "no-audio"
            }
            onProgress?.invoke(1f)
            return Result(outputFile, Format.WEBM, durationUs, hasAudio, note)
        } catch (e: ExportException) {
            throw e
        } catch (e: Exception) {
            throw ExportException("Export failed: ${e.message}")
        } finally {
            try { muxer?.stop() } catch (_: Exception) { }
            try { muxer?.release() } catch (_: Exception) { }
            try { decoder?.stop() } catch (_: Exception) { }
            try { decoder?.release() } catch (_: Exception) { }
            try { encoder?.stop() } catch (_: Exception) { }
            try { encoder?.release() } catch (_: Exception) { }
            extractor.release()
            try { extractorPfd?.close() } catch (_: Exception) { }
        }
    }

    // ------------------------------------------------------------------
    // Shared helpers
    // ------------------------------------------------------------------

    private data class EncodedFrame(
        val format: MediaFormat,
        val ptsUs: Long,
        val flags: Int,
        val data: ByteArray,
    )

    private fun findTrack(extractor: MediaExtractor, prefix: String): Int {
        for (i in 0 until extractor.trackCount) {
            val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: continue
            if (mime.startsWith(prefix)) return i
        }
        return -1
    }

    /** Copies one track's samples in [startUs, endUs), rebasing pts to 0. */
    private fun copyTrackSamples(
        extractor: MediaExtractor,
        trackIndex: Int,
        muxer: MediaMuxer,
        muxTrack: Int,
        startUs: Long,
        endUs: Long,
        onProgress: ((Float) -> Unit)?,
    ) {
        extractor.selectTrack(trackIndex)
        extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        val buffer = ByteBuffer.allocate(1024 * 1024)
        val info = MediaCodec.BufferInfo()
        while (true) {
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) break
            val sampleTime = extractor.sampleTime
            if (sampleTime >= endUs) break
            if (sampleTime >= startUs) {
                info.set(0, size, sampleTime - startUs, extractor.sampleFlags)
                muxer.writeSampleData(muxTrack, buffer, info)
                onProgress?.invoke(
                    ((sampleTime - startUs).toFloat() / (endUs - startUs).toFloat())
                        .coerceIn(0f, 1f),
                )
            }
            if (!extractor.advance()) break
        }
        extractor.unselectTrack(trackIndex)
    }

    private fun writeFrames(muxer: MediaMuxer, muxTrack: Int, frames: List<EncodedFrame>) {
        val info = MediaCodec.BufferInfo()
        for (frame in frames) {
            info.set(0, frame.data.size, frame.ptsUs, frame.flags)
            muxer.writeSampleData(muxTrack, ByteBuffer.wrap(frame.data), info)
        }
    }

    /**
     * Decodes an audio file to PCM and re-encodes it to [mime]
     * ("audio/mp4a-latm" or "audio/opus"), keeping only the first
     * [maxDurationUs]. Returns the encoded frames (with the encoder's
     * output format on the first frame), or null when the audio
     * could not be read. For Opus, only source sample rates Opus
     * supports are accepted (8/12/16/24/48 kHz); anything else
     * returns null so the caller can report it honestly.
     */
    private fun transcodeAudio(
        context: Context,
        audioUri: Uri,
        mime: String,
        maxDurationUs: Long,
    ): List<EncodedFrame>? {
        val (extractor, extractorPfd) = openExtractor(context, audioUri) ?: return null
        var decoder: MediaCodec? = null
        var encoder: MediaCodec? = null
        return try {
            val track = findTrack(extractor, "audio/")
            if (track < 0) return null
            val srcFormat = extractor.getTrackFormat(track)
            val srcMime = srcFormat.getString(MediaFormat.KEY_MIME) ?: return null
            val sampleRate = srcFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE, 44100)
            val channels = srcFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT, 2).coerceIn(1, 2)
            if (mime == "audio/opus" && sampleRate !in setOf(8000, 12000, 16000, 24000, 48000)) {
                return null
            }

            extractor.selectTrack(track)
            decoder = MediaCodec.createDecoderByType(srcMime)
            decoder.configure(srcFormat, null, null, 0)
            decoder.start()

            val encFormat = MediaFormat.createAudioFormat(mime, sampleRate, channels)
            encFormat.setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
            if (mime == MediaFormat.MIMETYPE_AUDIO_AAC) {
                encFormat.setInteger(
                    MediaFormat.KEY_AAC_PROFILE,
                    MediaCodecInfo.CodecProfileLevel.AACObjectLC,
                )
            }
            encoder = MediaCodec.createEncoderByType(mime)
            encoder.configure(encFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            encoder.start()

            val frames = ArrayList<EncodedFrame>()
            var encOutputFormat: MediaFormat? = null
            var decoderEos = false
            var encoderEos = false
            var decoderInputEos = false
            var encoderEosQueued = false
            val decInfo = MediaCodec.BufferInfo()
            val encInfo = MediaCodec.BufferInfo()
            var iterations = 0
            while (!encoderEos) {
                if (++iterations > 1_000_000) return null
                // Feed the decoder.
                if (!decoderInputEos) {
                    val inIndex = decoder.dequeueInputBuffer(TIMEOUT_US)
                    if (inIndex >= 0) {
                        val inBuf = decoder.getInputBuffer(inIndex)!!
                        val size = extractor.readSampleData(inBuf, 0)
                        if (size < 0 || extractor.sampleTime > maxDurationUs) {
                            decoder.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            decoderInputEos = true
                        } else {
                            decoder.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                            extractor.advance()
                        }
                    }
                }
                // Drain the decoder into the encoder.
                val outIndex = decoder.dequeueOutputBuffer(decInfo, TIMEOUT_US)
                if (outIndex >= 0) {
                    val outBuf = decoder.getOutputBuffer(outIndex)
                    if (outBuf != null && decInfo.size > 0) {
                        val encInIndex = encoder.dequeueInputBuffer(TIMEOUT_US)
                        if (encInIndex >= 0) {
                            val encInBuf = encoder.getInputBuffer(encInIndex)!!
                            encInBuf.clear()
                            val chunk = ByteArray(decInfo.size)
                            outBuf.position(decInfo.offset)
                            outBuf.get(chunk)
                            encInBuf.put(chunk)
                            encoder.queueInputBuffer(
                                encInIndex, 0, chunk.size, decInfo.presentationTimeUs, 0,
                            )
                        }
                    }
                    if (decInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                        decoderEos = true
                    }
                    decoder.releaseOutputBuffer(outIndex, false)
                }
                if (decoderEos && !encoderEosQueued) {
                    val encInIndex = encoder.dequeueInputBuffer(TIMEOUT_US)
                    if (encInIndex >= 0) {
                        encoder.queueInputBuffer(
                            encInIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                        )
                        encoderEosQueued = true
                    }
                }
                // Drain the encoder.
                val encOutIndex = encoder.dequeueOutputBuffer(encInfo, TIMEOUT_US)
                if (encOutIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    encOutputFormat = encoder.outputFormat
                } else if (encOutIndex >= 0) {
                    val outBuf = encoder.getOutputBuffer(encOutIndex)
                    if (outBuf != null && encInfo.size > 0 &&
                        (encInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0
                    ) {
                        val chunk = ByteArray(encInfo.size)
                        outBuf.position(encInfo.offset)
                        outBuf.get(chunk)
                        val fmt = encOutputFormat ?: encoder.outputFormat
                        frames.add(EncodedFrame(fmt, encInfo.presentationTimeUs, encInfo.flags, chunk))
                    }
                    if (encInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                        encoderEos = true
                    }
                    encoder.releaseOutputBuffer(encOutIndex, false)
                }
            }
            if (frames.isEmpty()) null else frames
        } catch (_: Exception) {
            null
        } finally {
            try { decoder?.stop() } catch (_: Exception) { }
            try { decoder?.release() } catch (_: Exception) { }
            try { encoder?.stop() } catch (_: Exception) { }
            try { encoder?.release() } catch (_: Exception) { }
            extractor.release()
            try { extractorPfd?.close() } catch (_: Exception) { }
        }
    }

    /**
     * Transcodes the video window [startUs, endUs) to VP8 via the
     * decoder→encoder Surface pipeline. Returns the encoded frames
     * (encoder output format on the first frame).
     */
    private fun transcodeVideoSurface(
        extractor: MediaExtractor,
        videoTrack: Int,
        decoder: MediaCodec,
        encoder: MediaCodec,
        startUs: Long,
        endUs: Long,
    ): List<EncodedFrame> {
        val frames = ArrayList<EncodedFrame>()
        var encOutputFormat: MediaFormat? = null
        extractor.selectTrack(videoTrack)
        extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        var decoderInputEos = false
        var decoderEos = false
        var encoderEos = false
        var endSignalled = false
        val decInfo = MediaCodec.BufferInfo()
        val encInfo = MediaCodec.BufferInfo()
        var iterations = 0
        while (!encoderEos) {
            if (++iterations > 1_000_000) {
                throw ExportException("Video transcode timed out.")
            }
            if (!decoderInputEos) {
                val inIndex = decoder.dequeueInputBuffer(TIMEOUT_US)
                if (inIndex >= 0) {
                    val inBuf = decoder.getInputBuffer(inIndex)!!
                    val size = extractor.readSampleData(inBuf, 0)
                    if (size < 0 || extractor.sampleTime >= endUs) {
                        decoder.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        decoderInputEos = true
                    } else {
                        decoder.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                        extractor.advance()
                    }
                }
            }
            val outIndex = decoder.dequeueOutputBuffer(decInfo, TIMEOUT_US)
            if (outIndex >= 0) {
                val render = decInfo.presentationTimeUs in startUs until endUs
                decoder.releaseOutputBuffer(outIndex, render)
                if (decInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                    decoderEos = true
                }
            }
            if (decoderEos && !endSignalled) {
                // Flush the encoder exactly once, after the decoder ends.
                encoder.signalEndOfInputStream()
                endSignalled = true
            }
            val encOutIndex = encoder.dequeueOutputBuffer(encInfo, TIMEOUT_US)
            if (encOutIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                encOutputFormat = encoder.outputFormat
            } else if (encOutIndex >= 0) {
                val outBuf = encoder.getOutputBuffer(encOutIndex)
                if (outBuf != null && encInfo.size > 0 &&
                    (encInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0
                ) {
                    val chunk = ByteArray(encInfo.size)
                    outBuf.position(encInfo.offset)
                    outBuf.get(chunk)
                    val fmt = encOutputFormat ?: encoder.outputFormat
                    frames.add(
                        EncodedFrame(
                            fmt,
                            (encInfo.presentationTimeUs - startUs).coerceAtLeast(0L),
                            encInfo.flags,
                            chunk,
                        ),
                    )
                }
                if (encInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                    encoderEos = true
                }
                encoder.releaseOutputBuffer(encOutIndex, false)
            }
        }
        extractor.unselectTrack(videoTrack)
        return frames
    }

    /** Scales (w, h) so the long edge is at most 512, keeping aspect. */
    private fun fitWithin512(w: Int, h: Int): Pair<Int, Int> {
        val maxSide = maxOf(w, h)
        if (maxSide <= 512) return w to h
        val scale = 512.0 / maxSide
        val nw = (w * scale).toInt().coerceAtLeast(2) / 2 * 2
        val nh = (h * scale).toInt().coerceAtLeast(2) / 2 * 2
        return nw to nh
    }
}
