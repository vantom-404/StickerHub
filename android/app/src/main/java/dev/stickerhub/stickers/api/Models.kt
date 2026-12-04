package dev.stickerhub.stickers.api

/**
 * Pack/sticker models, transcribed from the Worker response shapes
 * (worker/src/shapes.ts in the website copy: getPack / stickerShape).
 *
 * Only the fields the app needs are modelled. The Worker returns more
 * (likeCount, downloadCount, liked, isFavorite, ...) which the app
 * ignores.
 */
data class StickerItem(
    val id: Long,
    val packId: Long,
    val name: String,
    /** Direct public Supabase Storage URL — plain HTTPS GET, no auth. */
    val url: String,
    /** "static" or "animated" (client-asserted by the website; the app
     *  re-derives animated-ness from the WebP bytes itself). */
    val kind: String,
    /** May be "" on the server (pack 24's sticker has no emoji). The app
     *  normalises an empty emoji to a default and reports it as a
     *  warning — mirroring the website ZIP manifest (lib.tsx), which
     *  substitutes "😀" when empty. */
    val emoji: String,
    val width: Int,
    val height: Int,
    /** Server-reported bytes; the app also checks the downloaded bytes. */
    val sizeBytes: Long,
)

data class Pack(
    val id: Long,
    val name: String,
    val description: String,
    /** Owner display name — the "publisher" for the WhatsApp metadata. */
    val publisher: String,
    val coverUrl: String?,
    val status: String,
    val stickerCount: Int,
    val hasAnimated: Boolean,
    val stickers: List<StickerItem>,
) {
    /**
     * Stable pack identifier for WhatsApp, derived deterministically
     * from the numeric DB id (the backend has NO identifier/slug column
     * — see 01-analysis.md §6 rule 8 / §7 item 4). Format
     * "stickerhub-<id>" satisfies the official identifier charset
     * [\w\-.,'\s]+, no "..", ≤ 128 chars. It is stable across renames
     * (unlike the website ZIP manifest's name-derived slug) and unique
     * per pack. WhatsApp keys packs by (authority, identifier), so this
     * identifier must never be reused for a different pack.
     */
    val identifier: String get() = "stickerhub-$id"

    /** Play Store link for this app, used in the metadata cursor. */
    val playStoreLink: String
        get() = "https://play.google.com/store/apps/details?id=dev.stickerhub.stickers"
}
