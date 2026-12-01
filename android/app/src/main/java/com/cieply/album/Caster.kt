package com.cieply.album

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.google.android.gms.cast.Cast
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.CastStatusCodes
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject

/** A television (or anything else that takes a cast) the phone can see on its Wi-Fi. */
data class CastScreen(val id: String, val name: String)

/** What the television says about its music: which of the songs it was given is on (-1 for none), and whether it is sounding. */
data class TvMusic(val index: Int, val playing: Boolean, val count: Int, val n: Long = 0)

/**
 * What the album's page on the television says is going on, which every connected phone hears: the slide that is up
 * (`id` null when none is yet), whether a phone is moving the slideshow on by itself, and which (`driver`).
 */
data class TvState(
    val id: String?,
    val title: String,
    val day: String,
    val place: String,
    val thumb: String,
    val url: String,
    val show: String,
    val playing: Boolean,
    val driver: String?,
    /** How many phones are connected to the television, this one included. */
    val phones: Int = 1,
    /** The slide whose picture is really on the screen, and the one whose picture would not come. */
    val shown: String? = null,
    val failed: String? = null,
    /** Whether this television's page says which picture is really up (`shown`); an older page does not. */
    val reports: Boolean = false,
    /** The television is in standby or showing another input, so nothing on it can be seen. */
    val away: Boolean = false,
    /** The page's own count of what it has said, so no two answers are ever equal (0 from an older page). */
    val n: Long = 0,
    /** Whether the page can fill the screen with a map; an older page cannot, and is never asked to. */
    val canMap: Boolean = false,
    /** The full-screen map: "off", "loading", "on" or "failed". */
    val map: String = "off",
    /** The number this phone put on the question this answers, or -1 when the page says none. */
    val seq: Long = -1,
    /**
     * The number the phone that asked for the map now up put on that question, or -1 from an older page. Each phone
     * counts its own, so `seq` may be another phone's; this one is the map's own.
     */
    val mapSeq: Long = -1,
)

/**
 * What the phone's map shows, for the television's to follow: its centre, its zoom on 256-pixel tiles (the phone's
 * map draws 512-pixel ones, so one more than the phone's own), and the box west, south, east, north it shows.
 */
data class TvMapView(val lat: Double, val lng: Double, val zoom: Double, val west: Double, val south: Double, val east: Double, val north: Double) {
    fun into(message: JSONObject) {
        message.put("lat", lat).put("lng", lng).put("zoom", zoom)
        if (listOf(west, south, east, north).all { it.isFinite() } && east > west) message.put("box", JSONArray(listOf(west, south, east, north)))
    }
}

/** How far connecting to a television has got, for the remote to say in words. */
sealed interface TvLink {
    /** No television, and none being connected to. */
    data object None : TvLink

    /** A television was chosen and is starting the album's page, which takes a few seconds. */
    data class Connecting(val name: String) : TvLink

    /** Connected. `count` is new each time it connects or reconnects, so a reconnect is never missed. */
    data class On(val name: String, val count: Int) : TvLink

    /** The connection dropped (the Wi-Fi blinked) and Google's casting library is getting it back. */
    data class Lost(val name: String) : TvLink
}

/**
 * Finds the televisions on the Wi-Fi, connects to one, and puts a picture on it. The television fetches the picture
 * itself from the address it is given; the phone only says which. Everything here is called on the main thread, as
 * Google's casting library requires.
 */
class Caster(context: Context) {
    private val app = context.applicationContext

    // Null on a phone without Google Play services, or where they are too old: there is then nothing to cast with.
    private val castContext: CastContext? = try {
        CastContext.getSharedInstance(app)
    } catch (e: Throwable) {
        null
    }
    private val router: MediaRouter? = if (castContext == null) null else MediaRouter.getInstance(app)
    private val selector = MediaRouteSelector.Builder()
        .addControlCategory(CastMediaControlIntent.categoryForCast(APP_ID))
        .build()

    val available: Boolean get() = castContext != null

    private val found = MutableStateFlow<List<CastScreen>>(emptyList())
    private val on = MutableStateFlow<String?>(null)
    private val wrong = MutableStateFlow<String?>(null)
    private val tune = MutableStateFlow<TvMusic?>(null)
    private val said = MutableStateFlow<TvState?>(null)
    private val linked = MutableStateFlow<TvLink>(TvLink.None)
    private var links = 0

    /** The screens that can be cast to now. */
    val screens: StateFlow<List<CastScreen>> get() = found

    /** The name of the screen being cast to, or null when there is none. It stays while touch is lost for a moment. */
    val connected: StateFlow<String?> get() = on

    /** Why connecting did not work, or why the television stopped, in words for the member. */
    val problem: StateFlow<String?> get() = wrong

