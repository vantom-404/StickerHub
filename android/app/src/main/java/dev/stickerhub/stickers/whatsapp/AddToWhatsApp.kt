package dev.stickerhub.stickers.whatsapp

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent

/**
 * Fires the official add-pack intent (contract doc §1, checklist
 * item 9):
 *
 *   action  com.whatsapp.intent.action.ENABLE_STICKER_PACK
 *   extras  sticker_pack_id, sticker_pack_authority, sticker_pack_name
 *   requestCode 200 (ADD_PACK, as in the sample)
 *
 * Launch targeting follows the sample's AddStickerPackActivity:
 * - pack already added to both installed WhatsApp apps → do not fire.
 * - added to one but not the other → setPackage() to the app that
 *   lacks the pack.
 * - added to neither → Intent.createChooser(intent, "Add to WhatsApp")
 *   so the user picks which WhatsApp to add to.
 * - neither WhatsApp installed → do not fire (caller shows the
 *   install prompt instead).
 * - ActivityNotFoundException → WhatsApp too old / intent unhandled.
 *
 * Result handling (contract §1 — there is NO success callback):
 * - RESULT_CANCELED + extra "validation_error" → WhatsApp rejected the
 *   pack (e.g. a sticker violates the rules). Shown in full in debug
 *   builds; the official README says validation errors should be shown
 *   to developers only, not users — so release builds show a generic
 *   message and log the detail.
 * - RESULT_CANCELED + no data → user dismissed / pack not added.
 * - Anything else (incl. RESULT_OK) → NOT proof of success. The caller
 *   must re-query the whitelist and report the verified state.
 */
object AddToWhatsApp {

    const val ACTION_ENABLE_STICKER_PACK = "com.whatsapp.intent.action.ENABLE_STICKER_PACK"
    const val EXTRA_PACK_ID = "sticker_pack_id"
    const val EXTRA_PACK_AUTHORITY = "sticker_pack_authority"
    const val EXTRA_PACK_NAME = "sticker_pack_name"
    const val EXTRA_VALIDATION_ERROR = "validation_error"
    const val ADD_PACK_REQUEST_CODE = 200

    sealed class LaunchResult {
        /** The intent was fired. The outcome is unknown until the
         *  whitelist is re-queried (see onActivityResult handling). */
        object Launched : LaunchResult()
        object AlreadyAdded : LaunchResult()
        object NoWhatsAppInstalled : LaunchResult()
        object WhatsAppTooOld : LaunchResult()
    }

    fun launch(
        activity: Activity,
        packIdentifier: String,
        packAuthority: String,
        packName: String,
        state: WhitelistCheck.WhatsAppState,
    ): LaunchResult {
        if (!state.anyInstalled) return LaunchResult.NoWhatsAppInstalled
        if (state.addedEverywhere) return LaunchResult.AlreadyAdded
        val intent = Intent().apply {
            action = ACTION_ENABLE_STICKER_PACK
            putExtra(EXTRA_PACK_ID, packIdentifier)
            putExtra(EXTRA_PACK_AUTHORITY, packAuthority)
            putExtra(EXTRA_PACK_NAME, packName)
        }
        val toFire: Intent = when {
            state.consumerInstalled && state.businessInstalled -> {
                // Added to one, missing from the other → target the one
                // that lacks the pack.
                when {
                    state.consumerWhitelisted && !state.businessWhitelisted ->
                        intent.apply { setPackage(WhitelistCheck.WHATSAPP_BUSINESS_PACKAGE) }
                    state.businessWhitelisted && !state.consumerWhitelisted ->
                        intent.apply { setPackage(WhitelistCheck.WHATSAPP_PACKAGE) }
                    else -> Intent.createChooser(intent, "Add to WhatsApp")
                }
            }
            state.consumerInstalled -> intent.apply {
                setPackage(WhitelistCheck.WHATSAPP_PACKAGE)
            }
            else -> intent.apply {
                setPackage(WhitelistCheck.WHATSAPP_BUSINESS_PACKAGE)
            }
        }
        return try {
            activity.startActivityForResult(toFire, ADD_PACK_REQUEST_CODE)
            LaunchResult.Launched
        } catch (_: ActivityNotFoundException) {
            LaunchResult.WhatsAppTooOld
        }
    }
}
