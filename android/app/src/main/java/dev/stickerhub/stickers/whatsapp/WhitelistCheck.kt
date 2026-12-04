package dev.stickerhub.stickers.whatsapp

import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import dev.stickerhub.stickers.BuildConfig

/**
 * WhatsApp installation + whitelist checks (contract doc §4,
 * checklist item 10). Port of the official WhitelistCheck.java.
 *
 * Packages:
 *   WhatsApp (consumer)  com.whatsapp     provider com.whatsapp.provider.sticker_whitelist_check
 *   WhatsApp Business    com.whatsapp.w4b provider com.whatsapp.w4b.provider.sticker_whitelist_check
 *
 * The whitelist query returns a cursor with a single int column
 * "result": 1 = pack is added to that WhatsApp app, 0 = not added.
 * A null cursor / no row means the query was invalid OR the installed
 * WhatsApp is too old to support stickers — treated as "not
 * whitelisted". If the provider itself cannot be resolved, the
 * WhatsApp version is too old — also "not whitelisted".
 *
 * On Android 11+ these checks only work because the manifest declares
 * <queries> for both packages.
 */
object WhitelistCheck {

    const val WHATSAPP_PACKAGE = "com.whatsapp"
    const val WHATSAPP_BUSINESS_PACKAGE = "com.whatsapp.w4b"

    val WHATSAPP_PLAY_STORE_URL =
        "https://play.google.com/store/apps/details?id=$WHATSAPP_PACKAGE"
    val WHATSAPP_BUSINESS_PLAY_STORE_URL =
        "https://play.google.com/store/apps/details?id=$WHATSAPP_BUSINESS_PACKAGE"

    data class WhatsAppState(
        val consumerInstalled: Boolean,
        val businessInstalled: Boolean,
        /** Per-app whitelist state; only meaningful for installed apps. */
        val consumerWhitelisted: Boolean,
        val businessWhitelisted: Boolean,
    ) {
        val anyInstalled: Boolean get() = consumerInstalled || businessInstalled
        /** "Already added" means whitelisted in every installed app. */
        val addedEverywhere: Boolean
            get() = (!consumerInstalled || consumerWhitelisted) &&
                (!businessInstalled || businessWhitelisted)
    }

    fun isPackageInstalled(context: Context, packageName: String): Boolean {
        return try {
            val info = context.packageManager.getApplicationInfo(packageName, 0)
            info.enabled
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
    }

    fun check(context: Context, packIdentifier: String): WhatsAppState {
        val consumerInstalled = isPackageInstalled(context, WHATSAPP_PACKAGE)
        val businessInstalled = isPackageInstalled(context, WHATSAPP_BUSINESS_PACKAGE)
        return WhatsAppState(
            consumerInstalled = consumerInstalled,
            businessInstalled = businessInstalled,
            consumerWhitelisted = if (consumerInstalled) {
                isWhitelisted(context, WHATSAPP_PACKAGE, packIdentifier)
            } else {
                // Not installed: counts as "whitelisted" for that app (not
                // blocking), matching the sample's logic.
                true
            },
            businessWhitelisted = if (businessInstalled) {
                isWhitelisted(context, WHATSAPP_BUSINESS_PACKAGE, packIdentifier)
            } else {
                true
            },
        )
    }

    /** Re-query after the add intent returns — the ONLY way to confirm
     *  the pack was actually added (there is no success callback). */
    fun isWhitelisted(context: Context, whatsappPackage: String, packIdentifier: String): Boolean {
        val authority = if (whatsappPackage == WHATSAPP_BUSINESS_PACKAGE) {
            "com.whatsapp.w4b.provider.sticker_whitelist_check"
        } else {
            "com.whatsapp.provider.sticker_whitelist_check"
        }
        val providerInfo = context.packageManager
            .resolveContentProvider(authority, 0) ?: return false
        if (providerInfo.packageName != whatsappPackage) return false
        val uri = Uri.Builder()
            .scheme(ContentResolver.SCHEME_CONTENT)
            .authority(authority)
            .appendPath("is_whitelisted")
            .appendQueryParameter("authority", BuildConfig.CONTENT_PROVIDER_AUTHORITY)
            .appendQueryParameter("identifier", packIdentifier)
            .build()
        val cursor = try {
            context.contentResolver.query(uri, null, null, null, null)
        } catch (_: Exception) {
            null
        } ?: return false
        cursor.use {
            if (!it.moveToFirst()) return false
            val columnIndex = it.getColumnIndex("result")
            if (columnIndex < 0) return false
            return it.getInt(columnIndex) == 1
        }
    }
}