    /** What the television last said about its music, or null when it has said nothing (or cannot play any). */
    val music: StateFlow<TvMusic?> get() = tune

    /** What the television last said is on it, or null when it has said nothing. */
    val tv: StateFlow<TvState?> get() = said

    /** How far connecting has got: connecting, connected, or lost touch for a moment. */
    val link: StateFlow<TvLink> get() = linked

    /** Called when the television says a clip has played to its end, with the slide's id. */
    var onClipEnded: ((String?) -> Unit)? = null

    /**
     * Called with every word from the television about what is on it, even one that reads like the last (`tv` would
     * not pass that on): the answer to a photo asked for twice must still be heard.
     */
    var onState: ((TvState) -> Unit)? = null

    /** Called when the television says an address has run out: "photo" with its id, or "music" with the song it was on. */
    var onStale: ((what: String, id: String?, index: Int) -> Unit)? = null

    /** Called when a photo could not even be sent to the television, with its id. */
    var onNotSent: ((String) -> Unit)? = null

    private var session: CastSession? = null

    /** A number on each thing asked of the television, which it says back. */
    private var seq = 0L

    /** This phone asked the cast to end, so its ending is no surprise to report. */
    private var ending = false

    /** The name of the television being connected to, for the words while it starts. */
    private var choosing: String? = null

    private fun refresh() {
        val routes = router?.routes ?: emptyList()
        found.value = routes.filter { it.isEnabled && !it.isDefault && it.matchesSelector(selector) }.map { CastScreen(it.id, it.name) }
    }

    private val routes = object : MediaRouter.Callback() {
        override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()
        override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()
        override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()
    }

    private fun began(s: CastSession) {
        session = s
        wrong.value = null
        ending = false
        val name = s.castDevice?.friendlyName ?: choosing ?: "the TV"
        choosing = null
        if (OWN_PAGE) {
            try {
                s.setMessageReceivedCallbacks(NAMESPACE, Cast.MessageReceivedCallback { _, _, message -> heard(message) })
            } catch (e: Exception) {
                // Then the remote is not told what is playing; the television still does as it is asked.
            }
        }
        // Another phone may have a slideshow up already: ask before putting anything on the screen.
        say(JSONObject().put("type", "hello"))
        on.value = name
        linked.value = TvLink.On(name, ++links)
    }

    private fun heard(message: String) {
        try {
            val o = JSONObject(message)
            when (o.optString("type")) {
                "music" -> tune.value = TvMusic(o.optInt("index", -1), o.optBoolean("playing", false), o.optInt("count", 0), o.optLong("n", 0))
                "state" -> said.value = TvState(
                    id = if (o.isNull("id")) null else o.optString("id").ifBlank { null },
                    title = o.optString("title"),
                    day = o.optString("day"),
                    place = o.optString("place"),
                    thumb = o.optString("thumb"),
                    url = o.optString("url"),
                    show = o.optString("show"),
                    playing = o.optBoolean("playing", false),
                    driver = if (o.isNull("driver")) null else o.optString("driver").ifBlank { null },
                    phones = o.optInt("phones", 1),
                    shown = if (o.isNull("shown")) null else o.optString("shown").ifBlank { null },
                    failed = if (o.isNull("failed")) null else o.optString("failed").ifBlank { null },
                    reports = o.has("shown"),
                    away = o.optBoolean("away", false),
                    n = o.optLong("n", 0),
                    canMap = o.optJSONArray("can")?.let { can -> (0 until can.length()).any { can.optString(it) == "map" } } ?: false,
                    map = o.optString("map", "off").ifBlank { "off" },
                    seq = if (o.isNull("seq")) -1L else o.optLong("seq", -1L),
                    mapSeq = if (!o.has("mapSeq") || o.isNull("mapSeq")) -1L else o.optLong("mapSeq", -1L),
                ).also { onState?.invoke(it) }
                "clipEnded" -> onClipEnded?.invoke(if (o.isNull("id")) null else o.optString("id"))
                "stale" -> onStale?.invoke(o.optString("what"), if (o.isNull("id")) null else o.optString("id").ifBlank { null }, o.optInt("index", 0))
            }
        } catch (e: Exception) {
            // Not something the album's page says; nothing to do with it.
        }
    }

    /**
     * Says something to the album's page on the television, numbered so its answer can be told from the last.
     * Nothing happens when there is no such page or no television; `notSent` is called when it could not be sent.
     */
    private fun say(message: JSONObject, notSent: (() -> Unit)? = null): Long {
        if (!OWN_PAGE) return -1
        val s = session
        if (s == null) {
            notSent?.invoke()
            return -1
        }
        val number = ++seq
        try {
            message.put("seq", number)
            s.sendMessage(NAMESPACE, message.toString()).setResultCallback { status -> if (!status.isSuccess) notSent?.invoke() }
        } catch (e: Exception) {
            // The television has gone; the session's own listener says so.
            notSent?.invoke()
        }
        return number
    }

