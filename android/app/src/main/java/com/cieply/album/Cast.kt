package com.cieply.album

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.material3.Slider
import androidx.compose.runtime.DisposableEffect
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/**
 * The one cast the app has. It goes on while the member looks through the album, so that any photo they open can
 * go up on the television: no screen owns it, and leaving a screen does not end it. Stop ends it, from the remote,
 * from the bar along the top of the main screens, or from the notification.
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

    /**
     * A television's addresses last an hour (the album's `CAST_LINK_MS`), so what was fetched is let go well before;
     * the slideshow renews the ones it is about to send by itself (see `ShowPlayer`).
     */
    private fun fresh() {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - fetchedAt > 30 * 60 * 1000L) slides.clear()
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

    /** Fresh addresses fetched by the slideshow itself, kept for the next time these photos are asked for. */
    fun remember(fresh: Collection<Slide>) {
        for (s in fresh) if (s.id in slides) slides[s.id] = s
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
 * What is really happening on the television, in words: connected and showing the photo, still sending it, not
 * getting through (with a way to try again), out of touch for a moment, or switched off. It never says a photo is
 * showing before the television has said so, and a screen reader hears each change.
 */
@Composable
internal fun TvStatusLine(tv: String, modifier: Modifier = Modifier) {
    val reached by ShowPlayer.onTv.collectAsState()
    val slide by ShowPlayer.current.collectAsState()
    val link by ShowPlayer.link.collectAsState()
    val away by ShowPlayer.away.collectAsState()
    val lost = link is TvLink.Lost
    val bad = lost || away || slide != null && reached == ShowPlayer.OnTv.FAILED
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(if (bad) AlbumIcons.Warning else AlbumIcons.Tv, contentDescription = null, tint = if (bad) MaterialTheme.colorScheme.error else Good, modifier = Modifier.size(26.dp))
            Text(
                when {
                    lost -> "Lost touch with $tv. Trying again…"
                    away -> "$tv is switched off or showing something else. Turn it on, or choose the TV's own input for the Chromecast."
                    slide == null -> "Connected to $tv"
                    reached == ShowPlayer.OnTv.SHOWING -> "Showing on $tv"
                    reached == ShowPlayer.OnTv.FAILED -> "Connected to $tv, but the photo is not showing"
                    else -> "Sending to $tv…"
                },
                color = if (bad) MaterialTheme.colorScheme.error else Good,
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f).announced(),
            )
        }
        if (!lost && slide != null && reached == ShowPlayer.OnTv.FAILED) {
            Hint("Casting sometimes drops a photo. Try again; if it still does not come, stop and choose the TV again.")
            Button(onClick = { ShowPlayer.again() }) { Text("Try again") }
        }
    }
}

/**
 * Choosing a television: the ones found, what is happening while one starts the album, and what to do when none
 * turns up or the phone is not on Wi-Fi. A screen reader is told as televisions are found.
 */
@Composable
internal fun TvChooser(caster: Caster) {
    val screens by caster.screens.collectAsState()
    val castProblem by caster.problem.collectAsState()
    val link by caster.link.collectAsState()
    var looked by remember { mutableIntStateOf(0) }
    var waited by remember { mutableStateOf(false) }
    var wifi by remember { mutableStateOf(true) }
    // Nothing after a quarter of a minute is worth a word on what to check; the phone's network is looked at again then.
    LaunchedEffect(looked) {
        waited = false
        wifi = caster.onWifi()
        delay(15_000)
        wifi = caster.onWifi()
        waited = true
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SectionTitle("Choose a TV")
        castProblem?.let { Problem(it) }
        val connecting = link as? TvLink.Connecting
        if (connecting != null) Progress("Connecting to ${connecting.name}… This takes a few seconds.")
        if (!wifi) Problem("This phone is not on Wi-Fi. TVs are found only on Wi-Fi: connect this phone to the same Wi-Fi as the TV, then tap Look again.")
        if (screens.isEmpty()) {
            if (!waited) {
                Progress(TvWords.found(0))
                Hint("The TV needs Chromecast or Google TV, to be switched on, and to be on the same Wi-Fi as this phone.")
            } else {
                Column(Modifier.announced(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("No TV found yet. Check that:", style = MaterialTheme.typography.titleSmall)
                    TvWords.NONE_FOUND.forEachIndexed { i, step -> Text("${i + 1}. $step") }
                }
            }
        } else if (connecting == null) {
            Text(TvWords.found(screens.size), modifier = Modifier.announced())
        }
        for (screen in screens) {
            Button(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), onClick = { caster.connect(screen.id) }) { ButtonIcon(AlbumIcons.Tv); Text(screen.name) }
        }
        if (waited && screens.isEmpty() || !wifi) {
            OutlinedButton(onClick = { caster.lookAgain(); looked++ }) { ButtonIcon(AlbumIcons.Search); Text("Look again") }
        }
    }
}

