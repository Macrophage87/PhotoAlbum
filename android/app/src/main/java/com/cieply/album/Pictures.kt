package com.cieply.album

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/*
 * The album's own pictures on the phone: fetched as this member, kept for scrolling back, and drawn with words while
 * they come and when they could not be fetched, so a slow connection never shows a silent blank.
 */

/** The small sums of picture drawing, kept apart from Android so they can be tested on their own. */
object Pictures {
    /** The longest side, in pixels, a picture is drawn at: enough for a tablet's screen made bigger, and no more. */
    const val LONGEST = 2560

    /** How many times smaller a picture `side` pixels long is decoded, so it is no longer than `longest` needs. */
    fun sampleSize(side: Int, longest: Int): Int {
        var sample = 1
        while (side / (sample * 2) >= longest) sample *= 2
        return sample
    }

    /** Whether a failed fetch is worth asking for again by itself: not when the album said no (a 4xx). */
    fun worthRetrying(status: Int): Boolean = status !in 400..499

    /** What a screen reader says for a tile whose picture could not be fetched. */
    fun failedWords(description: String): String = "$description, could not be fetched"
}

/**
 * The album's small pictures already fetched and drawn, so scrolling back up a grid does not draw them again. The
 * bigger copies (one photo looked at on its own) have a budget of their own, so that looking at a few photos does not
 * push a whole grid of small ones out. Between visits, what was fetched is kept by AlbumApi in the app's cache.
 */
internal val pictures = object : android.util.LruCache<String, Bitmap>(24 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
}

internal val largePictures = object : android.util.LruCache<String, Bitmap>(48 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
}

/** Which of the two a picture is kept in: the album's small copies are the ones its addresses call "thumb". */
private fun keptIn(path: String): android.util.LruCache<String, Bitmap> = if (path.contains("/thumb")) pictures else largePictures

/** A picture already fetched, or null. */
internal fun keptPicture(path: String): Bitmap? = keptIn(path).get(path)

/** The bytes as a picture no bigger than it needs to be: a full-size photo would otherwise take a hundred megabytes. */
private fun decodePicture(bytes: ByteArray): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val side = maxOf(bounds.outWidth, bounds.outHeight)
    if (side <= 0) return null
    val options = BitmapFactory.Options().apply { inSampleSize = Pictures.sampleSize(side, Pictures.LONGEST) }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

/** How far a picture has got. */
private sealed interface Fetch {
    data object Coming : Fetch
    data class Got(val bitmap: Bitmap) : Fetch
    data class Failed(val problem: String) : Fetch
}

/**
 * One of the album's own pictures, fetched as this member. `description` is what TalkBack says for it ("Photo, Aug 12,
 * low tide"), said from the start, before the picture has come; left out, the picture is passed over, which is right
 * only where words beside it say the same.
 *
 * `alone` is for a photo looked at on its own: while it comes, a smaller copy already on the phone (`under`) is drawn
 * and "Fetching the photo…" is said, and if it cannot be fetched that is said, with Try again. In a grid, a picture
 * that could not be fetched is marked so, and asked for again by itself a little later. `quiet` draws nothing until
 * the picture is there, for a bigger copy laid over one already in view.
 */
