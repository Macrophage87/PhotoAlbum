package com.cieply.album

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp

/*
 * Making the photo being looked at bigger: two fingers apart, a double tap, or the Bigger and Smaller buttons for
 * hands that cannot pinch. While it is bigger one finger moves it about, and swiping to the next photo waits until
 * it is back to its size.
 */

/** The sums of zooming, on one axis at a time, kept apart from Android so they can be tested on their own. */
object Zooming {
    const val MOST = 5f
    /** How much one tap on Bigger or Smaller changes the size. */
    const val STEP = 1.5f
    /** How big a double tap makes it. */
    const val DOUBLE_TAP = 2.5f
    /** Bigger than this, the full-size copy of the photo is fetched, as the medium one would look soft. */
    const val SHARPER = 1.6f

    fun scale(wanted: Float): Float = wanted.coerceIn(1f, MOST)

    /**
     * Where the photo's middle sits (as an offset from the page's middle) after going from `from` to `to` times its
     * size, so that the point `at` (also from the page's middle) stays under the fingers.
     */
    fun about(offset: Float, from: Float, to: Float, at: Float): Float = at - (at - offset) * (to / from)

    /** Kept from moving the photo so far that its edge leaves the page's edge: `side` is the page's width or height. */
    fun clamp(offset: Float, scale: Float, side: Float): Float {
        val most = (side * (scale - 1f) / 2f).coerceAtLeast(0f)
        return offset.coerceIn(-most, most)
    }
}

/** How big the photo being looked at is drawn, and where it has been moved to. */
@Stable
internal class Zoom {
    var scale by mutableFloatStateOf(1f)
        private set
    var offset by mutableStateOf(Offset.Zero)
        private set
    /** The page's size, which the photo is kept within. */
    var area: IntSize = IntSize.Zero

    val zoomed: Boolean get() = scale > 1.01f

    /** Made `factor` times bigger about `at` (from the page's middle), then moved by `pan`. */
    fun change(factor: Float, pan: Offset = Offset.Zero, at: Offset = Offset.Zero) {
        val to = Zooming.scale(scale * factor)
        val x = Zooming.about(offset.x, scale, to, at.x) + pan.x
        val y = Zooming.about(offset.y, scale, to, at.y) + pan.y
        offset = Offset(Zooming.clamp(x, to, area.width.toFloat()), Zooming.clamp(y, to, area.height.toFloat()))
        scale = to
    }

    fun bigger() = change(Zooming.STEP)

    fun smaller() = change(1f / Zooming.STEP)

    /** A double tap: bigger about the place tapped, or back to the photo's size. */
    fun toggle(at: Offset) = if (zoomed) reset() else change(Zooming.DOUBLE_TAP / scale, at = at)

    fun reset() {
        scale = 1f
        offset = Offset.Zero
    }
}

/**
 * The gestures on a photo's page: a tap is `onTap` (the viewer shows or hides its bars), a double tap zooms, two
 * fingers zoom, and one finger moves the photo about once it is bigger. A finger on a photo at its own size is left
 * to the pager, which swipes to the next one.
 */
internal fun Modifier.zoomable(zoom: Zoom, onTap: () -> Unit): Modifier =
    onSizeChanged { zoom.area = it }
        .pointerInput(zoom) {
            detectTapGestures(
                onTap = { onTap() },
                onDoubleTap = { at -> zoom.toggle(at - Offset(size.width / 2f, size.height / 2f)) },
            )
        }
        .pointerInput(zoom) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                do {
                    val event = awaitPointerEvent()
                    val fingers = event.changes.count { it.pressed }
                    if (fingers > 1 || zoom.zoomed) {
                        val factor = event.calculateZoom()
                        val pan = event.calculatePan()
                        val centroid = event.calculateCentroid(useCurrent = true)
                        val at = if (centroid.isSpecified) centroid - Offset(size.width / 2f, size.height / 2f) else Offset.Zero
                        if (factor != 1f || pan != Offset.Zero) {
                            zoom.change(factor, pan, at)
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    }
                } while (event.changes.any { it.pressed })
            }
        }

/** The viewer's own few pictures-for-words, drawn as the app's others are (see Icons.kt). */
internal object ViewerIcons {
    private fun icon(name: String, path: String): ImageVector =
        ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(pathData = addPathNodes(path), fill = SolidColor(Color.Black))
            .build()

    val ZoomIn by lazy { icon("ZoomIn", "M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14zm2.5-4h-2v2H9v-2H7V9h2V7h1v2h2v1z") }
    val ZoomOut by lazy { icon("ZoomOut", "M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14zM7 9h5v1H7z") }
    val FullScreen by lazy { icon("FullScreen", "M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z") }
    val FullScreenExit by lazy { icon("FullScreenExit", "M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z") }
}