    private fun over(message: String?) {
        session = null
        choosing = null
        on.value = null
        tune.value = null
        said.value = null
        linked.value = TvLink.None
        if (message != null) wrong.value = message
    }

    /** Why the television did not start the album's page, in words, with Google's code for whoever looks after the album. */
    private fun startProblem(error: Int): String? = TvWords.startProblem(
        error,
        when (error) {
            CastStatusCodes.CANCELED -> TvWords.StartFailure.CANCELLED
            CastStatusCodes.APPLICATION_NOT_FOUND, CastStatusCodes.APPLICATION_NOT_RUNNING, CastStatusCodes.NOT_ALLOWED, CastStatusCodes.AUTHENTICATION_FAILED -> TvWords.StartFailure.NO_APP
            CastStatusCodes.TIMEOUT, CastStatusCodes.NETWORK_ERROR -> TvWords.StartFailure.SLOW
            else -> TvWords.StartFailure.OTHER
        },
    )

    private val sessions = object : SessionManagerListener<CastSession> {
        override fun onSessionStarting(s: CastSession) {
            linked.value = TvLink.Connecting(s.castDevice?.friendlyName ?: choosing ?: "the TV")
        }
        override fun onSessionStarted(s: CastSession, sessionId: String) = began(s)
        override fun onSessionStartFailed(s: CastSession, error: Int) {
            // The code is what Google's Cast console and its documents go by: kept in the phone's log for whoever looks after the album.
            android.util.Log.w("Caster", "The TV did not start the album's page: cast status $error")
            over(startProblem(error))
        }
        override fun onSessionEnding(s: CastSession) {}
        // Ended without this phone asking: the television was switched off, something else was cast to it, or its page closed.
        override fun onSessionEnded(s: CastSession, error: Int) {
            val surprise = !ending
            ending = false
            over(if (surprise) TvWords.ENDED else null)
        }
        override fun onSessionResuming(s: CastSession, sessionId: String) {
            linked.value = TvLink.Lost(on.value ?: s.castDevice?.friendlyName ?: "the TV")
        }
        override fun onSessionResumed(s: CastSession, wasSuspended: Boolean) = began(s)
        override fun onSessionResumeFailed(s: CastSession, error: Int) = over(TvWords.LOST_FOR_GOOD)
        override fun onSessionSuspended(s: CastSession, reason: Int) {
            linked.value = TvLink.Lost(on.value ?: "the TV")
        }
    }

    private var watching = false

    /**
     * Listens for a television connecting or going, for as long as the app runs: a cast goes on while the member
     * looks through the album, so no one screen owns it. A cast begun earlier and still going is picked up where it is.
     */
    fun watch() {
        val context = castContext ?: return
        if (watching) return
        watching = true
        context.sessionManager.addSessionManagerListener(sessions, CastSession::class.java)
        context.sessionManager.currentCastSession?.takeIf { it.isConnected }?.let { began(it) }
    }

    /**
     * Starts looking for screens. Looking uses the Wi-Fi and the battery, so it is stopped when the screen that lists
     * them is left. While that screen is up it looks actively, as Google's own chooser does: a passive look can take
     * much longer to find a television, or miss it.
     */
    fun start() {
        if (castContext == null) return
        watch()
        router?.addCallback(selector, routes, MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY or MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN)
        refresh()
    }

    /** Stops looking for screens. A television that is connected stays connected. */
    fun stop() {
        router?.removeCallback(routes)
    }

    /** Looks for screens afresh, when none has turned up. */
    fun lookAgain() {
        stop()
        start()
    }

    /**
     * Whether the phone is on Wi-Fi (or a cable), where televisions are found. On mobile data alone none ever is.
     * A phone that cannot say is taken to be on it.
     */
    fun onWifi(): Boolean = try {
        val network = app.getSystemService(ConnectivityManager::class.java)
        val now = network?.getNetworkCapabilities(network.activeNetwork)
        now == null || now.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || now.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    } catch (e: RuntimeException) {
        true
    }

    fun connect(id: String) {
        val route = router?.routes?.firstOrNull { it.id == id }
        if (route == null) {
            wrong.value = "That TV is no longer there. Check it is on."
            return
        }
        wrong.value = null
        choosing = route.name
        linked.value = TvLink.Connecting(route.name)
        router?.selectRoute(route)
    }

