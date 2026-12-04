package dev.stickerhub.stickers.ui

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.card.MaterialCardView
import dev.stickerhub.stickers.BuildConfig
import dev.stickerhub.stickers.R
import dev.stickerhub.stickers.data.LocalPackStore
import dev.stickerhub.stickers.data.PackCache
import dev.stickerhub.stickers.ui.CropMath.CropAspect
import dev.stickerhub.stickers.ui.CropMath.CropRect
import dev.stickerhub.stickers.validation.PackValidator
import dev.stickerhub.stickers.whatsapp.AddToWhatsApp
import dev.stickerhub.stickers.whatsapp.WhitelistCheck
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max

/**
 * Photo to Sticker (v1.7.0).
 *
 * Flow, mirroring the website's Maker in the fewest steps:
 *  1. Pick a photo from the gallery, or take one with the camera.
 *  2. Crop it with the EXISTING crop tool (SoundMaker v1.4.0) —
 *     square only, because stickers are 512×512.
 *  3. Optional background removal (local chroma-key, see
 *     [BackgroundRemoval]) with a keep-original fallback.
 *  4. Save as a static WebP (512×512, ≤ 100 KB) into the local
 *     "My Photo Stickers" pack ([LocalPackStore]).
 *  5. Add the pack to WhatsApp with one tap — through the SAME
 *     native flow as downloaded packs ([AddToWhatsApp]).
 *
 * Honest WhatsApp rule, shown in the UI, never hidden: WhatsApp
 * needs at least 3 stickers per pack, so the Add button stays
 * disabled with a counter ("1 / 3") until the third sticker is
 * saved. A lone photo can never be added on its own.
 *
 * No store, no gallery browser, no redesign — one creation flow on
 * the existing screens, same as SoundMaker was.
 */
class PhotoMakerActivity : AppCompatActivity() {

    private lateinit var photoCard: MaterialCardView
    private lateinit var packCard: MaterialCardView
    private lateinit var photoImage: ImageView
    private lateinit var cropOverlay: CropOverlayView
    private lateinit var previewImage: ImageView
    private lateinit var bgSwitch: Switch
    private lateinit var bgNote: TextView
    private lateinit var saveButton: Button
    private lateinit var statusText: TextView
    private lateinit var countText: TextView
    private lateinit var needMoreText: TextView
    private lateinit var addButton: Button
    private lateinit var strip: RecyclerView
    private lateinit var adapter: StickerAdapter

    private var photoUri: Uri? = null
    private var cameraUri: Uri? = null
    private var sourceBitmap: Bitmap? = null
    private var cropRect: CropRect = CropMath.DEFAULT_CROP
    private var bgRemoveOn: Boolean = false
    private var currentPreview: Bitmap? = null
    private var previewSeq: Int = 0
    private var localPack: LocalPackStore.LocalPack? = null

    private val pickPhoto = registerForActivityResult(
        ActivityResultContracts.GetContent(),
    ) { uri -> uri?.let { onPhotoPicked(it) } }

    private val takePhoto = registerForActivityResult(
        ActivityResultContracts.TakePicture(),
    ) { ok -> if (ok) cameraUri?.let { onPhotoPicked(it) } }

