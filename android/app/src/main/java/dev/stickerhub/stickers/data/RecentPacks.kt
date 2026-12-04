package dev.stickerhub.stickers.data

import android.content.Context

/**
 * Recent pack IDs (Phase 4.2, item 1) — the last few website packs the
 * user opened, shown as tappable chips on the pack-entry screen so a
 * pack does not have to be re-typed.
 *
 * Local only: SharedPreferences, no account, no network. Only website
 * pack IDs loaded through MainActivity are recorded — the local photo
 * pack (id 900001, PhotoMakerActivity) is never recorded here, because
 * it is not a website pack and cannot be fetched by ID.
 *
 * Stored as one comma-separated string (not a StringSet, which is
 * unordered): most-recent first, de-duplicated, capped at MAX_RECENT.
 */
object RecentPacks {
    const val MAX_RECENT = 5
    private const val PREFS_NAME = "stickerhub_recent_packs"
    private const val KEY_IDS = "recent_pack_ids"

    fun get(context: Context): List<Long> {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_IDS, null) ?: return emptyList()
        return raw.split(",")
            .mapNotNull { it.toLongOrNull() }
            .filter { it > 0 }
            .take(MAX_RECENT)
    }

    fun record(context: Context, packId: Long) {
        if (packId <= 0) return
        val updated = (listOf(packId) + get(context))
            .distinct()
            .take(MAX_RECENT)
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_IDS, updated.joinToString(","))
            .apply()
    }
}
