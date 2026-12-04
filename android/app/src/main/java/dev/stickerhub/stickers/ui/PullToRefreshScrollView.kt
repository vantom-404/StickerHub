package dev.stickerhub.stickers.ui

import android.content.Context
import android.util.AttributeSet
import android.view.MotionEvent
import android.widget.ScrollView

/**
 * Pull-to-refresh ScrollView (Phase 4.2, item 3) — dependency-free.
 *
 * `androidx.swiperefreshlayout` is NOT in the offline Maven mirror
 * (and the build is --offline), so no library is used: this subclass
 * watches the touch stream itself. When the view is scrolled to the
 * top and the user drags down past the threshold, [onRefresh] fires
 * once and the rest of the gesture is intercepted so no child gets a
 * stray tap. The activity owns the loading UI (the existing progress
 * bar + status line) and the reload itself.
 *
 * [refreshEnabled] must be false when there is nothing to reload
 * (entry state) and true on the pack view (loaded pack, or a failed
 * load that can be retried).
 */
class PullToRefreshScrollView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : ScrollView(context, attrs, defStyleAttr) {

    var onRefresh: (() -> Unit)? = null
    var refreshEnabled: Boolean = false

    private var startY = 0f
    private var pulling = false
    private var triggered = false
    private val thresholdPx = 120f * resources.displayMetrics.density

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                startY = ev.y
                pulling = refreshEnabled && scrollY == 0
                triggered = false
            }
            MotionEvent.ACTION_MOVE -> {
                if (pulling && !triggered && ev.y - startY > thresholdPx) {
                    triggered = true
                    pulling = false
                    onRefresh?.invoke()
                    // Swallow the rest of this gesture: the refresh
                    // (and its loading state) is already running.
                    return true
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                pulling = false
                triggered = false
            }
        }
        return super.onInterceptTouchEvent(ev)
    }
}
