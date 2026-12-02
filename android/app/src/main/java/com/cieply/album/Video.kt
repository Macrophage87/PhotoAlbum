package com.cieply.album

import android.content.Context
import android.content.Intent
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.clickable
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.semantics.Role
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.delay
import java.util.Locale
import androidx.compose.ui.draw.clip

/** The small sums the video player needs, kept apart from Android so they can be tested on their own. */
object Clips {
    /** The page YouTube plays a video on. The YouTube app, where it is installed, opens these itself. */
    fun youtubeLink(id: String): String = "https://www.youtube.com/watch?v=" + java.net.URLEncoder.encode(id, "UTF-8")

    /** A time in a clip as a clock shows it: "0:07", "12:30", or "1:02:03" for a long one. */
    fun clock(ms: Long): String {
        val all = (ms.coerceAtLeast(0) / 1000)
        val h = all / 3600
        val m = (all % 3600) / 60
        val s = all % 60
        return if (h > 0) String.format(Locale.ROOT, "%d:%02d:%02d", h, m, s) else String.format(Locale.ROOT, "%d:%02d", m, s)
    }

    /** How far along the clip is, from 0 to 1, for the seek bar; 0 while its length is not yet known. */
    fun fraction(position: Long, length: Long): Float = if (length <= 0) 0f else (position.toFloat() / length).coerceIn(0f, 1f)
}

/**
 * A video on the viewer's page, over its still. A clip the album keeps is streamed from the album with this phone's
 * sign-in and played here; one kept on YouTube gets a button that opens it there. `active` is whether its page is
 * the one showing: only that page holds a player, and the player is let go as soon as the page changes or the
 * viewer closes, so a clip never plays on out of sight.
 */
@Composable
internal fun ClipPlayer(api: AlbumApi, item: AlbumItem, active: Boolean, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val clip = item.clip
    val youtube = item.youtubeId
    Box(modifier, contentAlignment = Alignment.Center) {
        when {
            clip != null -> {
                if (active) PlayingClip(api, clip, Modifier.fillMaxSize())
            }
            youtube != null -> Button(
                modifier = Modifier,
                onClick = {
                    try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Clips.youtubeLink(youtube))))
                    } catch (e: Exception) {
                        // Neither YouTube nor a browser to open it with: nothing to do.
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Rust),
            ) {
                ButtonIcon(AlbumIcons.Play)
                Text("Play on YouTube")
            }
            // A clip the album is still making ready to play.
            else -> Text(
                "This video is not ready to play yet. Try again later, or open it on the website.",
                color = Color.White,
                modifier = Modifier.align(Alignment.BottomCenter).background(Color(0x99000000)).padding(8.dp),
            )
        }
    }
}

/**
 * The player itself. The picture is drawn by Media3's PlayerView with its own controls turned off, because those
 * would take every touch and the viewer could no longer be swiped to the next photo; the buttons and the seek bar
 * are drawn here instead, large enough to hit.
 */
