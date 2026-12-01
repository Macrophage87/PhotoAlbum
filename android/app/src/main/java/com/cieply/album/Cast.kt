package com.cieply.album

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.material3.Slider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import android.content.Context
import kotlin.math.roundToInt
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The one cast the app has. It goes on while the member looks through the album, so that any photo they open can
 * go up on the television: no screen owns it, and leaving a screen does not end it. Stop ends it, from the remote
 * or from the notification.
 */
object Casting {
    private var one: Caster? = null
    private val slides = HashMap<String, Slide>()
    private var fetchedAt = 0L

    /** The caster, listening for televisions connecting and going, with the slideshow player attached to it. */
    fun ready(context: Context, baseUrl: String, title: String? = null): Caster {
        val caster = one ?: Caster(context).also { one = it; it.watch() }
        ShowPlayer.attach(context, caster, baseUrl, title ?: ShowPlayer.title.ifEmpty { "Family Album" })
        return caster
    }

    /** A television's addresses last a few hours (the album's `CAST_LINK_MS`), so what was fetched is let go well before. */
    private fun fresh() {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - fetchedAt > 3 * 60 * 60 * 1000L) slides.clear()
        if (slides.isEmpty()) fetchedAt = now
    }

    /** Asks the album for these photos' television addresses, the ones not already held. Called off the main thread's time. */
    suspend fun fetch(api: AlbumApi, ids: List<String>) {
        fresh()
        val wanted = ids.filter { it !in slides }.take(Helpers.CAST_CHUNK)
        if (wanted.isEmpty()) return
        val got = withContext(Dispatchers.IO) { api.photoSlides(wanted, Caster.OWN_PAGE) }
        for (s in got) slides[s.id] = s
    }

    /** The photo at `at` of these, ready for a television, with its neighbours fetched too so Next is quick. */
    suspend fun slideFor(api: AlbumApi, ids: List<String>, at: Int): Slide? {
        val id = ids.getOrNull(at) ?: return null
        fresh()
        if (id !in slides) fetch(api, ids.subList((at - 10).coerceAtLeast(0), (at + Helpers.CAST_CHUNK - 10).coerceAtMost(ids.size)))
        return slides[id]
    }

    /** Those of these photos that are ready for a television, in this order. */
    fun known(ids: List<String>): List<Slide> = ids.mapNotNull { slides[it] }
}

/**
 * What is really happening on the television, in words: connected and showing the photo, still sending it, or not
 * getting through, with a way to try again. It never says a photo is showing before the television has said so.
 */
@Composable
internal fun TvStatusLine(tv: String, modifier: Modifier = Modifier) {
    val reached by ShowPlayer.onTv.collectAsState()
    val slide by ShowPlayer.current.collectAsState()
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(AlbumIcons.Tv, contentDescription = null, tint = if (reached == ShowPlayer.OnTv.FAILED) MaterialTheme.colorScheme.error else Good, modifier = Modifier.size(26.dp))
            Text(
                when {
                    slide == null -> "Connected to $tv"
                    reached == ShowPlayer.OnTv.SHOWING -> "Showing on $tv"
                    reached == ShowPlayer.OnTv.FAILED -> "Connected to $tv, but the photo is not showing"
                    else -> "Sending to $tv…"
                },
                color = if (reached == ShowPlayer.OnTv.FAILED) MaterialTheme.colorScheme.error else Good,
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f).announced(),
            )
        }
        if (slide != null && reached == ShowPlayer.OnTv.FAILED) {
            Hint("Casting sometimes drops a photo. Try again; if it still does not come, stop and choose the TV again.")
            Button(onClick = { ShowPlayer.again() }) { Text("Try again") }
        }
    }
}

/** The switch for the small map of where a photo was taken, in the corner of the television. Off unless turned on. */
@Composable
internal fun TvMapSwitch() {
    val map by ShowPlayer.map.collectAsState()
    SwitchRow("Map on the TV", if (map) "On: a small map shows where each photo was taken." else "Off. Turn on to show where each photo was taken.", map) { ShowPlayer.setMap(it) }
}

/** How long each photo stays up when they play by themselves, as a slider. */
@Composable
internal fun TvPaceSlider() {
    val seconds by ShowPlayer.seconds.collectAsState()
    var sliding by remember { mutableStateOf<Float?>(null) }
    val value = sliding ?: seconds.toFloat()
    val words = "${value.roundToInt()} seconds"
    Column {
        Text("Each photo stays for $words", style = MaterialTheme.typography.titleSmall)
        Slider(
            value = value.coerceIn(3f, 60f),
            onValueChange = { sliding = it },
            onValueChangeFinished = { sliding?.let { ShowPlayer.setSeconds(it.roundToInt()) }; sliding = null },
            valueRange = 3f..60f,
            steps = 56,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics { contentDescription = "How long each photo stays"; stateDescription = words },
        )
    }
}

/**
 * A "Cast" button for any list of photos (a search, an activity, somebody's page): it opens `CastPhotos` on the
 * photos listed when it is tapped. A trip or a collection has its own, fuller remote (`RemoteScreen`).
 */
@Composable
internal fun CastButton(api: AlbumApi, baseUrl: String, title: String, modifier: Modifier = Modifier.fillMaxWidth(), ids: () -> List<String>) {
    var casting by remember { mutableStateOf<List<String>?>(null) }
    OutlinedButton(modifier = modifier, onClick = { casting = ids() }) {
        ButtonIcon(AlbumIcons.Tv)
        Text("Cast")
    }
    casting?.let { list -> CastPhotos(api, baseUrl, title, list, onClose = { casting = null }) }
}

