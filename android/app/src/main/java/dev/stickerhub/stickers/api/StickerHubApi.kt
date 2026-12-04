package dev.stickerhub.stickers.api

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Minimal client for the StickerHub Worker API.
 *
 * Transport (verified against worker/src/index.ts + shapes.ts, and
 * 01-analysis.md §5.1–§5.2):
 *   POST https://hub.stikora.workers.dev/api/<action>
 *   Body: {"action": "<action>", "args": {...}}
 *   Content-Type: application/json
 *   No auth, no API key, no Supabase key — public reads work
 *   anonymously. (A native app is not subject to CORS; the Worker's
 *   origin allowlist only matters for browser clients.)
 *
 * The app calls exactly ONE action: getPack, args {packId: number}.
 * getPack returns everything needed (pack summary + all stickers with
 * direct public asset URLs, sizeBytes, kind, emoji, dimensions).
 * getPackExport was deliberately NOT used: it omits sizeBytes, width,
 * height and kind, which the validator needs.
 *
 * Rate limits that apply (01-analysis.md §5.5): reads 120/min/IP behind
 * a 300/min/IP global backstop; over-limit → HTTP 429 with a
 * Retry-After header. A pack fetch is one API call + N asset GETs
 * (asset GETs go to Supabase Storage directly and are not rate-limited
 * by the Worker).
 *
 * No third-party HTTP/JSON library: HttpURLConnection + org.json, both
 * platform APIs. No secrets anywhere in this file.
 */
object StickerHubApi {
    const val BASE_URL = "https://hub.stikora.workers.dev"
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 30_000

    sealed class ApiException(message: String) : IOException(message) {
        /** Pack missing, unpublished, or not visible to an anonymous caller.
         *  The Worker deliberately returns the same generic message for
         *  missing vs unpublished packs, so the app cannot distinguish
         *  them — and must not claim to. */
        class PackNotVisible(message: String) : ApiException(message)
        class RateLimited(val retryAfterSec: Long) :
            ApiException("Too many requests — try again in $retryAfterSec s")
        class ServerError(val status: Int, message: String) : ApiException(message)
        class Network(message: String) : ApiException(message)
    }

    /** Fetches one pack + all its stickers. Throws [ApiException]. */
    @Throws(ApiException::class)
    fun getPack(packId: Long): Pack {
        val body = JSONObject()
            .put("action", "getPack")
            .put("args", JSONObject().put("packId", packId))
            .toString()
        val json = postJson("$BASE_URL/api/getPack", body)
        return parsePack(json)
    }

    /**
     * Optional telemetry: records a successful verified add as kind
     * "whatsapp_add" (an existing enum value). Anonymous OK. Best-effort:
     * failures are swallowed — telemetry must never break the add flow.
     * See worker/src/actions.ts recordDownload.
     */
    fun recordDownloadBestEffort(packId: Long) {
        try {
            val body = JSONObject()
                .put("action", "recordDownload")
                .put("args", JSONObject().put("packId", packId).put("kind", "whatsapp_add"))
                .toString()
            postJson("$BASE_URL/api/recordDownload", body)
        } catch (_: Exception) {
            // Telemetry is optional; ignore.
        }
    }

    @Throws(ApiException::class)
    private fun postJson(urlString: String, body: String): JSONObject {
        val conn = try {
            (URL(urlString).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                doOutput = true
            }
        } catch (e: IOException) {
            throw ApiException.Network("Could not reach StickerHub: ${e.message}")
        }
        try {
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (status == 429) {
                val retryAfter = conn.getHeaderField("Retry-After")?.toLongOrNull() ?: 60L
                throw ApiException.RateLimited(retryAfter)
            }
            if (status !in 200..299) {
                val message = runCatching { JSONObject(text).optString("error") }
                    .getOrNull()?.takeIf { it.isNotBlank() }
                    ?: "Server error (HTTP $status)"
                // getPack/getPackExport return 400 with the generic
                // "not visible" message for missing OR unpublished packs.
                if (status == 400) throw ApiException.PackNotVisible(message)
                throw ApiException.ServerError(status, message)
            }
            return JSONObject(text)
        } catch (e: ApiException) {
            throw e
        } catch (e: IOException) {
            throw ApiException.Network("Network error: ${e.message}")
        } finally {
            conn.disconnect()
        }
    }

    private fun parsePack(json: JSONObject): Pack {
        val packJson = json.getJSONObject("pack")
        val stickersJson = json.getJSONArray("stickers")
        val stickers = ArrayList<StickerItem>(stickersJson.length())
        for (i in 0 until stickersJson.length()) {
            val s = stickersJson.getJSONObject(i)
            stickers.add(
                StickerItem(
                    id = s.getLong("id"),
                    packId = s.getLong("packId"),
                    name = s.optString("name", ""),
                    url = s.getString("url"),
                    kind = s.optString("kind", "static"),
                    emoji = s.optString("emoji", ""),
                    width = s.optInt("width", 0),
                    height = s.optInt("height", 0),
                    sizeBytes = s.optLong("sizeBytes", 0L),
                ),
            )
        }
        return Pack(
            id = packJson.getLong("id"),
            name = packJson.getString("name"),
            description = packJson.optString("description", ""),
            publisher = packJson.optString("ownerName", ""),
            coverUrl = packJson.optString("coverUrl").takeIf { it.isNotBlank() },
            status = packJson.optString("status", ""),
            stickerCount = packJson.optInt("stickerCount", stickers.size),
            hasAnimated = packJson.optBoolean("hasAnimated", false),
            stickers = stickers,
        )
    }
}
