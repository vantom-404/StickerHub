package dev.stickerhub.stickers.ui

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.RadioGroup
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import android.widget.VideoView
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import com.google.android.material.card.MaterialCardView
import com.google.android.material.chip.ChipGroup
import dev.stickerhub.stickers.R
import dev.stickerhub.stickers.ui.CropMath.CropAspect
import dev.stickerhub.stickers.ui.CropMath.CropField
import dev.stickerhub.stickers.ui.CropMath.CropRect
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * In-app sound-sticker maker (v1.5.0).
 *
 * Phase 3.4 hardening: the advertised size caps are enforced at
 * pick time (video ≤ 50 MB, audio ≤ 16 MB) with a clear error, and
 * SoundExport's Result.note is surfaced in the export status — a
 * silent export (WebM original-audio dropped, no audio track,
 * unreadable attached audio) must not look like a good one.
 *
 * Flow, mirroring the website's SoundMaker:
 *  1. Pick a video (MP4/WebM/MOV, ideally ≤ 10 s).
 *  2. Trim a clip: start + duration (1–10 s cap).
 *  3. Crop the frame (v1.4.0): the website's v23 crop tool ported to
 *     touch — drag the rect on the video, 8 handles, aspect presets,
 *     numeric inputs, live 512×512 preview. Off by default (full
 *     frame); enabling starts from a centered 80% square. Trim first,
 *     then crop; both apply to BOTH export paths.
 *  4. Audio: keep the video's original sound, attach an audio file,
 *     record your voice, or export without sound.
 *  5. Preview the clip with sound.
 *  6. Export: (a) MP4 (H.264+AAC) — WebM fallback on devices without
 *     an AVC encoder — saved to Downloads, shareable to WhatsApp's
 *     own sticker editor; (b) direct animated sticker (v1.4.0):
 *     animated WebP 512×512, ≤ 500 KB, for WhatsApp packs.
 *
 * Honest limits (same as the site, shown in the UI):
 *  - The app does NOT add sound stickers directly to WhatsApp: the
 *    official pack route cannot carry sound. The exported video is
 *    for WhatsApp's own sticker editor.
 *  - The animated WebP sticker itself carries NO sound — WebP has no
 *    audio track. The sticker export is for the moving sticker; the
 *    sound still goes through the MP4 export + WhatsApp's editor.
 *
 * NOT tested on a real device in this VM (no emulator/device):
 * video/audio picking, recording, preview, crop and both exports
 * must be verified on the user's phone. Nothing here claims an
 * on-device test passed.
 */
class SoundMakerActivity : AppCompatActivity() {

    companion object {
        private const val RC_PICK_VIDEO = 300
        private const val RC_PICK_AUDIO = 301
        private const val RC_RECORD_AUDIO = 302
        private const val RC_MEDIA_PERMISSION = 303
        private const val TENTHS_PER_SECOND = 10
    }

    private enum class AudioChoice { ORIGINAL, ATTACH, RECORD, NONE }

    private lateinit var pickVideoButton: Button
    private lateinit var videoInfoText: TextView
    private lateinit var previewCard: MaterialCardView
    private lateinit var previewVideo: VideoView
    private lateinit var previewButton: Button
    private lateinit var clipCard: MaterialCardView
    private lateinit var clipStartSeek: SeekBar
    private lateinit var clipStartValue: TextView
    private lateinit var clipDurationSeek: SeekBar
    private lateinit var clipDurationValue: TextView
    private lateinit var cropCard: MaterialCardView
    private lateinit var cropOverlay: CropOverlayView
    private lateinit var cropToggleButton: Button
    private lateinit var cropControls: View
    private lateinit var cropAspectGroup: ChipGroup
    private lateinit var cropXInput: EditText
    private lateinit var cropYInput: EditText
    private lateinit var cropWInput: EditText
    private lateinit var cropHInput: EditText
    private lateinit var cropPreview: ImageView
    private lateinit var cropResetButton: Button
    private lateinit var audioCard: MaterialCardView
    private lateinit var audioGroup: RadioGroup
    private lateinit var audioHintText: TextView
    private lateinit var attachAudioButton: Button
    private lateinit var recordButton: Button
    private lateinit var recordStatus: TextView
    private lateinit var audioLabel: TextView
    private lateinit var exportButton: Button
    private lateinit var exportStickerButton: Button
    private lateinit var stickerStatus: TextView
    private lateinit var exportProgress: ProgressBar
    private lateinit var exportStatus: TextView
    private lateinit var shareButton: Button
    private lateinit var backButton: Button

