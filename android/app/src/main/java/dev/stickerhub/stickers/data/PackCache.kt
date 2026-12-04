package dev.stickerhub.stickers.data

import android.content.Context
import dev.stickerhub.stickers.api.Pack
import dev.stickerhub.stickers.api.StickerItem
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * On-disk cache for downloaded packs.
 *
 * WhatsApp never talks to the network: the ContentProvider serves bytes
 * only from this cache (contract doc §2.3 — the key adaptation for
 * StickerHub, whose packs live in Supabase Storage).
 *
 * Layout (app-private internal storage, no permissions needed):
 *   files/sticker_packs/<identifier>/
 *     pack.json      — pack metadata + per-file URLs + imageDataVersion
 *     01.webp …     — sticker files, in pack order (names from the
 *                      export file list: "01.webp", "02.webp", ...)
 *     tray.png       — 96×96 tray generated from the cover (see
 *                      TrayGenerator; the site has NO 96×96 tray)
 *
 * Revalidation: a cached file is reused only if the stored URL for that
 * slot matches the current URL AND the file exists with a non-zero size
 * AND (when the server reported one) the size matches sizeBytes. Any
 * mismatch re-downloads that file. The whole pack directory is replaced
 * only after a successful download, so a failed fetch never corrupts a
 * previously good cache.
 *
 * image_data_version: deterministic SHA-256 (first 16 hex chars) of the
 * concatenated sticker URLs + sizes + tray URL. It changes exactly when
 * the pack content changes, which is how WhatsApp learns to refresh
 * (contract doc §3). It is never empty.
 */
object PackCache {

    data class CachedSticker(val sticker: StickerItem, val file: File, val fileName: String)

    data class CachedPack(
        val pack: Pack,
        val stickers: List<CachedSticker>,
        val trayFile: File?,
        val imageDataVersion: String,
    )

    const val TRAY_FILE_NAME = "tray.png"
    private const val META_FILE_NAME = "pack.json"