/** The switch for the small map of where a photo was taken, in the corner of the television. Off unless turned on. */
@Composable
internal fun TvMapSwitch() {
    val map by ShowPlayer.map.collectAsState()
    SwitchRow("Map on the TV", if (map) "On: a small map shows where each photo was taken." else "Off. Turn on to show where each photo was taken.", map) { ShowPlayer.setMap(it) }
}

/**
 * On a map, while a television is connected whose page can show one: puts this map on the whole of the TV's screen,
 * following this one as it moves, and takes it off again. Each step is said in words, and to a screen reader.
 * `view` is what the phone's map shows now, or null before it has drawn.
 */
@Composable
internal fun TvMapPanel(of: MapOf, title: String, view: () -> TvMapView?) {
    val link by ShowPlayer.link.collectAsState()
    val can by ShowPlayer.canMap.collectAsState()
    val state by ShowPlayer.tvMap.collectAsState()
    val tv by ShowPlayer.tv.collectAsState()
    if (link !is TvLink.On || !can) return
    TvMapPanel(tv ?: "the TV", state, onShow = { ShowPlayer.showMap(of, title, view()) }, onBack = { ShowPlayer.hideMap() })
}

/** The panel above, for one state of the map on the TV `name`: drawn by itself in the screenshots. */
@Composable
internal fun TvMapPanel(name: String, state: ShowPlayer.TvMap, onShow: () -> Unit, onBack: () -> Unit) {
    val back: @Composable (Modifier) -> Unit = { m -> OutlinedButton(modifier = m, onClick = onBack) { Text("Back to photos on the TV") } }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when (state) {
            ShowPlayer.TvMap.OFF -> Button(onClick = onShow) { ButtonIcon(AlbumIcons.Tv); Text("Show this map on the TV") }
            ShowPlayer.TvMap.SENDING -> {
                Progress("Putting the map on $name…")
                back(Modifier.fillMaxWidth())
            }
            ShowPlayer.TvMap.SHOWING -> {
                Said("The map is on $name. It moves when you move this map. Tap a pin to show that photo on the TV.")
                back(Modifier.fillMaxWidth())
            }
            ShowPlayer.TvMap.FAILED -> {
                Problem("The map did not reach $name. Check the TV is on and connected to the internet.")
                ButtonRow(
                    Modifier,
                    share(1f) { m -> Button(modifier = m, onClick = onShow) { Text("Try again") } },
                    share(1f) { m -> back(m) },
                )
            }
        }
    }
}

/** How long each photo stays up when they play by themselves, as a slider. Never quicker than a TV can keep up with. */
@Composable
internal fun TvPaceSlider() {
    val seconds by ShowPlayer.seconds.collectAsState()
    var sliding by remember { mutableStateOf<Float?>(null) }
    val value = sliding ?: seconds.toFloat()
    val words = "${value.roundToInt()} seconds"
    val quickest = TvWords.QUICKEST.toFloat()
    val slowest = TvWords.SLOWEST.toFloat()
    Column {
        Text("Each photo stays for $words", style = MaterialTheme.typography.titleSmall)
        Slider(
            value = value.coerceIn(quickest, slowest),
            onValueChange = { sliding = it },
            onValueChangeFinished = { sliding?.let { ShowPlayer.setSeconds(it.roundToInt()) }; sliding = null },
            valueRange = quickest..slowest,
            steps = TvWords.SLOWEST - TvWords.QUICKEST - 1,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics { contentDescription = "How long each photo stays"; stateDescription = words },
        )
    }
}

/** Previous, Play or Pause, and Next: the same three buttons, with the same words, on every remote. */
@Composable
internal fun TvTransport(modifier: Modifier = Modifier) {
    val playing by ShowPlayer.playing.collectAsState()
    val elsewhere by ShowPlayer.elsewhere.collectAsState()
    val on = playing || elsewhere
    val tight = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
    ButtonRow(
        modifier,
        share(1f) { m -> OutlinedButton(modifier = m.heightIn(min = 64.dp), contentPadding = tight, onClick = { ShowPlayer.step(-1) }) { Icon(AlbumIcons.Previous, contentDescription = null); Spacer(Modifier.width(4.dp)); Text("Previous") } },
        share(1f) { m ->
            Button(modifier = m.heightIn(min = 64.dp), contentPadding = tight, onClick = { ShowPlayer.setPlaying(!on) }) {
                Icon(if (on) AlbumIcons.Pause else AlbumIcons.Play, contentDescription = null)
                Spacer(Modifier.width(4.dp))
                Text(if (on) "Pause" else "Play")
            }
        },
        share(1f) { m -> OutlinedButton(modifier = m.heightIn(min = 64.dp), contentPadding = tight, onClick = { ShowPlayer.step(1) }) { Text("Next"); Spacer(Modifier.width(4.dp)); Icon(AlbumIcons.Next, contentDescription = null) } },
    )
}

