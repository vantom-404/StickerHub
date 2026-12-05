package dev.stickerhub.stickers

import android.app.Activity
import android.content.Intent
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.chip.Chip
import com.google.android.material.chip.ChipGroup
import dev.stickerhub.stickers.api.Pack
import dev.stickerhub.stickers.api.StickerHubApi
import dev.stickerhub.stickers.data.PackCache
import dev.stickerhub.stickers.data.RecentPacks
import dev.stickerhub.stickers.ui.PhotoMakerActivity
import dev.stickerhub.stickers.ui.PullToRefreshScrollView
import dev.stickerhub.stickers.ui.SoundMakerActivity
import dev.stickerhub.stickers.ui.StickerAdapter
import dev.stickerhub.stickers.validation.PackValidator
import dev.stickerhub.stickers.whatsapp.AddToWhatsApp
import dev.stickerhub.stickers.whatsapp.WhitelistCheck
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Single-activity UI (Views + RecyclerView — see README.md "UI choice"
 * for why Views were picked over Compose).
 *
 * Screens in one activity:
 *  1. Pack entry — a pack-id field (deep links fill it automatically)
 *     + Load button.
 *  2. Pack preview — cover-derived tray, name, publisher, sticker
 *     count, sticker grid with emoji, validation state.
 *  3. Add to WhatsApp — one explicit tap per pack (checklist item 12),
 *     with honest loading / error / success states.
 *
 * Deep links handled (see manifest):
 *   https://hub.stikora.workers.dev/pack/<id>   (App Link)
 *   stickerhub://pack/<id>                      (fallback scheme)
 *
 * Honesty rules implemented here (contract doc §1/§4):
 * - No WhatsApp installed → "WhatsApp not installed" state + Play
 *   Store link; the add intent is never fired.
 * - RESULT_CANCELED + validation_error → the pack was REJECTED; the
 *   error is shown (full text in debug builds only, per the official
 *   README — validation errors are for developers, not users).
 * - RESULT_CANCELED + no data → user declined / not added. Say so.
 * - RESULT_OK (or anything else) → NOT proof of success. The whitelist
 *   is re-queried and only the verified state is reported.
 * - Duplicate adds are prevented by checking the whitelist BEFORE
 *   launching; if already added everywhere, the button becomes
 *   "Already added" and no intent is fired.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var packIdInput: EditText
    private lateinit var loadButton: Button
    private lateinit var progressBar: ProgressBar
    private lateinit var statusText: TextView
    private lateinit var packTitle: TextView
    private lateinit var packMeta: TextView
    private lateinit var validationText: TextView
    private lateinit var addButton: Button
    private lateinit var installWhatsAppButton: Button
    private lateinit var backButton: Button
    private lateinit var stickerGrid: RecyclerView
    private lateinit var adapter: StickerAdapter
    // Phase 4.2: recent chips, retry, share, cover, pull-to-refresh.
    private lateinit var scrollView: PullToRefreshScrollView
    private lateinit var recentLabel: TextView
    private lateinit var recentChips: ChipGroup
    private lateinit var retryButton: Button
    private lateinit var shareButton: Button
    private lateinit var packCoverCard: View
    private lateinit var packCover: ImageView
    private var coverDrawable: Drawable? = null
    /** Last pack ID a load was attempted for — the retry button and
     *  pull-to-refresh both re-run this ID (not the stale current pack). */
    private var lastAttemptedPackId: Long? = null

    private var currentPack: Pack? = null
    private var currentCached: PackCache.CachedPack? = null
    private var currentValidation: PackValidator.Result? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        // v1.7.0 dark-theme fix: the app is dark on every phone,
        // whatever the system mode (the DayNight theme used to flip
        // the whole app white in light mode). Must run before super.
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES)
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        packIdInput = findViewById(R.id.pack_id_input)
        loadButton = findViewById(R.id.load_button)
        progressBar = findViewById(R.id.progress)
        statusText = findViewById(R.id.status_text)
        packTitle = findViewById(R.id.pack_title)
        packMeta = findViewById(R.id.pack_meta)
        validationText = findViewById(R.id.validation_text)
        addButton = findViewById(R.id.add_button)
        installWhatsAppButton = findViewById(R.id.install_whatsapp_button)
        backButton = findViewById(R.id.back_button)
        stickerGrid = findViewById(R.id.sticker_grid)
        scrollView = findViewById(R.id.scroll_view)
        recentLabel = findViewById(R.id.recent_label)
        recentChips = findViewById(R.id.recent_chips)
        retryButton = findViewById(R.id.retry_button)
        shareButton = findViewById(R.id.share_button)
        packCoverCard = findViewById(R.id.pack_cover_card)
        packCover = findViewById(R.id.pack_cover)

        // Phase 4.2, item 3: pull-to-refresh on the pack view. The
        // gesture re-runs the last attempted pack ID (a reload after a
        // success, a retry after a failure). Enabled only when there is
        // something to reload — see showPack / showError / showEntryState.
        scrollView.onRefresh = { lastAttemptedPackId?.let { loadPack(it) } }

        // Phase 4.2, item 5: retry button re-runs the last attempted load.
        retryButton.setOnClickListener { lastAttemptedPackId?.let { loadPack(it) } }

        // Phase 4.2, item 2: share the pack's website link via the
        // system share sheet (the link deep-links back into this app).
        shareButton.setOnClickListener {
            val pack = currentPack ?: return@setOnClickListener
            val text = getString(R.string.share_pack_text, pack.name, pack.id)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
            }
            startActivity(Intent.createChooser(intent, getString(R.string.share_pack_link)))
        }

        refreshRecentChips()

        adapter = StickerAdapter(emptyList())
        stickerGrid.layoutManager = GridLayoutManager(this, 4)
        stickerGrid.adapter = adapter

        loadButton.setOnClickListener {
            val id = packIdInput.text.toString().trim().toLongOrNull()
            if (id == null || id <= 0) {
                statusText.text = getString(R.string.error_invalid_pack_id)
                retryButton.visibility = View.GONE
                return@setOnClickListener
            }
            loadPack(id)
        }
        addButton.setOnClickListener { onAddToWhatsAppClicked() }
        installWhatsAppButton.setOnClickListener {
            val uri = Uri.parse(WhitelistCheck.WHATSAPP_PLAY_STORE_URL)
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        }
        backButton.setOnClickListener { showEntryState() }
        findViewById<com.google.android.material.card.MaterialCardView>(R.id.sound_maker_button).setOnClickListener {
            startActivity(Intent(this, SoundMakerActivity::class.java))
        }
        findViewById<com.google.android.material.card.MaterialCardView>(R.id.photo_maker_card)
            .setOnClickListener {
                startActivity(Intent(this, PhotoMakerActivity::class.java))
            }

        // Deep link from the website (or a re-delivered intent).
        parsePackId(intent)?.let { id ->
            packIdInput.setText(id.toString())
            loadPack(id)
        } ?: showEntryState()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        parsePackId(intent)?.let { id ->
            packIdInput.setText(id.toString())
            loadPack(id)
        }
    }

    /** Extracts a numeric pack id from an App Link or the custom scheme. */
    private fun parsePackId(intent: Intent?): Long? {
        val uri: Uri = intent?.data ?: return null
        return when {
            uri.scheme == "https" && uri.host == "hub.stikora.workers.dev" -> {
                // /pack/<id>
                uri.pathSegments.getOrNull(1)?.toLongOrNull()
                    .takeIf { uri.pathSegments.getOrNull(0) == "pack" }
            }
            uri.scheme == "stickerhub" && uri.host == "pack" -> {
                // stickerhub://pack/<id>
                uri.pathSegments.getOrNull(0)?.toLongOrNull()
            }
            else -> null
        }
    }

    private fun showEntryState() {
        currentPack = null
        currentCached = null
        currentValidation = null
        adapter.update(emptyList())
        clearCover()
        packCoverCard.visibility = View.GONE
        packTitle.visibility = View.GONE
        packMeta.visibility = View.GONE
        validationText.visibility = View.GONE
        addButton.visibility = View.GONE
        shareButton.visibility = View.GONE
        retryButton.visibility = View.GONE
        installWhatsAppButton.visibility = View.GONE
        backButton.visibility = View.GONE
        stickerGrid.visibility = View.GONE
        progressBar.visibility = View.GONE
        statusText.visibility = View.VISIBLE
        statusText.text = getString(R.string.hint_enter_pack_id)
        scrollView.refreshEnabled = false
        refreshRecentChips()
        updateWhatsAppState()
    }

    private fun updateWhatsAppState() {
        // Show the install prompt whenever neither WhatsApp is installed,
        // regardless of whether a pack is loaded.
        val consumer = WhitelistCheck.isPackageInstalled(this, WhitelistCheck.WHATSAPP_PACKAGE)
        val business = WhitelistCheck.isPackageInstalled(this, WhitelistCheck.WHATSAPP_BUSINESS_PACKAGE)
        installWhatsAppButton.visibility =
            if (!consumer && !business) View.VISIBLE else View.GONE
        if (!consumer && !business) {
            statusText.text = getString(R.string.error_whatsapp_not_installed)
        }
    }

    private fun loadPack(packId: Long) {
        lastAttemptedPackId = packId
        progressBar.visibility = View.VISIBLE
        statusText.visibility = View.VISIBLE
        statusText.text = getString(R.string.status_loading)
        clearCover()
        packCoverCard.visibility = View.GONE
        packTitle.visibility = View.GONE
        packMeta.visibility = View.GONE
        validationText.visibility = View.GONE
        addButton.visibility = View.GONE
        shareButton.visibility = View.GONE
        retryButton.visibility = View.GONE
        stickerGrid.visibility = View.GONE
        loadButton.isEnabled = false
        // No refresh while a load is already running.
        scrollView.refreshEnabled = false

        lifecycleScope.launch {
            try {
                val pack = withContext(Dispatchers.IO) { StickerHubApi.getPack(packId) }
                val cached = withContext(Dispatchers.IO) {
                    // Reuse the disk cache when the pack content is
                    // unchanged; otherwise download + generate the tray.
                    PackCache.loadCached(this@MainActivity, pack)
                        ?: PackCache.downloadPack(this@MainActivity, pack)
                }
                val validation = withContext(Dispatchers.Default) {
                    PackValidator.validate(pack, cached.stickers, cached.trayFile)
                }
                currentPack = pack
                currentCached = cached
                currentValidation = validation
                showPack(pack, cached, validation)
                loadThumbnails(cached)
            } catch (e: StickerHubApi.ApiException.PackNotVisible) {
                showError(getString(R.string.error_pack_not_found))
            } catch (e: StickerHubApi.ApiException.RateLimited) {
                showError(getString(R.string.error_rate_limited, e.retryAfterSec))
            } catch (e: StickerHubApi.ApiException) {
                showError(e.message ?: getString(R.string.error_network))
            } catch (e: Exception) {
                showError(getString(R.string.error_network) + ": ${e.message}")
            } finally {
                progressBar.visibility = View.GONE
                loadButton.isEnabled = true
            }
        }
    }

    private fun showError(message: String) {
        statusText.visibility = View.VISIBLE
        statusText.text = message
        // Phase 4.2, item 5: offer a retry for the failed load — and
        // keep pull-to-refresh armed so the same retry works by gesture.
        retryButton.visibility =
            if (lastAttemptedPackId != null) View.VISIBLE else View.GONE
        scrollView.refreshEnabled = lastAttemptedPackId != null
        updateWhatsAppState()
    }

    /** Phase 4.2, item 1: rebuild the recent-pack chips from local
     *  storage. The row (label + chips) is hidden when empty. */
    private fun refreshRecentChips() {
        val recent = RecentPacks.get(this)
        recentLabel.visibility = if (recent.isEmpty()) View.GONE else View.VISIBLE
        recentChips.visibility = if (recent.isEmpty()) View.GONE else View.VISIBLE
        recentChips.removeAllViews()
        for (id in recent) {
            val chip = Chip(
                this, null,
                com.google.android.material.R.attr.chipStyle,
            ).apply {
                text = id.toString()
                isClickable = true
                setOnClickListener {
                    packIdInput.setText(id.toString())
                    loadPack(id)
                }
            }
            recentChips.addView(chip)
        }
    }

    /** Stops any animated cover and clears the ImageView. */
    private fun clearCover() {
        (coverDrawable as? AnimatedImageDrawable)?.stop()
        coverDrawable = null
        packCover.setImageDrawable(null)
    }

    /** Phase 4.2, item 4: the first sticker as the pack cover, at the
     *  top of the pack card. Decoded off the UI thread like the grid
     *  thumbnails; the card stays hidden when the file cannot be
     *  decoded (a missing cover must never break the pack view). */
    private fun loadCover(cached: PackCache.CachedPack) {
        val first = cached.stickers.firstOrNull() ?: return
        lifecycleScope.launch(Dispatchers.Default) {
            val drawable = StickerAdapter.decodeForPreview(first)
            withContext(Dispatchers.Main) {
                if (drawable == null) {
                    packCoverCard.visibility = View.GONE
                    return@withContext
                }
                clearCover()
                coverDrawable = drawable
                packCover.setImageDrawable(drawable)
                if (drawable is AnimatedImageDrawable) drawable.start()
                packCoverCard.visibility = View.VISIBLE
            }
        }
    }

    private fun showPack(pack: Pack, cached: PackCache.CachedPack, validation: PackValidator.Result) {
        statusText.visibility = View.GONE
        retryButton.visibility = View.GONE
        packTitle.visibility = View.VISIBLE
        packMeta.visibility = View.VISIBLE
        validationText.visibility = View.VISIBLE
        stickerGrid.visibility = View.VISIBLE
        backButton.visibility = View.VISIBLE
        shareButton.visibility = View.VISIBLE
        // Phase 4.2, item 3: pull-to-refresh is armed on the pack view.
        scrollView.refreshEnabled = true

        // Phase 4.2, item 1: a successfully loaded pack joins the recents.
        RecentPacks.record(this, pack.id)
        refreshRecentChips()

        packTitle.text = pack.name
        val animated = cached.stickers.any { it.sticker.kind == "animated" }
        packMeta.text = getString(
            R.string.pack_meta,
            pack.publisher.ifBlank { getString(R.string.unknown_publisher) },
            cached.stickers.size,
            if (animated) getString(R.string.animated) else getString(R.string.sticker_static),
        )
        adapter.update(cached.stickers)
        // Phase 4.2, item 4: first sticker as the cover, at the top
        // of the pack card.
        loadCover(cached)

        val lines = ArrayList<String>()
        if (validation.errors.isNotEmpty()) {
            lines.add(getString(R.string.validation_errors_title))
            validation.errors.forEach { lines.add("• $it") }
        }
        if (validation.warnings.isNotEmpty()) {
            lines.add(getString(R.string.validation_warnings_title))
            validation.warnings.forEach { lines.add("• $it") }
        }
        if (validation.isValid && validation.warnings.isEmpty()) {
            lines.add(getString(R.string.validation_ok))
        }
        validationText.text = lines.joinToString("\n")

        // The add button is only enabled for a valid pack AND when at
        // least one WhatsApp is installed. Invalid packs are rejected
        // with the error list above — never silently "fixed".
        val state = WhitelistCheck.check(this, pack.identifier)
        addButton.visibility = View.VISIBLE
        when {
            !state.anyInstalled -> {
                addButton.isEnabled = false
                addButton.text = getString(R.string.add_to_whatsapp)
                installWhatsAppButton.visibility = View.VISIBLE
                statusText.visibility = View.VISIBLE
                statusText.text = getString(R.string.error_whatsapp_not_installed)
            }
            state.addedEverywhere -> {
                addButton.isEnabled = false
                addButton.text = getString(R.string.already_added)
            }
            !validation.isValid -> {
                addButton.isEnabled = false
                addButton.text = getString(R.string.add_to_whatsapp)
            }
            else -> {
                addButton.isEnabled = true
                addButton.text = getString(R.string.add_to_whatsapp)
            }
        }
    }

    private fun loadThumbnails(cached: PackCache.CachedPack) {
        lifecycleScope.launch(Dispatchers.Default) {
            cached.stickers.forEachIndexed { index, entry ->
                val drawable = StickerAdapter.decodeForPreview(entry)
                withContext(Dispatchers.Main) { adapter.setPreview(index, drawable) }
            }
        }
    }

    private fun onAddToWhatsAppClicked() {
        val pack = currentPack ?: return
        val state = WhitelistCheck.check(this, pack.identifier)
        when (val result = AddToWhatsApp.launch(
            activity = this,
            packIdentifier = pack.identifier,
            packAuthority = BuildConfig.CONTENT_PROVIDER_AUTHORITY,
            packName = pack.name,
            state = state,
        )) {
            is AddToWhatsApp.LaunchResult.Launched -> {
                statusText.visibility = View.VISIBLE
                statusText.text = getString(R.string.status_waiting_whatsapp)
            }
            is AddToWhatsApp.LaunchResult.AlreadyAdded -> {
                addButton.isEnabled = false
                addButton.text = getString(R.string.already_added)
                Toast.makeText(this, R.string.already_added, Toast.LENGTH_SHORT).show()
            }
            is AddToWhatsApp.LaunchResult.NoWhatsAppInstalled -> {
                installWhatsAppButton.visibility = View.VISIBLE
                statusText.visibility = View.VISIBLE
                statusText.text = getString(R.string.error_whatsapp_not_installed)
            }
            is AddToWhatsApp.LaunchResult.WhatsAppTooOld -> {
                statusText.visibility = View.VISIBLE
                statusText.text = getString(R.string.error_whatsapp_too_old)
            }
        }
    }

    @Deprecated("Required by the official contract: startActivityForResult(requestCode 200).")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != AddToWhatsApp.ADD_PACK_REQUEST_CODE) return
        val pack = currentPack ?: return

        if (resultCode == Activity.RESULT_CANCELED) {
            val validationError = data?.getStringExtra(AddToWhatsApp.EXTRA_VALIDATION_ERROR)
            if (validationError != null) {
                // WhatsApp REJECTED the pack. The official README says
                // validation errors are for developers only: full text in
                // debug builds, generic message in release builds.
                statusText.visibility = View.VISIBLE
                statusText.text = if (BuildConfig.DEBUG) {
                    getString(R.string.error_validation_rejected_debug, validationError)
                } else {
                    getString(R.string.error_validation_rejected)
                }
                return
            }
            // Cancelled with no data = user dismissed / pack not added.
            // Say so plainly; do not claim success.
            statusText.visibility = View.VISIBLE
            statusText.text = getString(R.string.status_not_added)
            return
        }
        // RESULT_OK or anything else is NOT a success signal — there is
        // no success callback. Verify via the whitelist query.
        lifecycleScope.launch(Dispatchers.IO) {
            val verified = WhitelistCheck.check(this@MainActivity, pack.identifier)
            withContext(Dispatchers.Main) {
                statusText.visibility = View.VISIBLE
                if (verified.addedEverywhere) {
                    statusText.text = getString(R.string.status_added_verified)
                    addButton.isEnabled = false
                    addButton.text = getString(R.string.already_added)
                    // Optional telemetry (best-effort, never blocks).
                    lifecycleScope.launch(Dispatchers.IO) {
                        StickerHubApi.recordDownloadBestEffort(pack.id)
                    }
                } else {
                    statusText.text = getString(R.string.status_not_added_verified)
                }
            }
        }
    }
}