    fun computeImageDataVersion(pack: Pack): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val input = buildString {
            append(pack.id).append('|')
            append(pack.name).append('|')
            append(pack.publisher).append('|')
            for (s in pack.stickers) {
                append(s.id).append(':').append(s.url).append(':')
                    .append(s.sizeBytes).append(':').append(s.emoji).append(';')
            }
            append(pack.coverUrl ?: "")
        }
        val hash = digest.digest(input.toByteArray(Charsets.UTF_8))
        return hash.joinToString("") { "%02x".format(it) }.take(16)
    }

    private fun packDir(context: Context, identifier: String): File =
        File(File(context.filesDir, "sticker_packs"), identifier)

    /** Loads a previously cached pack, or null if there is no usable cache. */
    fun loadCached(context: Context, pack: Pack): CachedPack? {
        val dir = packDir(context, pack.identifier)
        val metaFile = File(dir, META_FILE_NAME)
        if (!metaFile.exists()) return null
        return runCatching {
            val meta = JSONObject(metaFile.readText())
            if (meta.optString("identifier") != pack.identifier) return null
            if (meta.optString("imageDataVersion") != computeImageDataVersion(pack)) return null
            val stickers = ArrayList<CachedSticker>()
            val filesJson = meta.getJSONArray("files")
            for (i in 0 until filesJson.length()) {
                val entry = filesJson.getJSONObject(i)
                val stickerId = entry.getLong("stickerId")
                val sticker = pack.stickers.firstOrNull { it.id == stickerId } ?: return null
                val fileName = entry.getString("fileName")
                val file = File(dir, fileName)
                if (!file.exists() || file.length() == 0L) return null
                if (entry.optLong("sizeBytes", -1L) != -1L &&
                    entry.getLong("sizeBytes") != sticker.sizeBytes
                ) return null
                stickers.add(CachedSticker(sticker, file, fileName))
            }
            if (stickers.size != pack.stickers.size) return null
            val trayFile = File(dir, TRAY_FILE_NAME).takeIf { it.exists() && it.length() > 0 }
            CachedPack(pack, stickers, trayFile, meta.getString("imageDataVersion"))
        }.getOrNull()
    }

    /**
     * Downloads all sticker files (+ generates the tray) for [pack].
     * Returns the cached pack. Throws [IOException] on network failure.
     * A fresh pack directory is built in a temp dir and swapped in only
     * on full success.
     */
    @Throws(IOException::class)
    fun downloadPack(context: Context, pack: Pack): CachedPack {
        val dir = packDir(context, pack.identifier)
        val tmpDir = File(dir.parentFile, dir.name + ".tmp")
        tmpDir.deleteRecursively()
        tmpDir.mkdirs()
        try {
            val stickers = ArrayList<CachedSticker>()
            val filesMeta = JSONArray()
            pack.stickers.forEachIndexed { index, sticker ->
                // File names mirror the website export: 01.webp, 02.webp, …
                val fileName = "%02d.webp".format(index + 1)
                val file = File(tmpDir, fileName)
                downloadToFile(sticker.url, file)
                stickers.add(CachedSticker(sticker, file, fileName))
                filesMeta.put(
                    JSONObject()
                        .put("stickerId", sticker.id)
                        .put("fileName", fileName)
                        .put("url", sticker.url)
                        .put("sizeBytes", sticker.sizeBytes)
                        // Stored so the ContentProvider can answer the
                        // stickers query from cache alone (name + emoji
                        // are provider columns; see StickerContentProvider).
                        .put("stickerName", sticker.name)
                        .put("kind", sticker.kind)
                        .put("emoji", sticker.emoji),
                )
            }
            // Tray: downscale the cover (or the first sticker if the pack
            // has no cover URL) to 96×96 PNG.
            val coverUrl = pack.coverUrl ?: pack.stickers.firstOrNull()?.url
            var trayFile: File? = null
            if (coverUrl != null) {
                val coverTmp = File(tmpDir, "cover.tmp")
                downloadToFile(coverUrl, coverTmp)
                val tray = File(tmpDir, TRAY_FILE_NAME)
                if (TrayGenerator.generate(coverTmp, tray)) trayFile = tray
                coverTmp.delete()
            }
            val version = computeImageDataVersion(pack)
            val meta = JSONObject()
                .put("identifier", pack.identifier)
                .put("packId", pack.id)
                .put("name", pack.name)
                .put("publisher", pack.publisher)
                .put("imageDataVersion", version)
                .put("files", filesMeta)
            File(tmpDir, META_FILE_NAME).writeText(meta.toString())
            // Swap in: delete the old dir only after the new one is complete.
            dir.deleteRecursively()
            if (!tmpDir.renameTo(dir)) {
                // renameTo can fail across filesystems; fall back to copy.
                tmpDir.copyRecursively(dir, overwrite = true)
                tmpDir.deleteRecursively()
            }
            val finalStickers = stickers.map {
                it.copy(file = File(dir, it.fileName))
            }
            return CachedPack(
                pack = pack,
                stickers = finalStickers,
                trayFile = trayFile?.let { File(dir, TRAY_FILE_NAME) },
                imageDataVersion = version,
            )
        } catch (e: IOException) {
            tmpDir.deleteRecursively()
            throw e
        }
    }

    /** Lists every pack currently in the cache (for the provider's
     *  /metadata query, which returns one row per pack in the app). */
    fun listCachedPacks(context: Context): List<CachedPack> {
        val root = File(context.filesDir, "sticker_packs")
        if (!root.exists()) return emptyList()
        val out = ArrayList<CachedPack>()
        for (dir in root.listFiles()?.filter { it.isDirectory } ?: emptyList()) {
            runCatching {
                val meta = JSONObject(File(dir, META_FILE_NAME).readText())
                val pack = Pack(
                    id = meta.getLong("packId"),
                    name = meta.getString("name"),
                    description = "",
                    publisher = meta.getString("publisher"),
                    coverUrl = null,
                    status = "published",
                    stickerCount = meta.getJSONArray("files").length(),
                    hasAnimated = false,
                    stickers = emptyList(),
                )
                val filesJson = meta.getJSONArray("files")
                val stickers = ArrayList<CachedSticker>()
                for (i in 0 until filesJson.length()) {
                    val entry = filesJson.getJSONObject(i)
                    val file = File(dir, entry.getString("fileName"))
                    if (!file.exists()) return@runCatching
                    // Sticker rows for the provider need name + emoji; the
                    // full sticker data is re-fetched from the API when the
                    // pack is opened, but the provider must answer from
                    // cache alone, so name/emoji/kind are stored in
                    // pack.json at download time.
                    stickers.add(
                        CachedSticker(
                            sticker = StickerItem(
                                id = entry.getLong("stickerId"),
                                packId = pack.id,
                                name = entry.optString("stickerName", ""),
                                url = entry.optString("url", ""),
                                kind = entry.optString("kind", "static"),
                                emoji = entry.optString("emoji", ""),
                                width = 512,
                                height = 512,
                                sizeBytes = entry.optLong("sizeBytes", 0L),
                            ),
                            file = file,
                            fileName = entry.getString("fileName"),
                        ),
                    )
                }
                out.add(
                    CachedPack(
                        pack = pack,
                        stickers = stickers,
                        trayFile = File(dir, TRAY_FILE_NAME).takeIf { it.exists() },
                        imageDataVersion = meta.optString("imageDataVersion", "1"),
                    ),
                )
            }
        }
        return out
    }

    @Throws(IOException::class)
    private fun downloadToFile(urlString: String, dest: File) {
        val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
        }
        try {
            val status = conn.responseCode
            if (status !in 200..299) {
                throw IOException("Download failed (HTTP $status) for $urlString")
            }
            conn.inputStream.use { input ->
                FileOutputStream(dest).use { output -> input.copyTo(output) }
            }
            if (dest.length() == 0L) throw IOException("Downloaded file is empty: $urlString")
        } finally {
            conn.disconnect()
        }
    }
}