    private var videoUri: Uri? = null
    private var videoDurationUs: Long = 0L
    private var videoHasAudio: Boolean = false
    private var videoW: Int = 0
    private var videoH: Int = 0
    private var startUs: Long = 0L
    private var durationUs: Long = SoundExport.MAX_CLIP_US
    private var audioChoice: AudioChoice = AudioChoice.ORIGINAL
    private var audioUri: Uri? = null
    private var audioName: String? = null

    // Crop state (v1.4.0) — mirrors the website's useCropTool: off by
    // default (full frame); enabling starts from a centered 80% square.
    private var cropEnabled: Boolean = false
    private var cropRect: CropRect = CropMath.FULL_CROP
    private var cropAspect: CropAspect = CropAspect.FREE
    private var previewSourceFrame: Bitmap? = null

    private var audioPlayer: MediaPlayer? = null
    private var recorder: MediaRecorder? = null
    private var recordingFile: File? = null
    private var recordingSeconds: Int = 0
    private var isRecording: Boolean = false
    private var isPreviewing: Boolean = false
    private var exportedFile: File? = null
    private var exportedMime: String = "video/mp4"

    private val handler = Handler(Looper.getMainLooper())
    private val previewStopper = Runnable { stopPreview() }
    private val recordTicker = object : Runnable {
        override fun run() {
            if (!isRecording) return
            recordingSeconds++
            recordStatus.text = getString(R.string.sound_recording, formatSeconds(recordingSeconds))
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // v1.7.0 dark-theme fix: force dark like MainActivity — the
        // DayNight theme used to flip this screen white in light mode.
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES)
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_sound_maker)

        pickVideoButton = findViewById(R.id.pick_video_button)
        videoInfoText = findViewById(R.id.video_info_text)
        previewCard = findViewById(R.id.preview_card)
        previewVideo = findViewById(R.id.preview_video)
        previewButton = findViewById(R.id.preview_button)
        clipCard = findViewById(R.id.clip_card)
        clipStartSeek = findViewById(R.id.clip_start_seek)
        clipStartValue = findViewById(R.id.clip_start_value)
        clipDurationSeek = findViewById(R.id.clip_duration_seek)
        clipDurationValue = findViewById(R.id.clip_duration_value)
        cropCard = findViewById(R.id.crop_card)
        cropOverlay = findViewById(R.id.crop_overlay)
        cropToggleButton = findViewById(R.id.crop_toggle_button)
        cropControls = findViewById(R.id.crop_controls)
        cropAspectGroup = findViewById(R.id.crop_aspect_group)
        cropXInput = findViewById(R.id.crop_x_input)
        cropYInput = findViewById(R.id.crop_y_input)
        cropWInput = findViewById(R.id.crop_w_input)
        cropHInput = findViewById(R.id.crop_h_input)
        cropPreview = findViewById(R.id.crop_preview)
        cropResetButton = findViewById(R.id.crop_reset_button)
        audioCard = findViewById(R.id.audio_card)
        audioGroup = findViewById(R.id.audio_group)
        audioHintText = findViewById(R.id.audio_hint_text)
        attachAudioButton = findViewById(R.id.attach_audio_button)
        recordButton = findViewById(R.id.record_button)
        recordStatus = findViewById(R.id.record_status)
        audioLabel = findViewById(R.id.audio_label)
        exportButton = findViewById(R.id.export_button)
        exportStickerButton = findViewById(R.id.export_sticker_button)
        stickerStatus = findViewById(R.id.sticker_status)
        exportProgress = findViewById(R.id.export_progress)
        exportStatus = findViewById(R.id.export_status)
        shareButton = findViewById(R.id.share_button)
        backButton = findViewById(R.id.back_button)

        pickVideoButton.setOnClickListener { pickVideo() }
        previewButton.setOnClickListener { previewClip() }
        attachAudioButton.setOnClickListener { pickAudio() }
        recordButton.setOnClickListener { toggleRecording() }
        exportButton.setOnClickListener { exportClip() }
        exportStickerButton.setOnClickListener { exportSticker() }
        shareButton.setOnClickListener { shareExported() }
        backButton.setOnClickListener { finish() }
        cropToggleButton.setOnClickListener { toggleCrop() }
        cropResetButton.setOnClickListener { resetCrop() }