    /** Ends the cast: the television goes back to what it shows when idle, whoever else is connected. */
    fun disconnect() {
        ending = true
        castContext?.sessionManager?.endCurrentSession(true)
        over(null)
    }

    /**
     * This phone puts the remote down. The television stops too, unless another phone is still connected to it, in
     * which case the slideshow is theirs to carry on with.
     */
    fun leave() {
        val others = (said.value?.phones ?: 1) > 1
        ending = true
        castContext?.sessionManager?.endCurrentSession(!others)
        over(null)
    }

    /** How many phones the television says are connected to it, this one included. */
    val phones: Int get() = said.value?.phones ?: 1

    /**
     * Puts one slide on the screen. Its picture (and clip) are signed addresses on the album at `base`, which the
     * television fetches itself; the album's own page is given the paths alone, since it only fetches from the album
     * it came from. `card` is the day to announce first, `next` the picture likely to follow (fetched ahead), and
     * `seconds` how long this one will stay.
     */
    fun show(base: String, slide: Slide, card: String?, showTitle: String, next: String?, seconds: Int, map: Boolean = false) {
        if (OWN_PAGE) {
            val message = JSONObject()
                .put("type", "photo")
                .put("url", slide.cast)
                .put("id", slide.id)
                .put("title", slide.title ?: slide.caption ?: "")
                .put("day", slide.day ?: "")
                .put("place", slide.place ?: "")
                .put("people", JSONArray(slide.people))
                .put("show", showTitle)
                .put("thumb", slide.thumb)
                .put("seconds", seconds)
            if (map && slide.lat != null && slide.lng != null) message.put("lat", slide.lat).put("lng", slide.lng)
            if (card != null) message.put("card", card)
            if (next != null) message.put("next", next)
            if (slide.video != null) message.put("video", slide.video)
            say(message) { onNotSent?.invoke(slide.id) }
            return
        }
        val client = session?.remoteMediaClient ?: return
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_PHOTO)
        (slide.title ?: slide.caption)?.let { metadata.putString(MediaMetadata.KEY_TITLE, it) }
        slide.place?.let { metadata.putString(MediaMetadata.KEY_LOCATION_NAME, it) }
        val info = MediaInfo.Builder(base + slide.cast)
            .setStreamType(MediaInfo.STREAM_TYPE_NONE)
            .setContentType("image/jpeg")
            .setMetadata(metadata)
            .build()
        client.load(MediaLoadRequestData.Builder().setMediaInfo(info).build())
    }

    /** Tells the television, and through it the other phones, that this phone is (or has stopped) moving the slideshow on. */
    fun playing(on: Boolean, seconds: Int, from: String) {
        say(JSONObject().put("type", "playing").put("on", on).put("seconds", seconds).put("from", from))
    }

    /**
     * Has the television play these songs (their signed addresses), one after another and round again, from `start`.
     * None stops the music. `keep` is the same songs with fresh addresses: the one playing is not started over.
     */
    fun playMusic(paths: List<String>, start: Int = 0, keep: Boolean = false) {
        val message = JSONObject().put("type", "music").put("songs", JSONArray(paths))
        if (start > 0) message.put("start", start)
        if (keep) message.put("keep", true)
        say(message)
    }

    fun pauseMusic() {
        say(JSONObject().put("type", "musicPause"))
    }

    fun resumeMusic() {
        say(JSONObject().put("type", "musicPlay"))
    }

    fun nextSong() {
        say(JSONObject().put("type", "musicNext"))
    }

    /**
     * Fills the television's screen with a map, fetched from `data` (an address the album signed), at the view the
     * phone shows. Gives back the number put on the question, which the television's answer carries, or -1 when it
     * could not be sent.
     */
    fun showMap(data: String, title: String, view: TvMapView?, notSent: () -> Unit): Long {
        val message = JSONObject().put("type", "map").put("data", data).put("title", title)
        view?.into(message)
        return say(message, notSent)
    }

    /** The map on the phone has moved: the television follows. Not answered. */
    fun moveMap(view: TvMapView) {
        val message = JSONObject().put("type", "mapView")
        view.into(message)
        say(message)
    }

    /** Back to the photos on the television. */
    fun hideMap(): Long = say(JSONObject().put("type", "mapOff"))

    companion object {
        /** Whether this build casts to the album's own page, which can play music, or to Google's built-in player, which cannot. */
        val OWN_PAGE: Boolean = BuildConfig.CAST_APP_ID.isNotBlank()

        val APP_ID: String = BuildConfig.CAST_APP_ID.ifBlank { CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID }

        /** The channel the phone and the album's page talk on; the same name is in the website's `lib/cast/receiver-page`. */
        const val NAMESPACE = "urn:x-cast:com.cieply.album"
    }
}