@Composable
internal fun AlbumPicture(
    api: AlbumApi,
    path: String,
    modifier: Modifier = Modifier,
    scale: ContentScale = ContentScale.Fit,
    description: String? = null,
    under: String? = null,
    alone: Boolean = false,
    quiet: Boolean = false,
) {
    var again by remember(path) { mutableIntStateOf(0) }
    val fetch by produceState<Fetch>(initialValue = keptPicture(path)?.let { Fetch.Got(it) } ?: Fetch.Coming, path, again) {
        keptPicture(path)?.let { value = Fetch.Got(it); return@produceState }
        value = Fetch.Coming
        var tries = 0
        while (true) {
            try {
                // Cancelled with the tile: the download stops too (see AlbumApi.picture).
                val bytes = api.picture(path)
                val drawn = withContext(Dispatchers.IO) { decodePicture(bytes) } ?: throw AlbumException("The album sent something that is not a picture.")
                keptIn(path).put(path, drawn)
                value = Fetch.Got(drawn)
                return@produceState
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                tries++
                value = Fetch.Failed(reachProblem(e))
                if (alone || quiet || tries >= 3 || !Pictures.worthRetrying((e as? AlbumException)?.status ?: 0)) return@produceState
                delay(4_000L * tries)
            } catch (e: OutOfMemoryError) {
                // A picture too big to draw just now: what is kept is let go, and the app carries on.
                keptIn(path).evictAll()
                value = Fetch.Failed("This photo is too big for the phone just now. Close some other apps and try again.")
                return@produceState
            }
        }
    }
    val now = fetch
    if (quiet) {
        if (now is Fetch.Got) Image(now.bitmap.asImageBitmap(), contentDescription = null, contentScale = scale, modifier = modifier.clearAndSetSemantics { })
        return
    }
    val says = description?.let { if (now is Fetch.Failed && !alone) Pictures.failedWords(it) else it }
    // The words are on the box, not the picture, so a screen reader has them before the picture has come.
    Box(modifier.then(if (says != null) Modifier.semantics { contentDescription = says } else Modifier), contentAlignment = Alignment.Center) {
        when (now) {
            is Fetch.Got -> Image(now.bitmap.asImageBitmap(), contentDescription = null, contentScale = scale, modifier = Modifier.fillMaxSize())
            else -> {
                val smaller = under?.takeIf { it != path }?.let { keptPicture(it) }
                if (smaller != null) Image(smaller.asImageBitmap(), contentDescription = null, contentScale = scale, modifier = Modifier.fillMaxSize())
                when {
                    alone && now is Fetch.Failed -> PictureFailed(now.problem) { again++ }
                    alone -> PictureComing(path)
                    now is Fetch.Failed -> TileFailed()
                }
            }
        }
    }
}

/** Said over a photo looked at on its own while it comes; only after a moment, so a quick one does not flicker. */
@Composable
private fun PictureComing(path: String) {
    var slow by remember(path) { mutableStateOf(false) }
    LaunchedEffect(path) {
        delay(400)
        slow = true
    }
    if (!slow) return
    Column(
        Modifier.padding(16.dp).clip(MaterialTheme.shapes.medium).background(Color(0xCC000000)).padding(horizontal = 18.dp, vertical = 14.dp).announced(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        CircularProgressIndicator(Modifier.size(32.dp), color = Color.White, strokeWidth = 3.dp)
        Text("Fetching the photo…", color = Color.White, textAlign = TextAlign.Center)
    }
}

/** Said over a photo looked at on its own that could not be fetched, with a button to ask again. */
@Composable
private fun PictureFailed(problem: String, onRetry: () -> Unit) {
    Column(
        Modifier.padding(16.dp).widthIn(max = ReadingWidth).clip(MaterialTheme.shapes.medium).background(Color(0xE6000000)).padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(AlbumIcons.Warning, contentDescription = null, tint = LocalAlbumColors.current.warnOnBlack, modifier = Modifier.size(32.dp))
        Text("This photo could not be fetched.", color = Color.White, style = MaterialTheme.typography.titleSmall, textAlign = TextAlign.Center, modifier = Modifier.announced())
        Text(problem, color = LocalAlbumColors.current.softOnBlack, textAlign = TextAlign.Center)
        Button(onClick = onRetry) { Text("Try again") }
    }
}

/** On a grid's tile whose picture could not be fetched: a mark and a word, so it is not taken for a grey photo. */
@Composable
private fun TileFailed() {
    Column(
        Modifier.padding(4.dp).clip(MaterialTheme.shapes.small).background(Color(0xD9000000)).padding(horizontal = 6.dp, vertical = 4.dp).clearAndSetSemantics { },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(AlbumIcons.Warning, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
        Text("Not fetched", color = Color.White, style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center, maxLines = 2)
    }
}