        cropOverlay.listener = object : CropOverlayView.Listener {
            override fun onCropChanged(rect: CropRect, fromUser: Boolean) {
                cropRect = rect
                syncCropInputs()
                updateCropPreview()
            }
        }
        cropAspectGroup.setOnCheckedChangeListener { _, checkedId ->
            cropAspect = when (checkedId) {
                R.id.crop_aspect_square -> CropAspect.SQUARE
                R.id.crop_aspect_9_16 -> CropAspect.PORTRAIT_9_16
                R.id.crop_aspect_4_5 -> CropAspect.PORTRAIT_4_5
                else -> CropAspect.FREE
            }
            cropOverlay.aspect = cropAspect
            cropRect = cropOverlay.crop
            syncCropInputs()
            updateCropPreview()
        }
        bindCropInput(cropXInput, CropField.X)
        bindCropInput(cropYInput, CropField.Y)
        bindCropInput(cropWInput, CropField.W)
        bindCropInput(cropHInput, CropField.H)

        audioGroup.setOnCheckedChangeListener { _, checkedId ->
            audioChoice = when (checkedId) {
                R.id.audio_attach_radio -> AudioChoice.ATTACH
                R.id.audio_record_radio -> AudioChoice.RECORD
                R.id.audio_none -> AudioChoice.NONE
                else -> AudioChoice.ORIGINAL
            }
            updateAudioSection()
        }

        clipStartSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                startUs = progress * 100_000L
                clampDurationToVideo()
                updateClipLabels()
            }
            override fun onStartTrackingTouch(seekBar: SeekBar) {}
            override fun onStopTrackingTouch(seekBar: SeekBar) {
                // The crop preview shows the frame at the clip start.
                refreshPreviewSource()
            }
        })
        clipDurationSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                durationUs = (progress + TENTHS_PER_SECOND) * 100_000L
                clampDurationToVideo()
                updateClipLabels()
            }
            override fun onStartTrackingTouch(seekBar: SeekBar) {}
            override fun onStopTrackingTouch(seekBar: SeekBar) {}
        })
    }

    // ------------------------------------------------------------------
    // Picking
    // ------------------------------------------------------------------

    private fun pickVideo() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_VIDEO)
                != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this, arrayOf(Manifest.permission.READ_MEDIA_VIDEO), RC_MEDIA_PERMISSION,
            )
            return
        }
        launchPicker("video/*", RC_PICK_VIDEO)
    }

    private fun pickAudio() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_AUDIO)
                != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this, arrayOf(Manifest.permission.READ_MEDIA_AUDIO), RC_MEDIA_PERMISSION,
            )
            return
        }
        launchPicker("audio/*", RC_PICK_AUDIO)
    }

    private fun launchPicker(mime: String, requestCode: Int) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mime
        }
        startActivityForResult(intent, requestCode)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        when (requestCode) {
            RC_RECORD_AUDIO -> {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    startRecording()
                } else {
                    Toast.makeText(this, R.string.sound_permission_needed, Toast.LENGTH_LONG).show()
                }
            }
            RC_MEDIA_PERMISSION -> {
                // The SAF picker works without the permission on most
                // devices; if it was just granted, retry the pick the
                // user originally asked for.
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    if (videoUri == null) pickVideo() else pickAudio()
                }
            }
        }
    }

    @Deprecated("Consistent with MainActivity's startActivityForResult flow.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != Activity.RESULT_OK) return
        val uri = data?.data ?: return
        when (requestCode) {
            RC_PICK_VIDEO -> {
                try {
                    contentResolver.takePersistableUriPermission(
                        uri, Intent.FLAG_GRANT_READ_URI_PERMISSION,
                    )
                } catch (_: Exception) { }
                onVideoPicked(uri)
            }
            RC_PICK_AUDIO -> {
                try {
                    contentResolver.takePersistableUriPermission(
                        uri, Intent.FLAG_GRANT_READ_URI_PERMISSION,
                    )
                } catch (_: Exception) { }
                // Phase 3.4: enforce the advertised 16 MB cap at pick
                // time — an oversized file is refused with a clear
                // error instead of failing late during export.
                lifecycleScope.launch(Dispatchers.IO) {
                    val sizeBytes = SoundExport.probeFileSize(this@SoundMakerActivity, uri)
                    withContext(Dispatchers.Main) {
                        if (sizeBytes > SoundExport.MAX_AUDIO_BYTES) {
                            val mb = String.format("%.1f", sizeBytes / 1_048_576.0)
                            val msg = getString(R.string.sound_audio_too_big, mb)
                            exportStatus.text = msg
                            Toast.makeText(this@SoundMakerActivity, msg, Toast.LENGTH_LONG).show()
                        } else {
                            audioUri = uri
                            audioName = uri.lastPathSegment ?: "audio"
                            audioChoice = AudioChoice.ATTACH
                            audioGroup.check(R.id.audio_attach_radio)
                            updateAudioSection()
                        }
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Video state
    // ------------------------------------------------------------------

    private fun onVideoPicked(uri: Uri) {
        stopPreview()
        videoUri = uri
        audioUri = null
        audioName = null
        audioChoice = AudioChoice.ORIGINAL
        audioGroup.check(R.id.audio_original)
        exportedFile = null
        shareButton.visibility = View.GONE
        exportStatus.text = ""

        lifecycleScope.launch(Dispatchers.IO) {
            // Phase 3.4: enforce the advertised 50 MB cap at pick
            // time — an oversized video is rejected with a clear
            // error instead of failing late during export.
            val sizeBytes = SoundExport.probeFileSize(this@SoundMakerActivity, uri)
            if (sizeBytes > SoundExport.MAX_VIDEO_BYTES) {
                withContext(Dispatchers.Main) { rejectVideoPick(sizeBytes) }
                return@launch
            }
            val durationUs = SoundExport.probeDurationUs(this@SoundMakerActivity, uri)
            val hasAudio = SoundExport.probeHasAudio(this@SoundMakerActivity, uri)
            val size = StickerExport.probeVideoSize(this@SoundMakerActivity, uri)
            withContext(Dispatchers.Main) {
                if (durationUs <= 0) {
                    exportStatus.text = getString(R.string.sound_export_failed, "")
                    videoInfoText.text = getString(R.string.sound_video_hint)
                    return@withContext
                }
                videoDurationUs = durationUs
                videoHasAudio = hasAudio
                if (size != null) {
                    videoW = size.first
                    videoH = size.second
                    cropOverlay.setVideoAspect(videoW, videoH)
                }
                // Crop starts off (full frame), like the website.
                setCropEnabled(false)
                startUs = 0L
                this@SoundMakerActivity.durationUs =
                    minOf(durationUs, SoundExport.MAX_CLIP_US)
                setupClipSeekBars()
                updateClipLabels()
                val seconds = (durationUs / 1_000_000.0)
                videoInfoText.text = getString(
                    R.string.sound_video_info,
                    String.format("%.1f", seconds),
                    getString(if (hasAudio) R.string.sound_with_audio else R.string.sound_without_audio),
                )
                previewCard.visibility = View.VISIBLE
                previewButton.visibility = View.VISIBLE
                clipCard.visibility = View.VISIBLE
                cropCard.visibility = View.VISIBLE
                audioCard.visibility = View.VISIBLE
                exportButton.visibility = View.VISIBLE
                exportStickerButton.visibility = View.VISIBLE
                stickerStatus.visibility = View.VISIBLE
                stickerStatus.text = getString(R.string.sound_sticker_no_sound)
                updateAudioSection()
                previewVideo.setVideoURI(uri)
                refreshPreviewSource()
                if (!hasAudio) {
                    exportStatus.text = getString(R.string.sound_no_audio_track)
                }
            }
        }
    }

    /**
     * Rejects an oversized video pick (Phase 3.4): clears the pick so
     * no export can run on it, hides the sections that belong to a
     * picked video (they may still show the previous pick's state),
     * and shows the error in the info line, the status line, and a
     * toast — the user must see why nothing happened.
     */
    private fun rejectVideoPick(sizeBytes: Long) {
        videoUri = null
        videoDurationUs = 0L
        previewCard.visibility = View.GONE
        clipCard.visibility = View.GONE
        cropCard.visibility = View.GONE
        audioCard.visibility = View.GONE
        exportButton.visibility = View.GONE
        exportStickerButton.visibility = View.GONE
        stickerStatus.visibility = View.GONE
        shareButton.visibility = View.GONE
        val mb = String.format("%.1f", sizeBytes / 1_048_576.0)
        val msg = getString(R.string.sound_video_too_big, mb)
        videoInfoText.text = msg
        exportStatus.text = msg
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
    }

    private fun setupClipSeekBars() {
        // Start: 0 .. (video seconds - 1), in 0.1 s steps.
        val videoSeconds = (videoDurationUs / 1_000_000.0)
        clipStartSeek.max = ((videoSeconds - 1.0) * TENTHS_PER_SECOND).toInt().coerceAtLeast(0)
        clipStartSeek.progress = 0
        // Duration: 1 s .. min(10 s, video seconds), in 0.1 s steps.
        val maxDurSeconds = minOf(10.0, videoSeconds)
        clipDurationSeek.max = ((maxDurSeconds - 1.0) * TENTHS_PER_SECOND).toInt().coerceAtLeast(0)
        clipDurationSeek.progress = ((durationUs / 100_000L) - TENTHS_PER_SECOND).toInt()
            .coerceIn(0, clipDurationSeek.max)
    }

    private fun clampDurationToVideo() {
        val remainingUs = (videoDurationUs - startUs).coerceAtLeast(0L)
        if (durationUs > remainingUs) {
            durationUs = remainingUs.coerceAtLeast(SoundExport.MIN_CLIP_US)
        }
        if (durationUs > SoundExport.MAX_CLIP_US) durationUs = SoundExport.MAX_CLIP_US
        if (durationUs < SoundExport.MIN_CLIP_US) durationUs = SoundExport.MIN_CLIP_US
        clipDurationSeek.progress = ((durationUs / 100_000L) - TENTHS_PER_SECOND).toInt()
            .coerceIn(0, clipDurationSeek.max)
    }

    private fun updateClipLabels() {
        clipStartValue.text = String.format("%.1f s", startUs / 1_000_000.0)
        clipDurationValue.text = String.format("%.1f s", durationUs / 1_000_000.0)
    }

    // ------------------------------------------------------------------
    // Frame crop (v1.4.0) — mirrors the website's useCropTool.
    // ------------------------------------------------------------------

    private fun setCropEnabled(enabled: Boolean) {
        cropEnabled = enabled
        if (enabled) {
            cropRect = CropMath.DEFAULT_CROP
            cropAspect = CropAspect.FREE
            cropAspectGroup.check(R.id.crop_aspect_free)
            cropOverlay.aspect = CropAspect.FREE
            cropOverlay.crop = cropRect
            cropOverlay.visibility = View.VISIBLE
            cropControls.visibility = View.VISIBLE
            cropToggleButton.text = getString(R.string.crop_disable)
        } else {
            cropRect = CropMath.FULL_CROP
            cropOverlay.crop = cropRect
            cropOverlay.visibility = View.GONE
            cropControls.visibility = View.GONE
            cropToggleButton.text = getString(R.string.crop_enable)
        }
        syncCropInputs()
        updateCropPreview()
    }

    private fun toggleCrop() {
        setCropEnabled(!cropEnabled)
    }

    private fun resetCrop() {
        if (!cropEnabled) return
        cropAspect = CropAspect.FREE
        cropAspectGroup.check(R.id.crop_aspect_free)
        cropRect = CropMath.DEFAULT_CROP
        cropOverlay.crop = cropRect
        syncCropInputs()
        updateCropPreview()
    }

    /** Writes the rect into the numeric inputs — never while typing. */
    private fun syncCropInputs() {
        setInputIfNotFocused(cropXInput, cropRect.x * 100f)
        setInputIfNotFocused(cropYInput, cropRect.y * 100f)
        setInputIfNotFocused(cropWInput, cropRect.w * 100f)
        setInputIfNotFocused(cropHInput, cropRect.h * 100f)
    }

    private fun setInputIfNotFocused(input: EditText, pct: Float) {
        if (input.hasFocus()) return
        val text = String.format("%.1f", pct)
        if (input.text.toString() != text) input.setText(text)
    }

    /** Commits a numeric field on focus loss / IME Done, like the site. */
    private fun bindCropInput(input: EditText, field: CropField) {
        val commit = {
            val pct = input.text.toString().toFloatOrNull()
            if (pct != null) {
                cropRect = CropMath.setCropField(cropRect, field, pct)
                cropOverlay.crop = cropRect
                syncCropInputs()
                updateCropPreview()
            } else {
                syncCropInputs()
            }
        }
        input.setOnFocusChangeListener { _, hasFocus ->
            if (!hasFocus) commit()
        }
        input.setOnEditorActionListener { _, actionId, event ->
            if (actionId == EditorInfo.IME_ACTION_DONE ||
                (event != null && event.keyCode == KeyEvent.KEYCODE_ENTER)
            ) {
                commit()
                input.clearFocus()
                true
            } else {
                false
            }
        }
    }

    /** Renders the live 512×512 preview from the cached source frame. */
    private var previewBitmap: Bitmap? = null

    private fun updateCropPreview() {
        val src = previewSourceFrame ?: return
        val bmp = CropMath.drawCropRegion(src, cropRect)
        val old = previewBitmap
        previewBitmap = bmp
        cropPreview.setImageBitmap(bmp)
        old?.recycle()
    }

    /** (Re)extracts the full frame at the clip start, in the background. */
    private fun refreshPreviewSource() {
        val uri = videoUri ?: return
        val atUs = startUs
        lifecycleScope.launch(Dispatchers.IO) {
            val frame = StickerExport.extractRawFrame(this@SoundMakerActivity, uri, atUs)
            withContext(Dispatchers.Main) {
                if (frame == null) return@withContext
                if (atUs != startUs || videoUri != uri) {
                    frame.recycle()
                    return@withContext
                }
                previewSourceFrame?.recycle()
                previewSourceFrame = frame
                updateCropPreview()
            }
        }
    }

    // ------------------------------------------------------------------
    // Audio section
    // ------------------------------------------------------------------

    private fun updateAudioSection() {
        val showAttach = audioChoice == AudioChoice.ATTACH
        val showRecord = audioChoice == AudioChoice.RECORD
        attachAudioButton.visibility = if (showAttach) View.VISIBLE else View.GONE
        recordButton.visibility = if (showRecord) View.VISIBLE else View.GONE
        audioHintText.visibility = if (showAttach) View.VISIBLE else View.GONE
        if (!showRecord && isRecording) stopRecording()
        if (audioChoice == AudioChoice.ATTACH && audioUri != null) {
            audioLabel.visibility = View.VISIBLE
            audioLabel.text = getString(R.string.sound_audio_attached, audioName ?: "")
        } else if (audioChoice == AudioChoice.RECORD && audioUri != null) {
            audioLabel.visibility = View.VISIBLE
            audioLabel.text = getString(R.string.sound_recorded)
        } else {
            audioLabel.visibility = View.GONE
        }
        if (audioChoice == AudioChoice.ORIGINAL && videoUri != null && !videoHasAudio) {
            exportStatus.text = getString(R.string.sound_no_audio_track)
        }
    }

    // ------------------------------------------------------------------
    // Voice recording
    // ------------------------------------------------------------------

    private fun toggleRecording() {
        if (isRecording) stopRecording() else {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this, arrayOf(Manifest.permission.RECORD_AUDIO), RC_RECORD_AUDIO,
                )
                return
            }
            startRecording()
        }
    }

    private fun startRecording() {
        val file = File(cacheDir, "sound-record-${System.currentTimeMillis()}.m4a")
        val rec = MediaRecorder()
        try {
            rec.setAudioSource(MediaRecorder.AudioSource.MIC)
            rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            rec.setOutputFile(file.absolutePath)
            rec.prepare()
            rec.start()
        } catch (e: Exception) {
            try { rec.release() } catch (_: Exception) { }
            exportStatus.text = getString(R.string.sound_export_failed, e.message ?: "")
            return
        }
        recorder = rec
        recordingFile = file
        recordingSeconds = 0
        isRecording = true
        recordButton.text = getString(R.string.sound_record_stop)
        recordStatus.visibility = View.VISIBLE
        recordStatus.text = getString(R.string.sound_recording, formatSeconds(0))
        handler.postDelayed(recordTicker, 1000)
    }

    private fun stopRecording() {
        if (!isRecording) return
        isRecording = false
        handler.removeCallbacks(recordTicker)
        try { recorder?.stop() } catch (_: Exception) { }
        try { recorder?.release() } catch (_: Exception) { }
        recorder = null
        recordButton.text = getString(R.string.sound_record_start)
        recordStatus.visibility = View.GONE
        val file = recordingFile
        if (file != null && file.exists() && file.length() > 0) {
            audioUri = Uri.fromFile(file)
            audioName = file.name
            updateAudioSection()
        }
    }

    private fun formatSeconds(seconds: Int): String {
        return String.format("%d:%02d", seconds / 60, seconds % 60)
    }

    // ------------------------------------------------------------------
    // Preview
    // ------------------------------------------------------------------

    private fun previewClip() {
        val uri = videoUri ?: run {
            exportStatus.text = getString(R.string.sound_pick_video_first)
            return
        }
        stopPreview()
        isPreviewing = true
        previewVideo.setVideoURI(uri)
        previewVideo.setOnPreparedListener { mp ->
            mp.seekTo((startUs / 1000).toInt())
            if (audioChoice != AudioChoice.ORIGINAL) {
                mp.setVolume(0f, 0f)
            }
            mp.start()
            if (audioChoice == AudioChoice.ATTACH || audioChoice == AudioChoice.RECORD) {
                startReplacementAudio()
            }
            handler.postDelayed(previewStopper, (durationUs / 1000).coerceAtLeast(500L))
        }
        previewVideo.setOnCompletionListener { stopPreview() }
    }

    private fun startReplacementAudio() {
        val uri = audioUri ?: return
        try {
            val player = MediaPlayer()
            player.setDataSource(this, uri)
            player.prepare()
            player.seekTo(0)
            player.start()
            audioPlayer = player
        } catch (_: Exception) {
            // Preview continues muted rather than crashing.
        }
    }

    private fun stopPreview() {
        handler.removeCallbacks(previewStopper)
        if (!isPreviewing && audioPlayer == null) return
        isPreviewing = false
        try { previewVideo.pause() } catch (_: Exception) { }
        try { audioPlayer?.stop() } catch (_: Exception) { }
        try { audioPlayer?.release() } catch (_: Exception) { }
        audioPlayer = null
    }

    // ------------------------------------------------------------------
    // Export
    // ------------------------------------------------------------------

    private fun exportClip() {
        val uri = videoUri ?: run {
            exportStatus.text = getString(R.string.sound_pick_video_first)
            return
        }
        if (videoDurationUs <= 0) return
        val mode = when (audioChoice) {
            AudioChoice.ORIGINAL -> SoundExport.AudioMode.ORIGINAL
            AudioChoice.ATTACH, AudioChoice.RECORD -> SoundExport.AudioMode.REPLACE
            AudioChoice.NONE -> SoundExport.AudioMode.NONE
        }
        val replaceUri = if (mode == SoundExport.AudioMode.REPLACE) audioUri else null
        if (mode == SoundExport.AudioMode.REPLACE && replaceUri == null) {
            exportStatus.text = getString(R.string.sound_pick_audio_first)
            return
        }
        exportButton.isEnabled = false
        exportProgress.visibility = View.VISIBLE
        exportStatus.text = getString(R.string.sound_exporting)
        shareButton.visibility = View.GONE

        val useMp4 = SoundExport.hasAvcEncoder()
        val ext = if (useMp4) "mp4" else "webm"
        val outFile = File(cacheDir, "sound-sticker-${System.currentTimeMillis()}.$ext")

        lifecycleScope.launch(Dispatchers.IO) {
            val request = SoundExport.Request(
                videoUri = uri,
                startUs = startUs,
                durationUs = durationUs,
                audioMode = mode,
                audioUri = replaceUri,
                // Trim + crop apply to BOTH export paths (v1.4.0).
                crop = if (cropEnabled) cropRect else CropMath.FULL_CROP,
            )
            try {
                val result = SoundExport.export(this@SoundMakerActivity, request, outFile) { _ -> }
                val mime = if (useMp4) "video/mp4" else "video/webm"
                val savedToDownloads = saveToDownloads(result.file, mime)
                withContext(Dispatchers.Main) {
                    exportedFile = result.file
                    exportedMime = mime
                    exportProgress.visibility = View.GONE
                    exportButton.isEnabled = true
                    shareButton.visibility = View.VISIBLE
                    shareButton.text = getString(R.string.sound_share)
                    val base = if (result.format == SoundExport.Format.WEBM) {
                        getString(R.string.sound_exported_webm, result.file.name)
                    } else {
                        getString(R.string.sound_exported, result.file.name)
                    }
                    // Phase 3.4: surface Result.note — a silent export
                    // must not look like a good one. "no-audio" (user
                    // chose No sound) needs no warning; the other notes
                    // do. "no-audio-track" reuses the pick-time string.
                    val noteText = when (result.note) {
                        "webm-original-audio-dropped" ->
                            getString(R.string.sound_note_webm_audio_dropped)
                        "no-audio-track" -> getString(R.string.sound_no_audio_track)
                        "audio-unreadable" ->
                            getString(R.string.sound_note_audio_unreadable)
                        else -> ""
                    }
                    var statusText = base
                    if (savedToDownloads) {
                        statusText += " " + getString(R.string.sound_saved_downloads)
                    }
                    if (noteText.isNotEmpty()) statusText += " " + noteText
                    exportStatus.text = statusText
                }
            } catch (e: SoundExport.ExportException) {
                withContext(Dispatchers.Main) {
                    exportProgress.visibility = View.GONE
                    exportButton.isEnabled = true
                    exportStatus.text = getString(R.string.sound_export_failed, e.message ?: "")
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    exportProgress.visibility = View.GONE
                    exportButton.isEnabled = true
                    exportStatus.text = getString(R.string.sound_export_failed, e.message ?: "")
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Direct animated-sticker export (v1.4.0)
    // ------------------------------------------------------------------

    /**
     * Exports the trimmed + cropped clip as an animated WebP sticker
     * (512×512, ≤ 500 KB). The WebP itself carries NO sound — the UI
     * says so plainly (sticker_status), and the sound still goes
     * through the MP4 export + WhatsApp's own editor.
     */
    private fun exportSticker() {
        val uri = videoUri ?: run {
            stickerStatus.text = getString(R.string.sound_pick_video_first)
            return
        }
        if (videoDurationUs <= 0) return
        exportButton.isEnabled = false
        exportStickerButton.isEnabled = false
        exportProgress.visibility = View.VISIBLE
        stickerStatus.text = getString(R.string.sound_exporting_sticker)
        shareButton.visibility = View.GONE
        val outFile = File(cacheDir, "sound-sticker-${System.currentTimeMillis()}.webp")
        val crop = if (cropEnabled) cropRect else CropMath.FULL_CROP

        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val result = StickerExport.exportAnimatedWebp(
                    this@SoundMakerActivity, uri, startUs, durationUs, crop, outFile,
                )
                val saved = saveToDownloads(result.file, "image/webp")
                withContext(Dispatchers.Main) {
                    exportedFile = result.file
                    exportedMime = "image/webp"
                    exportProgress.visibility = View.GONE
                    exportButton.isEnabled = true
                    exportStickerButton.isEnabled = true
                    shareButton.visibility = View.VISIBLE
                    shareButton.text = getString(R.string.sound_share_sticker)
                    val kb = (result.bytes / 1024).toString()
                    val base = getString(R.string.sound_exported_sticker, result.file.name, kb)
                    val suffix = when {
                        result.overLimit -> getString(R.string.sound_sticker_too_big, kb)
                        saved -> getString(R.string.sound_saved_downloads)
                        else -> ""
                    }
                    stickerStatus.text = (base + " " + suffix).trim() + " " +
                        getString(R.string.sound_sticker_no_sound)
                }
            } catch (e: StickerExport.ExportException) {
                withContext(Dispatchers.Main) {
                    exportProgress.visibility = View.GONE
                    exportButton.isEnabled = true
                    exportStickerButton.isEnabled = true
                    stickerStatus.text = getString(R.string.sound_export_failed, e.message ?: "")
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    exportProgress.visibility = View.GONE
                    exportButton.isEnabled = true
                    exportStickerButton.isEnabled = true
                    stickerStatus.text = getString(R.string.sound_export_failed, e.message ?: "")
                }
            }
        }
    }

    /** Copies the exported file into Downloads (API 29+). False on older APIs. */
    private fun saveToDownloads(file: File, mime: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
        return try {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, file.name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            }
            val dest = contentResolver.insert(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI, values,
            ) ?: return false
            contentResolver.openOutputStream(dest)?.use { out ->
                file.inputStream().use { input -> input.copyTo(out) }
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun shareExported() {
        val file = exportedFile ?: return
        val uri = try {
            FileProvider.getUriForFile(
                this, "${packageName}.fileprovider", file,
            )
        } catch (_: Exception) {
            return
        }
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = exportedMime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(intent, shareButton.text))
    }

    override fun onDestroy() {
        stopPreview()
        if (isRecording) stopRecording()
        previewSourceFrame?.recycle()
        previewBitmap?.recycle()
        handler.removeCallbacks(previewStopper)
        handler.removeCallbacks(recordTicker)
        super.onDestroy()
    }
}
