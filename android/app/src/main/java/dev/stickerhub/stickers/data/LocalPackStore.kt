package dev.stickerhub.stickers.data

import android.content.Context
import dev.stickerhub.stickers.api.Pack
import dev.stickerhub.stickers.api.StickerItem
import dev.stickerhub.stickers.validation.PackValidator
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * The user's own photo-sticker pack (Photo to Sticker, v1.7.0).
 *
 * WhatsApp only adds whole packs (3–30 stickers), never a lone file —
 * so photos the user makes are collected into ONE local pack that
 * lives in the exact [PackCache] layout (files/sticker_packs/<id>/
 * pack.json + NN.webp + tray.png). The existing [StickerContentProvider]
 * already serves every pack in that layout, so no provider change was
 * needed: once the third sticker is saved, the pack is addable through
 * the same native flow as a downloaded website pack.
 *
 * The pack id (900001) is far above any server pack id, so the
 * identifier "stickerhub-900001" can never collide with a website pack.
 * The pack is static-only, one emoji per sticker ("😀" default), and is
 * validated with the same [PackValidator] gate as downloaded packs
 * before the Add button enables.
 */
object LocalPackStore {

    const val LOCAL_PACK_ID = 900001L
    const val LOCAL_IDENTIFIER = "stickerhub-900001"

    private const val META_FILE_NAME = "pack.json"

    data class LocalPack(
        val pack: Pack,
        val cached: PackCache.CachedPack,
    )

    /** The local pack as it stands on disk, or null if none saved yet. */
    fun load(context: Context, packName: String, publisher: String): LocalPack? {
        val dir = packDir(context)
        val metaFile = File(dir, META_FILE_NAME)
        if (!metaFile.exists()) return null
        return runCatching {
            val meta = JSONObject(metaFile.readText())
            if (meta.optString("identifier") != LOCAL_IDENTIFIER) return null
            val filesJson = meta.getJSONArray("files")
            val stickers = ArrayList<StickerItem>()
            val cachedStickers = ArrayList<PackCache.CachedSticker>()
            for (i in 0 until filesJson.length()) {
                val entry = filesJson.getJSONObject(i)
                val fileName = entry.getString("fileName")
                val file = File(dir, fileName)
                if (!file.exists() || file.length() == 0L) return null
                val item = StickerItem(
                    id = entry.getLong("stickerId"),
                    packId = LOCAL_PACK_ID,
                    name = entry.optString("stickerName", ""),
                    url = "",
                    kind = "static",
                    emoji = entry.optString("emoji", "😀"),
                    width = PackValidator.STICKER_WIDTH,
                    height = PackValidator.STICKER_HEIGHT,
                    sizeBytes = file.length(),
                )
                stickers.add(item)
                cachedStickers.add(PackCache.CachedSticker(item, file, fileName))
            }
            val pack = Pack(
                id = LOCAL_PACK_ID,
                name = meta.optString("name", packName),
                description = "",
                publisher = meta.optString("publisher", publisher),
                coverUrl = null,
                status = "published",
                stickerCount = stickers.size,
                hasAnimated = false,
                stickers = stickers,
            )
            val trayFile = File(dir, PackCache.TRAY_FILE_NAME)
                .takeIf { it.exists() && it.length() > 0 }
            LocalPack(
                pack = pack,
                cached = PackCache.CachedPack(
                    pack = pack,
                    stickers = cachedStickers,
                    trayFile = trayFile,
                    imageDataVersion = meta.optString(
                        "imageDataVersion",
                        PackCache.computeImageDataVersion(pack),
                    ),
                ),
            )
        }.getOrNull()
    }

    /**
     * Appends one 512×512 static WebP sticker to the local pack (creating
     * the pack on first use) and regenerates the 96×96 tray from the
     * first sticker. Returns the updated pack.
     * @throws IllegalStateException when the pack already has 30 stickers.
     */
    fun addSticker(
        context: Context,
        webpBytes: ByteArray,
        stickerName: String,
        packName: String,
        publisher: String,
    ): LocalPack {
        val current = load(context, packName, publisher)
        val count = current?.pack?.stickers?.size ?: 0
        if (count >= PackValidator.STICKERS_MAX) {
            throw IllegalStateException("Pack is full (30 stickers).")
        }
        val dir = packDir(context).apply { mkdirs() }
        val index = count + 1
        val fileName = "%02d.webp".format(index)
        File(dir, fileName).writeBytes(webpBytes)

        // Rebuild the metadata from disk (single source of truth).
        val filesJson = JSONArray()
        val stickers = ArrayList<StickerItem>()
        for (i in 1..index) {
            val name = "%02d.webp".format(i)
            val file = File(dir, name)
            val item = StickerItem(
                id = i.toLong(),
                packId = LOCAL_PACK_ID,
                name = if (i == index) stickerName else current
                    ?.pack?.stickers?.getOrNull(i - 1)?.name ?: "Sticker $i",
                url = "",
                kind = "static",
                emoji = "😀",
                width = PackValidator.STICKER_WIDTH,
                height = PackValidator.STICKER_HEIGHT,
                sizeBytes = file.length(),
            )
            stickers.add(item)
            filesJson.put(
                JSONObject()
                    .put("stickerId", item.id)
                    .put("fileName", name)
                    .put("url", "")
                    .put("sizeBytes", file.length())
                    .put("stickerName", item.name)
                    .put("kind", "static")
                    .put("emoji", "😀"),
            )
        }
        val pack = Pack(
            id = LOCAL_PACK_ID,
            name = packName,
            description = "",
            publisher = publisher,
            coverUrl = null,
            status = "published",
            stickerCount = stickers.size,
            hasAnimated = false,
            stickers = stickers,
        )
        // Tray from the first sticker (same rule as downloaded packs).
        val trayFile = File(dir, PackCache.TRAY_FILE_NAME)
        TrayGenerator.generate(File(dir, "01.webp"), trayFile)
        val meta = JSONObject()
            .put("identifier", LOCAL_IDENTIFIER)
            .put("packId", LOCAL_PACK_ID)
            .put("name", packName)
            .put("publisher", publisher)
            .put("imageDataVersion", PackCache.computeImageDataVersion(pack))
            .put("files", filesJson)
        File(dir, META_FILE_NAME).writeText(meta.toString())
        return load(context, packName, publisher)
            ?: throw IllegalStateException("Local pack could not be read back.")
    }

    private fun packDir(context: Context): File =
        File(File(context.filesDir, "sticker_packs"), LOCAL_IDENTIFIER)
}