    override fun onCreate(savedInstanceState: Bundle?) {
        // v1.7.0 dark-theme fix: force dark like MainActivity.
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES)
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_photo_maker)

        photoCard = findViewById(R.id.photo_card)
        packCard = findViewById(R.id.pack_card)
        photoImage = findViewById(R.id.photo_image)
        cropOverlay = findViewById(R.id.photo_crop_overlay)
        previewImage = findViewById(R.id.photo_preview)
        bgSwitch = findViewById(R.id.photo_bg_switch)
        bgNote = findViewById(R.id.photo_bg_note)
        saveButton = findViewById(R.id.save_sticker_button)
        statusText = findViewById(R.id.photo_status)
        countText = findViewById(R.id.photo_count)
        needMoreText = findViewById(R.id.photo_need_more)
        addButton = findViewById(R.id.add_to_whatsapp_button)
        strip = findViewById(R.id.pack_strip)

        adapter = StickerAdapter(emptyList())
        strip.layoutManager =
            LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false)
        strip.adapter = adapter

        // Stickers are square — the crop tool is locked to 1:1 here
        // (SoundMaker keeps the free/9:16/4:5 aspects; photos do not
        // need them, and a square crop keeps background removal exact).
        cropOverlay.aspect = CropAspect.SQUARE
        cropOverlay.crop = CropMath.DEFAULT_CROP
        cropOverlay.listener = object : CropOverlayView.Listener {
            override fun onCropChanged(rect: CropRect, fromUser: Boolean) {
                cropRect = rect
                updatePreview()
            }
        }

        findViewById<Button>(R.id.pick_gallery_button).setOnClickListener {
            pickPhoto.launch("image/*")
        }
        findViewById<Button>(R.id.take_photo_button).setOnClickListener {
            onTakePhotoClicked()
        }
        bgSwitch.setOnCheckedChangeListener { _, checked ->
            bgRemoveOn = checked
            updatePreview()
        }
        saveButton.setOnClickListener { saveSticker() }
        addButton.setOnClickListener { onAddToWhatsAppClicked() }
        findViewById<Button>(R.id.photo_back_button).setOnClickListener { finish() }

        // Restore a picked photo across rotation.
        savedInstanceState?.getString(KEY_PHOTO_URI)?.let { uriString ->
            photoUri = Uri.parse(uriString)
            cropRect = CropRect(
                savedInstanceState.getFloat(KEY_CROP_X, 0.1f),
                savedInstanceState.getFloat(KEY_CROP_Y, 0.1f),
                savedInstanceState.getFloat(KEY_CROP_W, 0.8f),
                savedInstanceState.getFloat(KEY_CROP_H, 0.8f),
            )
            bgRemoveOn = savedInstanceState.getBoolean(KEY_BG_REMOVE, false)
            bgSwitch.isChecked = bgRemoveOn
            photoUri?.let { loadPhoto(it) }
        }

        refreshPackState()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        photoUri?.let { outState.putString(KEY_PHOTO_URI, it.toString()) }
        outState.putFloat(KEY_CROP_X, cropRect.x)
        outState.putFloat(KEY_CROP_Y, cropRect.y)
        outState.putFloat(KEY_CROP_W, cropRect.w)
        outState.putFloat(KEY_CROP_H, cropRect.h)
        outState.putBoolean(KEY_BG_REMOVE, bgRemoveOn)
    }

    // ------------------------------------------------------------------
    // Picking
    // ------------------------------------------------------------------

    private fun onTakePhotoClicked() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.CAMERA),
                REQ_CAMERA,
            )
            return
        }
        launchCamera()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_CAMERA) {
            if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                launchCamera()
            } else {
                statusText.text = getString(R.string.photo_camera_permission)
            }
        }
    }

    private fun launchCamera() {
        val file = File(cacheDir, "photo_maker_capture.jpg").apply {
            parentFile?.mkdirs()
        }
        val uri = FileProvider.getUriForFile(
            this,
            "${BuildConfig.APPLICATION_ID}.fileprovider",
            file,
        )
        cameraUri = uri
        takePhoto.launch(uri)
    }

    private fun onPhotoPicked(uri: Uri) {
        photoUri = uri
        cropRect = CropMath.DEFAULT_CROP
        cropOverlay.aspect = CropAspect.SQUARE
        cropOverlay.crop = cropRect
        loadPhoto(uri)
    }

    private fun loadPhoto(uri: Uri) {
        statusText.text = ""
        lifecycleScope.launch(Dispatchers.Default) {
            val bitmap = decodePhoto(uri)
            withContext(Dispatchers.Main) {
                if (bitmap == null) {
                    statusText.text = getString(R.string.photo_decode_failed)
                    return@withContext
                }
                sourceBitmap?.recycle()
                sourceBitmap = bitmap
                photoImage.setImageBitmap(bitmap)
                cropOverlay.setVideoAspect(bitmap.width, bitmap.height)
                photoCard.visibility = View.VISIBLE
                updatePreview()
            }
        }
    }

    /** Decodes a photo, downsampled so the longest side is ≤ 2048 px.
     *  On API 28+ ImageDecoder applies the EXIF rotation; below 28 the
     *  rotation is not applied (documented limitation). */
    private fun decodePhoto(uri: Uri): Bitmap? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val source = ImageDecoder.createSource(contentResolver, uri)
                ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                    val maxDim = max(info.size.width, info.size.height)
                    var sample = 1
                    while (maxDim / sample > MAX_PHOTO_DIM) sample *= 2
                    decoder.setTargetSampleSize(sample)
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                }
            } else {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                contentResolver.openInputStream(uri)?.use {
                    BitmapFactory.decodeStream(it, null, bounds)
                }
                var sample = 1
                val maxDim = max(bounds.outWidth, bounds.outHeight)
                while (maxDim / sample > MAX_PHOTO_DIM) sample *= 2
                val opts = BitmapFactory.Options().apply {
                    inSampleSize = sample
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                contentResolver.openInputStream(uri)?.use {
                    BitmapFactory.decodeStream(it, null, opts)
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    // ------------------------------------------------------------------
    // Crop + background removal + preview
    // ------------------------------------------------------------------

    private fun updatePreview() {
        val source = sourceBitmap ?: return
        val rect = cropRect
        val removeBg = bgRemoveOn
        val seq = ++previewSeq
        lifecycleScope.launch(Dispatchers.Default) {
            val cropped = CropMath.drawCropRegion(source, rect, CropMath.CROP_OUTPUT)
            val result = if (removeBg) {
                BackgroundRemoval.removeBackground(cropped).also {
                    if (!it.keptOriginal) cropped.recycle()
                }
            } else {
                BackgroundRemoval.Result(cropped, 0f, true, null)
            }
            withContext(Dispatchers.Main) {
                if (seq != previewSeq) {
                    // A newer preview is already queued — this fresh
                    // bitmap is shown nowhere, so recycle it.
                    result.bitmap.recycle()
                    return@withContext
                }
                currentPreview?.recycle()
                currentPreview = result.bitmap
                previewImage.setImageBitmap(result.bitmap)
                if (removeBg) {
                    bgNote.visibility = View.VISIBLE
                    bgNote.text = when {
                        !result.keptOriginal -> getString(R.string.photo_bg_removed)
                        result.reason == "would_erase_subject" ->
                            getString(R.string.photo_bg_would_erase)
                        else -> getString(R.string.photo_bg_kept)
                    }
                } else {
                    bgNote.visibility = View.GONE
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Save into the local pack
    // ------------------------------------------------------------------

    private fun saveSticker() {
        val preview = currentPreview ?: run {
            statusText.text = getString(R.string.photo_pick_first)
            return
        }
        saveButton.isEnabled = false
        statusText.text = getString(R.string.photo_saving)
        lifecycleScope.launch(Dispatchers.Default) {
            val bytes = encodeStaticWebp(preview)
            if (bytes == null) {
                withContext(Dispatchers.Main) {
                    saveButton.isEnabled = true
                    statusText.text = getString(
                        R.string.photo_too_big,
                        (preview.byteCount / 1024).toString(),
                    )
                }
                return@launch
            }
            try {
                val packName = getString(R.string.photo_pack_name)
                val publisher = getString(R.string.app_name)
                val stickerName = getString(
                    R.string.photo_sticker_name,
                    (localPack?.pack?.stickers?.size ?: 0) + 1,
                )
                val updated = LocalPackStore.addSticker(
                    this@PhotoMakerActivity, bytes, stickerName, packName, publisher,
                )
                withContext(Dispatchers.Main) {
                    localPack = updated
                    saveButton.isEnabled = true
                    val kb = bytes.size / 1024
                    val count = updated.pack.stickers.size
                    statusText.text = if (count < PackValidator.STICKERS_MIN) {
                        getString(R.string.photo_saved, count, kb.toString(), count)
                    } else {
                        getString(R.string.photo_saved_full, count, kb.toString())
                    }
                    refreshPackState()
                }
            } catch (e: IllegalStateException) {
                withContext(Dispatchers.Main) {
                    saveButton.isEnabled = true
                    statusText.text = getString(R.string.photo_pack_full)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    saveButton.isEnabled = true
                    statusText.text = getString(
                        R.string.photo_save_failed,
                        e.message ?: "",
                    )
                }
            }
        }
    }

    /** Lossy WebP with a quality ladder; null when the smallest file
     *  still exceeds WhatsApp's 100 KB static-sticker limit. */
    private fun encodeStaticWebp(bitmap: Bitmap): ByteArray? {
        var smallest: ByteArray? = null
        for (quality in intArrayOf(90, 75, 60, 45)) {
            val out = ByteArrayOutputStream()
            val format = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP
            }
            val ok = try {
                bitmap.compress(format, quality, out)
            } catch (_: Exception) {
                false
            }
            if (!ok) return null
            val bytes = out.toByteArray()
            if (smallest == null || bytes.size < smallest.size) smallest = bytes
            if (bytes.size <= PackValidator.STATIC_MAX_BYTES) return bytes
        }
        return smallest?.takeIf { it.size <= PackValidator.STATIC_MAX_BYTES }
    }

    // ------------------------------------------------------------------
    // Pack strip + add to WhatsApp
    // ------------------------------------------------------------------

    private fun refreshPackState() {
        val packName = getString(R.string.photo_pack_name)
        val publisher = getString(R.string.app_name)
        val loaded = localPack
            ?: LocalPackStore.load(this, packName, publisher).also { localPack = it }
        val count = loaded?.pack?.stickers?.size ?: 0
        if (loaded == null) {
            packCard.visibility = View.GONE
            addButton.isEnabled = false
            return
        }
        packCard.visibility = View.VISIBLE
        countText.text = getString(R.string.photo_count, count)
        adapter.update(loaded.cached.stickers)
        lifecycleScope.launch(Dispatchers.Default) {
            loaded.cached.stickers.forEachIndexed { index, entry ->
                val drawable = StickerAdapter.decodeForPreview(entry)
                withContext(Dispatchers.Main) { adapter.setPreview(index, drawable) }
            }
        }
        lifecycleScope.launch(Dispatchers.Default) {
            val validation = PackValidator.validate(
                loaded.pack, loaded.cached.stickers, loaded.cached.trayFile,
            )
            withContext(Dispatchers.Main) {
                if (validation.isValid) {
                    addButton.isEnabled = true
                    needMoreText.text = ""
                } else {
                    addButton.isEnabled = false
                    val remaining = PackValidator.STICKERS_MIN - count
                    needMoreText.text = if (remaining > 0) {
                        getString(R.string.photo_need_more, remaining)
                    } else {
                        validation.errors.firstOrNull() ?: ""
                    }
                }
            }
        }
    }

    private fun onAddToWhatsAppClicked() {
        val pack = localPack?.pack ?: return
        val state = WhitelistCheck.check(this, LocalPackStore.LOCAL_IDENTIFIER)
        when (val result = AddToWhatsApp.launch(
            activity = this,
            packIdentifier = LocalPackStore.LOCAL_IDENTIFIER,
            packAuthority = BuildConfig.CONTENT_PROVIDER_AUTHORITY,
            packName = pack.name,
            state = state,
        )) {
            is AddToWhatsApp.LaunchResult.Launched -> {
                statusText.text = getString(R.string.status_waiting_whatsapp)
            }
            is AddToWhatsApp.LaunchResult.AlreadyAdded -> {
                addButton.isEnabled = false
                addButton.text = getString(R.string.already_added)
                Toast.makeText(this, R.string.already_added, Toast.LENGTH_SHORT).show()
            }
            is AddToWhatsApp.LaunchResult.NoWhatsAppInstalled -> {
                statusText.text = getString(R.string.error_whatsapp_not_installed)
            }
            is AddToWhatsApp.LaunchResult.WhatsAppTooOld -> {
                statusText.text = getString(R.string.error_whatsapp_too_old)
            }
        }
    }

    @Deprecated("Required by the official contract: startActivityForResult(requestCode 200).")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != AddToWhatsApp.ADD_PACK_REQUEST_CODE) return
        if (localPack?.pack == null) return
        if (resultCode == Activity.RESULT_CANCELED) {
            val validationError = data?.getStringExtra(AddToWhatsApp.EXTRA_VALIDATION_ERROR)
            statusText.text = if (validationError != null) {
                if (BuildConfig.DEBUG) {
                    getString(R.string.error_validation_rejected_debug, validationError)
                } else {
                    getString(R.string.error_validation_rejected)
                }
            } else {
                getString(R.string.status_not_added)
            }
            return
        }
        // RESULT_OK is NOT proof — re-query the whitelist.
        lifecycleScope.launch(Dispatchers.IO) {
            val verified = WhitelistCheck.check(
                this@PhotoMakerActivity, LocalPackStore.LOCAL_IDENTIFIER,
            )
            withContext(Dispatchers.Main) {
                if (verified.addedEverywhere) {
                    statusText.text = getString(R.string.status_added_verified)
                    addButton.isEnabled = false
                    addButton.text = getString(R.string.already_added)
                } else {
                    statusText.text = getString(R.string.status_not_added_verified)
                }
            }
        }
    }

    companion object {
        private const val MAX_PHOTO_DIM = 2048
        private const val REQ_CAMERA = 300
        private const val KEY_PHOTO_URI = "photo_uri"
        private const val KEY_CROP_X = "crop_x"
        private const val KEY_CROP_Y = "crop_y"
        private const val KEY_CROP_W = "crop_w"
        private const val KEY_CROP_H = "crop_h"
        private const val KEY_BG_REMOVE = "bg_remove"
    }
}
