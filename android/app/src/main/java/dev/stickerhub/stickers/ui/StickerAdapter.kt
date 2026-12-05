package dev.stickerhub.stickers.ui

import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import dev.stickerhub.stickers.R
import dev.stickerhub.stickers.data.PackCache
import dev.stickerhub.stickers.validation.PackValidator
import dev.stickerhub.stickers.validation.WebPInfo

/**
 * Sticker grid preview.
 *
 * Image decoding choice (no third-party image libraries):
 * - Static WebP: [BitmapFactory] (platform, synchronous, cheap).
 * - Animated WebP on API 28+: [ImageDecoder] → AnimatedImageDrawable,
 *   so the preview actually animates. On API 21–27 ImageDecoder does
 *   not exist, so BitmapFactory decodes the first frame as a still.
 *   (Animated stickers are still fully valid for WhatsApp on those
 *   devices — only the in-app preview is a still frame.)
 *
 * Thumbnails are decoded on a background thread by the activity and
 * handed in via [setPreview]; the adapter never decodes on the UI thread.
 */
class StickerAdapter(
    private var items: List<PackCache.CachedSticker>,
) : RecyclerView.Adapter<StickerAdapter.ViewHolder>() {

    private val previews = HashMap<Int, Drawable>()

    class ViewHolder(view: View) : RecyclerView.ViewHolder(view) {
        val image: ImageView = view.findViewById(R.id.sticker_image)
        val emoji: TextView = view.findViewById(R.id.sticker_emoji)
        val index: TextView = view.findViewById(R.id.sticker_index)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder {
        val view = LayoutInflater.from(parent.context)
            .inflate(R.layout.item_sticker, parent, false)
        return ViewHolder(view)
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        val entry = items[position]
        // v1.9.0: numbered rows, like the reference Favorites screen.
        holder.index.text = (position + 1).toString()
        holder.emoji.text = PackValidator.providerEmoji(entry.sticker)
            .split(",").firstOrNull() ?: ""
        val drawable = previews[position]
        holder.image.setImageDrawable(drawable)
        if (drawable is AnimatedImageDrawable) drawable.start()
    }

    override fun onViewRecycled(holder: ViewHolder) {
        (holder.image.drawable as? AnimatedImageDrawable)?.stop()
        holder.image.setImageDrawable(null)
        super.onViewRecycled(holder)
    }

    override fun getItemCount(): Int = items.size

    fun update(newItems: List<PackCache.CachedSticker>) {
        items = newItems
        previews.clear()
        notifyDataSetChanged()
    }

    /** Called from the UI thread when a background decode finishes. */
    fun setPreview(position: Int, drawable: Drawable?) {
        if (position !in items.indices) return
        if (drawable == null) previews.remove(position) else previews[position] = drawable
        notifyItemChanged(position)
    }

    companion object {
        /**
         * Decodes one cached sticker file for the grid. Animated WebP on
         * API 28+ → AnimatedImageDrawable (plays in the preview);
         * otherwise BitmapFactory (first frame for animated files).
         * Returns null if the file cannot be decoded. Call off the UI thread.
         *
         * Animated-ness is derived from the WebP bytes (via
         * [WebPInfo.parse], like [PackValidator]) — not trusted from the
         * server-asserted `kind`: a mislabeled animated file used to
         * preview as a still. If the bytes cannot be parsed, the preview
         * falls back to the still path (BitmapFactory returns null for an
         * undecodable file).
         */
        fun decodeForPreview(entry: PackCache.CachedSticker): Drawable? {
            return try {
                val bytes = runCatching { entry.file.readBytes() }.getOrNull()
                val animated = bytes?.let { WebPInfo.parse(it)?.isAnimated } ?: false
                if (animated && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    ImageDecoder.decodeDrawable(ImageDecoder.createSource(entry.file))
                } else {
                    val bitmap = BitmapFactory.decodeFile(entry.file.absolutePath)
                        ?: return null
                    BitmapDrawable(android.content.res.Resources.getSystem(), bitmap)
                }
            } catch (_: Exception) {
                null
            }
        }
    }
}