/**
 * These photos on a television: choose the TV, and the photo at `first` goes up. Next and Back move through the
 * rest, or they play by themselves. Closing this leaves the television on: the member can go on looking through
 * the album, and any photo they open goes up. Stop ends it.
 */
@Composable
internal fun CastPhotos(api: AlbumApi, baseUrl: String, title: String, ids: List<String>, first: Int = 0, onClose: () -> Unit) {
    val context = LocalContext.current
    val caster = remember { Casting.ready(context, baseUrl, title) }
    val screens by caster.screens.collectAsState()
    val connected by caster.connected.collectAsState()
    val castProblem by caster.problem.collectAsState()
    val playing by ShowPlayer.playing.collectAsState()
    val slide by ShowPlayer.current.collectAsState()
    val listed by ShowPlayer.shown.collectAsState()
    var problem by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var asked by remember { mutableIntStateOf(0) }

    // Looking for televisions only while this is open. One that is connected stays connected when it closes.
    DisposableEffect(caster) {
        caster.start()
        onDispose { caster.stop() }
    }

    // The album gives a television's addresses for a few dozen photos at a time. The ones around the photo that was
    // open are asked for first, so it can go up straight away; the rest follow.
    LaunchedEffect(ids, asked) {
        loading = true
        problem = null
        val start = first.coerceIn(0, (ids.size - 1).coerceAtLeast(0))
        val window = Helpers.castWindow(ids, start)
        var put = false
        try {
            for (chunk in Helpers.castChunks(window, ids.getOrNull(start))) {
                Casting.fetch(api, chunk)
                val inOrder = Casting.known(window)
                ShowPlayer.list(inOrder)
                // The photo Cast was tapped on goes up, whatever was on the television before.
                if (!put) (inOrder.firstOrNull { it.id == ids.getOrNull(start) } ?: inOrder.firstOrNull())?.let { ShowPlayer.show(it); put = true }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
        }
        loading = false
    }

    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            // A dialog is a window of its own, drawn under the status bar and the gesture bar on newer phones: what is on it
            // is kept clear of them here.
            Box(Modifier.fillMaxSize().safeDrawingPadding()) {
            Page("Show on a TV", onBack = onClose) {
                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    problem?.let { TryAgain(it) { asked++ } }
                    val tv = connected
                    if (!caster.available) {
                        Problem("This phone cannot cast: it needs Google Play services, which it does not have or which are out of date.")
                    } else if (tv == null) {
                        SectionTitle("Choose a TV")
                        castProblem?.let { Problem(it) }
                        if (screens.isEmpty()) {
                            Progress("Looking for TVs…")
                            Hint("The TV needs Chromecast or Google TV, to be switched on, and to be on the same Wi-Fi as this phone.")
                        }
                        for (screen in screens) {
                            Button(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), onClick = { caster.connect(screen.id) }) { ButtonIcon(AlbumIcons.Tv); Text(screen.name) }
                        }
                    } else {
                        TvStatusLine(tv)
                    }

                    val up = slide
                    if (up != null) {
                        val place = listed.indexOfFirst { it.id == up.id }
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(120.dp).clip(MaterialTheme.shapes.small).background(Pale)) {
                                if (up.thumb.isNotEmpty()) AlbumPicture(api, up.thumb, Modifier.fillMaxSize(), description = if (tv != null) "The photo for the TV" else "The first photo")
                            }
                            Column(Modifier.weight(1f)) {
                                Text(
                                    when {
                                        place >= 0 -> "${place + 1} of ${listed.size}"
                                        tv != null -> "For the TV"
                                        else -> "First up"
                                    },
                                    style = MaterialTheme.typography.titleSmall,
                                    modifier = Modifier.announced(),
                                )
                                (up.title ?: up.caption)?.let { Text((if (up.video != null) "Video: " else "") + it, maxLines = 3, overflow = TextOverflow.Ellipsis) }
                                listOfNotNull(up.day, up.place).joinToString(" · ").takeIf { it.isNotEmpty() }?.let { Hint(it) }
                            }
                        }
                        if (listed.size > 1) {
                            ButtonRow(
                                Modifier,
                                share(1f) { m -> OutlinedButton(modifier = m.heightIn(min = 56.dp), onClick = { ShowPlayer.step(-1) }) { ButtonIcon(AlbumIcons.ChevronLeft); Text("Back") } },
                                share(1f) { m -> Button(modifier = m.heightIn(min = 56.dp), onClick = { ShowPlayer.step(1) }) { Text("Next"); ButtonIcon(AlbumIcons.ChevronRight) } },
                            )
                            if (tv != null) {
                                OutlinedButton(onClick = { ShowPlayer.setPlaying(!playing) }) {
                                    ButtonIcon(if (playing) AlbumIcons.Pause else AlbumIcons.Play)
                                    Text(if (playing) "Pause" else "Play them one after another")
                                }
                            }
                            TvPaceSlider()
                        }
                    } else if (loading) {
                        Progress("Getting the photos ready…")
                    } else if (problem == null) {
                        Text("There is nothing here that a TV can show.")
                    }
                    if (Caster.OWN_PAGE) TvMapSwitch()
                    if (tv != null) {
                        Hint("The TV stays on when you go back. Open any photo in the album, from the timeline, a search or the map, and it goes up on the TV.")
                        OutlinedButton(onClick = { ShowPlayer.stopShow() }) { Text("Stop showing on the TV") }
                    }
                }
            }
        }
        }
    }
}
