package dev.stickerhub.stickers

import android.content.ContentProvider
import android.content.ContentValues
import android.content.UriMatcher
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import dev.stickerhub.stickers.data.PackCache
import dev.stickerhub.stickers.validation.PackValidator
import java.io.File
import java.io.FileNotFoundException

/**
 * The official WhatsApp ContentProvider contract (contract doc §2,
 * checklist items 2, 4–6, 13).
 *
 * DO NOT change the URI paths, column names, or MIME types below — they
 * are the wire contract WhatsApp queries. The header of the official
 * StickerContentProvider.java says the same.
 *
 * URIs (authority = dev.stickerhub.stickers.stickercontentprovider):
 *   content://<authority>/metadata                  — all packs, 13 cols
 *   content://<authority>/metadata/<identifier>     — one pack, 13 cols
 *   content://<authority>/stickers/<identifier>     — sticker list, 3 cols
 *   content://<authority>/stickers_asset/<id>/<file>— sticker/tray bytes
 *
 * Adaptation for StickerHub: packs are NOT bundled in assets. They are
 * downloaded from the StickerHub API (Supabase Storage URLs) into the
 * app-private cache (PackCache) and served from local files here.
 * WhatsApp never talks to Supabase directly.
 *
 * Security: openAssetFile() only serves files that belong to the
 * requested pack (tray or one of its stickers) and only when the
 * request has exactly 3 path segments; anything else returns null /
 * throws, exactly like the sample.
 */
class StickerContentProvider : ContentProvider() {

    companion object {
        // --- Metadata cursor columns (exact names, contract §2.1) ---
        const val COL_IDENTIFIER = "sticker_pack_identifier"
        const val COL_NAME = "sticker_pack_name"
        const val COL_PUBLISHER = "sticker_pack_publisher"
        const val COL_ICON = "sticker_pack_icon"
        const val COL_PLAY_STORE_LINK = "android_play_store_link"
        const val COL_IOS_LINK = "ios_app_download_link"
        const val COL_PUBLISHER_EMAIL = "sticker_pack_publisher_email"
        const val COL_PUBLISHER_WEBSITE = "sticker_pack_publisher_website"
        const val COL_PRIVACY_POLICY = "sticker_pack_privacy_policy_website"
        const val COL_LICENSE = "sticker_pack_license_agreement_website"
        const val COL_IMAGE_DATA_VERSION = "image_data_version"
        const val COL_AVOID_CACHE = "whatsapp_will_not_cache_stickers"
        const val COL_ANIMATED = "animated_sticker_pack"

        private val METADATA_COLUMNS = arrayOf(
            COL_IDENTIFIER, COL_NAME, COL_PUBLISHER, COL_ICON,
            COL_PLAY_STORE_LINK, COL_IOS_LINK, COL_PUBLISHER_EMAIL,
            COL_PUBLISHER_WEBSITE, COL_PRIVACY_POLICY, COL_LICENSE,
            COL_IMAGE_DATA_VERSION, COL_AVOID_CACHE, COL_ANIMATED,
        )

        // --- Stickers cursor columns (exact names, contract §2.2) ---
        const val COL_STICKER_FILE_NAME = "sticker_file_name"
        const val COL_STICKER_EMOJI = "sticker_emoji"
        const val COL_STICKER_A11Y = "sticker_accessibility_text"

        private val STICKERS_COLUMNS =
            arrayOf(COL_STICKER_FILE_NAME, COL_STICKER_EMOJI, COL_STICKER_A11Y)

        private const val METADATA = 1
        private const val METADATA_SINGLE = 2
        private const val STICKERS = 3
        private const val STICKER_ASSET = 4
        private const val STICKER_TRAY = 5

        private val MATCHER = UriMatcher(UriMatcher.NO_MATCH).apply {
            addURI(BuildConfig.CONTENT_PROVIDER_AUTHORITY, "metadata", METADATA)
            addURI(BuildConfig.CONTENT_PROVIDER_AUTHORITY, "metadata/*", METADATA_SINGLE)
            addURI(BuildConfig.CONTENT_PROVIDER_AUTHORITY, "stickers/*", STICKERS)
            // The tray is served through the same stickers_asset path; the
            // separate match code exists only so getType() can return
            // image/png for it (sample behaviour). Registered BEFORE the
            // generic asset pattern so the literal "tray.png" wins over "*".
            addURI(
                BuildConfig.CONTENT_PROVIDER_AUTHORITY,
                "stickers_asset/*/${PackCache.TRAY_FILE_NAME}",
                STICKER_TRAY,
            )
            addURI(BuildConfig.CONTENT_PROVIDER_AUTHORITY, "stickers_asset/*/*", STICKER_ASSET)
        }
    }