/** One line under the remote's buttons on what Play does or is doing. */
@Composable
internal fun TvPlayNote(connected: Boolean) {
    val playing by ShowPlayer.playing.collectAsState()
    val elsewhere by ShowPlayer.elsewhere.collectAsState()
    val seconds by ShowPlayer.seconds.collectAsState()
    Hint(
        when {
            elsewhere && !playing -> "Another phone is playing this slideshow. Pause stops it; Previous and Next still work."
            playing && !connected -> "Will play once a TV is chosen: a new photo every $seconds seconds."
            playing -> "Playing by itself: a new photo every $seconds seconds. It keeps going with the app closed."
            else -> "Play moves on by itself every $seconds seconds."
        },
    )
}

/**
 * Stop: the television goes back to what it shows when idle. With another phone connected to the same television,
 * the member is asked whether to stop it for everyone or only put this phone's remote down.
 */
@Composable
internal fun TvStopButton(modifier: Modifier = Modifier.fillMaxWidth(), words: String = "Stop showing on the TV") {
    var asking by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier.semantics { contentDescription = "Stop showing on the TV" }, onClick = { if (ShowPlayer.phones > 1) asking = true else ShowPlayer.stopShow() }) {
        ButtonIcon(AlbumIcons.Close)
        Text(words)
    }
    if (asking) {
        AlertDialog(
            onDismissRequest = { asking = false },
            title = { Text("Stop the TV for everyone?") },
            text = { Text("Another phone is connected to this TV too. You can stop the slideshow for everyone, or just put this phone's remote down and leave the TV to them.") },
            confirmButton = { Button(onClick = { asking = false; ShowPlayer.stopShow() }) { Text("Stop for everyone") } },
            dismissButton = { OutlinedButton(onClick = { asking = false; ShowPlayer.leaveShow() }) { Text("Just this phone") } },
        )
    }
}

/**
 * Along the top of the main screens while the album is on a television: which one, the way back to its remote, and
 * Stop, so turning it off is always one tap away. Nothing at all when no television is connected.
 */
@Composable
internal fun TvBar() {
    val tv by ShowPlayer.tv.collectAsState()
    val name = tv ?: return
    val remote: @Composable (Modifier) -> Unit = { m -> OutlinedButton(modifier = m, onClick = { ShowPlayer.openRemote() }) { Text("TV remote") } }
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, contentColor = MaterialTheme.colorScheme.onSecondaryContainer) {
        val words: @Composable (Modifier) -> Unit = { m ->
            Row(m, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(AlbumIcons.Tv, contentDescription = null, modifier = Modifier.size(24.dp))
                Text("Showing on $name", style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
        }
        if (bigText()) {
            Column(Modifier.fillMaxWidth().padding(horizontal = ScreenEdge, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                words(Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    remote(Modifier.weight(1f))
                    TvStopButton(Modifier.weight(1f), "Stop")
                }
            }
        } else {
            Row(Modifier.fillMaxWidth().padding(horizontal = ScreenEdge, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                words(Modifier.weight(1f))
                remote(Modifier)
                TvStopButton(Modifier, "Stop")
            }
        }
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
 * These photos on a television: choose the TV, and the photo at `first` goes up. Next and Previous move through the
 * rest, or they play by themselves. Closing this leaves the television on: the member can go on looking through
 * the album, and any photo they open goes up. Stop ends it. `putUp` false opens it as the remote for photos already
 * on the television (from the bar or the notification): nothing is put up or taken off just by opening it.
 */
@Composable
internal fun CastPhotos(api: AlbumApi, baseUrl: String, title: String, ids: List<String>, first: Int = 0, putUp: Boolean = true, onClose: () -> Unit) {
    val context = LocalContext.current
    val caster = remember { Casting.ready(context, baseUrl, title) }
    val connected by caster.connected.collectAsState()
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
        // The remote for what is already on: its list and its photo are the slideshow's own, left as they are.
        if (!putUp) {
            loading = false
            return@LaunchedEffect
        }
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
                // The photo Cast was tapped on goes up, whatever was on the television before (see `ShowPlayer.heard`).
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
                        TvChooser(caster)
                    } else {
                        TvStatusLine(tv)
                        TvStopButton()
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
                                )
                                (up.title ?: up.caption)?.let { Text((if (up.video != null) "Video: " else "") + it, maxLines = 3, overflow = TextOverflow.Ellipsis) }
                                listOfNotNull(up.day, up.place).joinToString(" · ").takeIf { it.isNotEmpty() }?.let { Hint(it) }
                            }
                        }
                        if (listed.size > 1) {
                            TvTransport()
                            TvPlayNote(tv != null)
                            TvPaceSlider()
                        }
                    } else if (loading) {
                        Progress("Getting the photos ready…")
                    } else if (problem == null) {
                        Text("There is nothing here that a TV can show.")
                    }
                    if (Caster.OWN_PAGE) TvMapSwitch()
                    if (tv != null) {
                        Hint("The TV stays on when you go back. Open any photo in the album, from the timeline, a search or the map, and it goes up on the TV. To stop it later, tap Stop in the bar along the top of the app, or in the notification.")
                    }
                }
            }
        }
        }
    }
}