@androidx.annotation.OptIn(UnstableApi::class)
@Composable
private fun PlayingClip(api: AlbumApi, path: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var player by remember { mutableStateOf<ExoPlayer?>(null) }
    var playing by remember { mutableStateOf(false) }
    var state by remember { mutableStateOf(Player.STATE_IDLE) }
    var problem by remember { mutableStateOf<String?>(null) }
    // Whether Play has been tapped for this video: until then only the still is drawn.
    var started by remember(api, path) { mutableStateOf(false) }
    var position by remember { mutableLongStateOf(0L) }
    var length by remember { mutableLongStateOf(0L) }
    // Where the seek bar is being dragged to, until it is let go.
    var seeking by remember { mutableStateOf<Float?>(null) }
    // The buttons and the seek bar step aside a few seconds into playing, so the clip has the whole page; a tap
    // brings them back. Not for anyone using TalkBack, who could not find them again by touch.
    var controls by remember { mutableStateOf(true) }
    var touched by remember { mutableIntStateOf(0) }
    val talking = remember { (context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager)?.isTouchExplorationEnabled == true }
    val dragging = seeking != null
    LaunchedEffect(playing, touched, dragging) {
        controls = true
        if (!playing || dragging || talking) return@LaunchedEffect
        delay(4_000)
        controls = false
    }

    DisposableEffect(api, path) {
        // Every request for the clip, and each range of it the player asks for as it plays, carries the sign-in.
        val http = DefaultHttpDataSource.Factory().setDefaultRequestProperties(api.authorization())
        val made = ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(context).setDataSourceFactory(http))
            .build()
        made.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                playing = isPlaying
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                state = playbackState
                if (playbackState == Player.STATE_READY) problem = null
            }

            override fun onPlayerError(error: PlaybackException) {
                problem = "This video would not play. Check the connection and try again, or open it on the website."
            }
        })
        // Told what to play, but nothing is fetched until Play is tapped: a video swiped past costs no data.
        made.setMediaItem(MediaItem.fromUri(api.address(path)))
        player = made
        // Put away or switched from, the clip stops where it is rather than playing on in the background.
        val pauser = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) made.pause() }
        lifecycle.addObserver(pauser)
        onDispose {
            lifecycle.removeObserver(pauser)
            player = null
            made.release()
        }
    }

    // The player says where it is only when asked, so the seek bar and the clock ask twice a second.
    LaunchedEffect(player) {
        val p = player ?: return@LaunchedEffect
        while (true) {
            position = p.currentPosition
            length = p.duration.takeIf { it > 0 } ?: 0L
            delay(500)
        }
    }

    Box(modifier) {
        // The player's surface is opaque black on top of the still, so it is only put there once Play has been tapped.
        if (started) {
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        useController = false
                        // Clear until the first frame comes, so the still stays in view while the clip starts.
                        setShutterBackgroundColor(android.graphics.Color.TRANSPARENT)
                    }
                },
                update = { view -> view.player = player },
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (!controls) {
            Box(
                Modifier.fillMaxSize().clickable(onClickLabel = "show the video's buttons", role = Role.Button) { touched++ }
                    .semantics { contentDescription = "Video playing. Show its Pause button" },
            )
        }
        if (controls) Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x99000000)).padding(horizontal = 12.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            problem?.let { Text(it, color = Color.White) }
            if (state == Player.STATE_BUFFERING && problem == null) Text("Loading the video…", color = Color.White)
            val shown = seeking?.let { (it * length).toLong() } ?: position
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    modifier = Modifier,
                    onClick = {
                        touched++
                        player?.let { p ->
                            when {
                                playing -> p.pause()
                                problem != null -> {
                                    // After a failure the player must be readied again before it can play.
                                    problem = null
                                    started = true
                                    p.prepare()
                                    p.play()
                                }
                                else -> {
                                    // The first Play is what starts fetching the video.
                                    started = true
                                    if (p.playbackState == Player.STATE_IDLE) p.prepare()
                                    if (p.playbackState == Player.STATE_ENDED) p.seekTo(0)
                                    p.play()
                                }
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Rust),
                ) {
                    ButtonIcon(if (playing) AlbumIcons.Pause else AlbumIcons.Play)
                    Text(if (playing) "Pause" else if (state == Player.STATE_ENDED) "Play again" else "Play")
                }
                Text("${Clips.clock(shown)} / ${Clips.clock(length)}", color = Color.White)
            }
            Slider(
                value = seeking ?: Clips.fraction(position, length),
                onValueChange = { seeking = it },
                onValueChangeFinished = {
                    val to = seeking
                    val p = player
                    if (to != null && p != null && length > 0) {
                        p.seekTo((to * length).toLong())
                        position = (to * length).toLong()
                    }
                    seeking = null
                },
                enabled = length > 0,
                modifier = Modifier.fillMaxWidth().semantics {
                    contentDescription = "Position in the video"
                    stateDescription = "${Clips.clock(shown)} of ${Clips.clock(length)}"
                },
            )
        }
    }
}