    override fun onCreate(): Boolean {
        // The authority MUST start with the package name — enforced at
        // runtime, exactly like the official sample.
        val authority = context?.packageName?.let { pkg ->
            // BuildConfig authority is fixed at build time; verify the
            // invariant rather than trusting the manifest placeholder.
            if (!BuildConfig.CONTENT_PROVIDER_AUTHORITY.startsWith(pkg)) {
                throw IllegalStateException(
                    "ContentProvider authority (${BuildConfig.CONTENT_PROVIDER_AUTHORITY}) " +
                        "must start with the package name ($pkg)",
                )
            }
            BuildConfig.CONTENT_PROVIDER_AUTHORITY
        }
        return authority != null
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? {
        val ctx = context ?: return null
        return when (MATCHER.match(uri)) {
            METADATA -> {
                val cursor = MatrixCursor(METADATA_COLUMNS)
                for (cached in PackCache.listCachedPacks(ctx)) {
                    addMetadataRow(cursor, cached)
                }
                cursor
            }
            METADATA_SINGLE -> {
                val identifier = uri.lastPathSegment ?: return null
                val cursor = MatrixCursor(METADATA_COLUMNS)
                PackCache.listCachedPacks(ctx)
                    .firstOrNull { it.pack.identifier == identifier }
                    ?.let { addMetadataRow(cursor, it) }
                // Empty cursor (not an error) when the identifier is unknown.
                cursor
            }
            STICKERS -> {
                val identifier = uri.lastPathSegment ?: return null
                val cursor = MatrixCursor(STICKERS_COLUMNS)
                PackCache.listCachedPacks(ctx)
                    .firstOrNull { it.pack.identifier == identifier }
                    ?.let { cached ->
                        for (entry in cached.stickers) {
                            cursor.newRow()
                                .add(COL_STICKER_FILE_NAME, entry.fileName)
                                .add(
                                    COL_STICKER_EMOJI,
                                    PackValidator.providerEmoji(entry.sticker),
                                )
                                // Accessibility label: the sticker name.
                                .add(COL_STICKER_A11Y, entry.sticker.name)
                        }
                    }
                cursor
            }
            else -> throw IllegalArgumentException("Unknown URI: $uri")
        }
    }

    private fun addMetadataRow(cursor: MatrixCursor, cached: PackCache.CachedPack) {
        val pack = cached.pack
        val animated = if (cached.stickers.any { it.sticker.kind == "animated" }) 1 else 0
        cursor.newRow()
            .add(COL_IDENTIFIER, pack.identifier)
            .add(COL_NAME, pack.name)
            .add(COL_PUBLISHER, pack.publisher)
            .add(COL_ICON, PackCache.TRAY_FILE_NAME)
            .add(
                COL_PLAY_STORE_LINK,
                "https://play.google.com/store/apps/details?id=dev.stickerhub.stickers",
            )
            .add(COL_IOS_LINK, "")
            .add(COL_PUBLISHER_EMAIL, "")
            .add(COL_PUBLISHER_WEBSITE, "https://hub.stikora.workers.dev")
            .add(COL_PRIVACY_POLICY, "")
            .add(COL_LICENSE, "")
            .add(COL_IMAGE_DATA_VERSION, cached.imageDataVersion)
            // avoid_cache is DEPRECATED and ignored by WhatsApp since
            // 2.25.9.78 — always 0. Refreshes go through
            // image_data_version bumps instead (contract §3).
            .add(COL_AVOID_CACHE, 0)
            .add(COL_ANIMATED, animated)
    }

    override fun getType(uri: Uri): String? {
        return when (MATCHER.match(uri)) {
            METADATA -> "vnd.android.cursor.dir/vnd.${BuildConfig.CONTENT_PROVIDER_AUTHORITY}.metadata"
            METADATA_SINGLE -> "vnd.android.cursor.item/vnd.${BuildConfig.CONTENT_PROVIDER_AUTHORITY}.metadata"
            STICKERS -> "vnd.android.cursor.dir/vnd.${BuildConfig.CONTENT_PROVIDER_AUTHORITY}.stickers"
            STICKER_TRAY -> "image/png"
            STICKER_ASSET -> "image/webp"
            else -> throw IllegalArgumentException("Unknown URI: $uri")
        }
    }

    override fun openAssetFile(uri: Uri, mode: String): AssetFileDescriptor? {
        val ctx = context ?: return null
        if (MATCHER.match(uri) !in listOf(STICKER_ASSET, STICKER_TRAY)) return null
        val segments = uri.pathSegments
        // Exactly 3 segments: stickers_asset / <identifier> / <file>
        if (segments.size != 3) return null
        val identifier = segments[1]
        val fileName = segments[2]
        if (identifier.isBlank() || fileName.isBlank()) return null
        val cached = PackCache.listCachedPacks(ctx)
            .firstOrNull { it.pack.identifier == identifier } ?: return null
        // Only serve files that belong to this pack (tray or a sticker).
        val allowed = cached.stickers.map { it.fileName }.toSet() + PackCache.TRAY_FILE_NAME
        if (fileName !in allowed) return null
        val file = File(File(File(ctx.filesDir, "sticker_packs"), identifier), fileName)
        if (!file.exists()) throw FileNotFoundException("Asset file doesn't exist: $uri")
        return AssetFileDescriptor(
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY),
            0,
            AssetFileDescriptor.UNKNOWN_LENGTH,
        )
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? =
        throw UnsupportedOperationException("Insert not supported")

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int =
        throw UnsupportedOperationException("Update not supported")

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
        throw UnsupportedOperationException("Delete not supported")
}
