package com.cieply.album

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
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
import androidx.compose.runtime.DisposableEffect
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
 * rest, or they play by themselves. Closing this ends it on the television too, as leaving a trip's remote does.
 */
@Composable
internal fun CastPhotos(api: AlbumApi, baseUrl: String, title: String, ids: List<String>, first: Int = 0, onClose: () -> Unit) {
    val context = LocalContext.current
    val caster = remember { Caster(context) }
    val screens by caster.screens.collectAsState()
    val connected by caster.connected.collectAsState()
    val castProblem by caster.problem.collectAsState()
    val playing by ShowPlayer.playing.collectAsState()
    val slide by ShowPlayer.current.collectAsState()
    val listed by ShowPlayer.shown.collectAsState()
    var problem by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var asked by remember { mutableIntStateOf(0) }

    DisposableEffect(caster) {
        caster.start()
        ShowPlayer.attach(context, caster, baseUrl, title)
        onDispose {
            ShowPlayer.end()
            caster.leave()
            caster.stop()
        }
    }

    // The album gives a television's addresses for a few dozen photos at a time. The ones around the photo that was
    // open are asked for first, so it can go up straight away; the rest follow.
    LaunchedEffect(ids, asked) {
        loading = true
        problem = null
        val start = first.coerceIn(0, (ids.size - 1).coerceAtLeast(0))
        val window = Helpers.castWindow(ids, start)
        val got = mutableMapOf<String, Slide>()
        try {
            for (chunk in Helpers.castChunks(window, ids.getOrNull(start))) {
                val slides = withContext(Dispatchers.IO) { api.photoSlides(chunk, Caster.OWN_PAGE) }
                for (s in slides) got[s.id] = s
                val inOrder = window.mapNotNull { got[it] }
                ShowPlayer.list(inOrder)
                if (ShowPlayer.current.value == null) (got[ids.getOrNull(start)] ?: inOrder.firstOrNull())?.let { ShowPlayer.show(it) }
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
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(AlbumIcons.Tv, contentDescription = null, tint = Good, modifier = Modifier.size(26.dp))
                            Text("Showing on $tv", color = Good, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f).announced())
                        }
                    }

                    val up = slide
                    if (up != null) {
                        val place = listed.indexOfFirst { it.id == up.id }
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(120.dp).clip(MaterialTheme.shapes.small).background(Pale)) {
                                if (up.thumb.isNotEmpty()) AlbumPicture(api, up.thumb, Modifier.fillMaxSize(), description = if (tv != null) "The photo on the TV" else "The first photo")
                            }
                            Column(Modifier.weight(1f)) {
                                Text(
                                    when {
                                        place >= 0 -> "${place + 1} of ${listed.size}"
                                        tv != null -> "On the TV"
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
                        }
                    } else if (loading) {
                        Progress("Getting the photos ready…")
                    } else if (problem == null) {
                        Text("There is nothing here that a TV can show.")
                    }
                    if (tv != null) {
                        OutlinedButton(onClick = { ShowPlayer.stopShow() }) { Text("Stop showing on the TV") }
                    }
                }
            }
        }
    }
}
