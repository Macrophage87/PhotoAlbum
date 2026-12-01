package com.cieply.album

import android.content.Context
import android.os.PowerManager
import android.os.SystemClock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The slideshow that is on the television: which photo, whether it is playing by itself, how fast, and in what
 * order. It lives outside any screen so that it keeps going when the app is in the background or the phone's
 * screen is off: the remote screen draws it, the notification (see `ShowService`) drives it too, and neither owns
 * it. Everything here is called on the main thread, as the casting library requires.
 */
object ShowPlayer {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val now = MutableStateFlow<Slide?>(null)
    private val going = MutableStateFlow(false)
    private val pace = MutableStateFlow(10)
    private val mixed = MutableStateFlow(false)
    private val listed = MutableStateFlow<List<Slide>>(emptyList())
    private val tunes = MutableStateFlow<List<Song>>(emptyList())
    private val other = MutableStateFlow(false)
    private val linked = MutableStateFlow<TvLink>(TvLink.None)
    private val named = MutableStateFlow<String?>(null)
    private val dark = MutableStateFlow(false)

    /** What is on the television, or will be once one is chosen. */
    val current: StateFlow<Slide?> get() = now

    /** Whether it is moving on by itself. */
    val playing: StateFlow<Boolean> get() = going

    /** Seconds each photo stays up while playing. */
    val seconds: StateFlow<Int> get() = pace

    /** Whether Next goes through the photos in a mixed-up order rather than the order they are listed in. */
    val shuffle: StateFlow<Boolean> get() = mixed

    /** The photos Next and Back move through, in the order they are listed. */
    val shown: StateFlow<List<Slide>> get() = listed

    /** Whether another phone is moving this television's slideshow on by itself. */
    val elsewhere: StateFlow<Boolean> get() = other

    /** The songs the television has been asked to play under the photos, in the order it plays them. */
    val songs: StateFlow<List<Song>> get() = tunes

    /** How far the connection to the television has got, for the remote to say in words. */
    val link: StateFlow<TvLink> get() = linked

    /** The name of the television the album is on (or is getting back in touch with), or null when there is none. */
    val tv: StateFlow<String?> get() = named

    /** The television says it is in standby or showing another input. */
    val away: StateFlow<Boolean> get() = dark

    /** Set when the remote is asked for from outside it (the notification, the bar on the main screens); the app opens it. */
    val opened = MutableStateFlow(false)

    /** Opens the remote for whatever is on the television. */
    fun openRemote() {
        opened.value = true
    }

    /**
     * The trip or collection whose remote put this slideshow up, as it was opened (nothing narrowed), so the remote
     * can be opened on it again; null when it came from elsewhere (a photo, a search), when the remote for photos is.
     */
    var from: Show? = null
        private set

    var title: String = ""
        private set

    /** How far the photo has really got: asked for, on the screen, or not coming. */
    enum class OnTv { SENDING, SHOWING, FAILED }

    private val reached = MutableStateFlow(OnTv.SENDING)
    private val mapped = MutableStateFlow(false)

    /** Whether the television has the current photo up. It is `SHOWING` only once the television has said so. */
    val onTv: StateFlow<OnTv> get() = reached

    /** Whether the television draws a small map of where each photo was taken. Off unless the member turns it on. */
    val map: StateFlow<Boolean> get() = mapped

    private var confirming: Job? = null

    /** How far a map put on the whole of the television's screen has got (see `showMap`). */
    enum class TvMap { OFF, SENDING, SHOWING, FAILED }

    private val atlas = MutableStateFlow(TvMap.OFF)
    private val mapsToo = MutableStateFlow(false)

    /** The map on the whole of the television's screen: asked for, up (the television has said so), or not coming. */
    val tvMap: StateFlow<TvMap> get() = atlas

    /** Whether the television's page can show a map on its whole screen. An older page cannot, and is never asked to. */
    val canMap: StateFlow<Boolean> get() = mapsToo

    private var mapWhich: MapOf? = null
    private var mapAddress: String? = null
    private var mapTitle = ""
    private var mapView: TvMapView? = null
    private var mapSeq = -1L
    private var mapping: Job? = null
    private var mapRenewedAt = 0L

    /**
     * Fills the television's screen with this map, at the view the phone shows, and has it follow the phone's map
     * from then on (see `moveMap`). A slideshow playing by itself is paused, so the map is not swapped for a photo.
     * The television is given an address the album signs for this member and this map, as it is for a photo.
     */
    fun showMap(of: MapOf, title: String, view: TvMapView?) {
        val tv = caster ?: return
        if (linked.value !is TvLink.On || !mapsToo.value) return
        if (going.value) setPlaying(false)
        // A photo still being asked for again would put itself over the map.
        confirming?.cancel()
        if (mapWhich != of) mapAddress = null
        mapWhich = of
        mapTitle = title
        if (view != null) mapView = view
        atlas.value = TvMap.SENDING
        // Nothing the television says counts as an answer until this map has been sent to it.
        mapSeq = Long.MAX_VALUE
        mapping?.cancel()
        mapping = scope.launch {
            val address = mapAddress?.takeUnless { TvWords.renewDue(it, System.currentTimeMillis()) } ?: try {
                val api = album() ?: throw AlbumException("Not signed in.")
                withContext(Dispatchers.IO) { api.castMapAddress(of) }.also { mapAddress = it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                atlas.value = TvMap.FAILED
                return@launch
            }
            // Casting loses a message now and then: asked once more before the member is told it did not come.
            repeat(2) {
                if (atlas.value != TvMap.SENDING || linked.value !is TvLink.On) return@launch
                mapSeq = tv.showMap(address, mapTitle, mapView) { if (atlas.value == TvMap.SENDING) atlas.value = TvMap.FAILED }
                delay(CONFIRM_MS)
            }
            if (atlas.value == TvMap.SENDING) atlas.value = TvMap.FAILED
        }
    }

    /**
     * The phone's map has moved: the television's follows, while it is showing one. The map screen sends this a few
     * times a second at most while a finger is on the map, and once more when it comes to rest.
     */
    fun moveMap(view: TvMapView) {
        mapView = view
        if (atlas.value == TvMap.SENDING || atlas.value == TvMap.SHOWING) caster?.moveMap(view)
    }

    /** Back to the photos on the television. */
    fun hideMap() {
        mapping?.cancel()
        if (atlas.value != TvMap.OFF) caster?.hideMap()
        atlas.value = TvMap.OFF
    }

    /** What the television says of its map, for the question this phone last asked of it (or a newer one). */
    private fun heardMap(said: TvState) {
        mapsToo.value = said.canMap
        // The map's own number where the page says it (another phone's message in between would otherwise carry that
        // phone's smaller number, and this phone would wait for an answer it already has); an older page's last number.
        val answering = if (said.mapSeq >= 0) said.mapSeq else said.seq
        val mine = answering < 0 || answering >= mapSeq
        when (atlas.value) {
            TvMap.SENDING -> when {
                said.map == "on" && mine -> { mapping?.cancel(); atlas.value = TvMap.SHOWING }
                said.map == "failed" && mine && (SystemClock.elapsedRealtime() - mapRenewedAt > 5_000) -> { mapping?.cancel(); atlas.value = TvMap.FAILED }
            }
            // A photo was put up (a pin tapped, here or on another phone), or another phone went back to the photos.
            TvMap.SHOWING -> if (said.map == "off" || said.map == "failed") atlas.value = if (said.map == "off") TvMap.OFF else TvMap.FAILED
            // It came after all, later than the phone waited.
            TvMap.FAILED -> if (said.map == "on" && mine && answering >= 0) atlas.value = TvMap.SHOWING
            TvMap.OFF -> {}
        }
    }

    /** The map's address ran out on the television: a fresh one is fetched and the map sent again, at most once a minute. */
    private fun staleMap() {
        val of = mapWhich ?: return
        if (atlas.value == TvMap.OFF || SystemClock.elapsedRealtime() - mapRenewedAt < 60_000) return
        mapRenewedAt = SystemClock.elapsedRealtime()
        mapAddress = null
        showMap(of, mapTitle, mapView)
    }

    fun setMap(on: Boolean) {
        mapped.value = on
        app?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putBoolean(MAP, on)?.apply()
        cast()
    }

    /** Asks the television for the current photo once more, when it did not come. */
    fun again() = cast()

    private const val PREFS = "cast"
    private const val MAP = "map"

    private var app: Context? = null
    private var caster: Caster? = null
    private var baseUrl: String = ""
    private var watching: Job? = null
    private var timer: Job? = null
    private var seed: Long = 0
    private var awake: PowerManager.WakeLock? = null

    /** This phone, to the television and the other phones: so each knows whether it is the one moving the slideshow on. */
    private val me: String = java.util.UUID.randomUUID().toString()

    /** Whether the television has said what is on it since this phone connected; until it has, nothing is put up. */
    private var greeted = true
    private var greeting: Job? = null

    /** When this phone last said it was playing or pausing: what the television says just after may be older news. */
    private var claimedAt = 0L

    /** The day of the last slide this phone put up, so a new day is announced once. */
    private var showingDay: String? = null

    /**
     * The member pressed Play and has not paused or stopped since. Unlike `playing` it outlives a dropped connection,
     * so a slideshow left playing by itself starts again when the phone is back in touch with the television.
     */
    private var wanted = false

    /** The member chose the current photo themselves (not merely opened the remote): it goes up whatever the TV had. */
    private var asked = false

    private var renewing: Job? = null
    private var renewedAt = 0L
    private var renewingSongs: Job? = null
    private var songsRenewedAt = 0L

    /** The name of the television, or null when none is connected. */
    val connected: String? get() = named.value

    /** How many phones the television says are connected to it, this one included. */
    val phones: Int get() = caster?.phones ?: 1

    /** Takes up a slideshow: from here on, whatever is current is put on the television this caster is connected to. */
    fun attach(context: Context, with: Caster, albumUrl: String, showTitle: String) {
        // Already this caster's: the slideshow carries on, under the new name.
        if (caster === with && watching != null) {
            baseUrl = albumUrl
            title = showTitle
            return
        }
        end()
        app = context.applicationContext
        mapped.value = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(MAP, false)
        caster = with
        baseUrl = albumUrl
        title = showTitle
        with.onClipEnded = { id -> if (going.value && id != null && id == now.value?.id) step(1) }
        // Every word from the television is heard, even one like the last: see `Caster.onState`.
        with.onState = { said -> heard(said) }
        with.onStale = { what, id, index -> stale(what, id, index) }
        with.onNotSent = { id ->
            if (id == now.value?.id && reached.value == OnTv.SENDING) {
                confirming?.cancel()
                reached.value = OnTv.FAILED
            }
        }
        watching = scope.launch {
            launch {
                with.link.collect { link ->
                    linked.value = link
                    named.value = when (link) {
                        is TvLink.On -> link.name
                        is TvLink.Lost -> link.name
                        else -> null
                    }
                    when (link) {
                        is TvLink.On -> {
                            if (Caster.OWN_PAGE) {
                                // Another phone may have a slideshow up: the television is asked first (see `Caster.began`),
                                // and this phone's photo goes up only if nothing is on, if the member chose it, or if no answer comes.
                                greeted = false
                                greeting?.cancel()
                                greeting = launch {
                                    delay(2500)
                                    if (!greeted) {
                                        greeted = true
                                        begin(null)
                                    }
                                }
                            } else {
                                begin(null)
                            }
                            // A television that comes back mid-show (the Wi-Fi dropped) may have started its page afresh,
                            // so it is told its music again; one that kept it carries on with the song it is on.
                            if (tunes.value.isNotEmpty()) with.playMusic(tunes.value.map { it.cast }, keep = true)
                            settle()
                            app?.let { ShowService.start(it) }
                        }
                        // The clock waits while touch is lost; the photo goes up again when it is back. A map is not put
                        // back by itself (the photo is); the member can show it again.
                        is TvLink.Lost -> {
                            mapping?.cancel()
                            atlas.value = TvMap.OFF
                            settle()
                        }
                        is TvLink.Connecting -> {}
                        TvLink.None -> {
                            mapping?.cancel()
                            atlas.value = TvMap.OFF
                            mapsToo.value = false
                            going.value = false
                            other.value = false
                            dark.value = false
                            settle()
                            app?.let { ShowService.stop(it) }
                        }
                    }
                }
            }
            // The television's addresses last an hour: the songs' are renewed before they run out. A slide's are
            // renewed as it is sent (see `cast`).
            launch {
                while (isActive) {
                    delay(60_000)
                    val songs = tunes.value
                    if (linked.value is TvLink.On && songs.isNotEmpty() && TvWords.renewDue(songs.minByOrNull { TvWords.expiry(it.cast) ?: Long.MAX_VALUE }?.cast, System.currentTimeMillis())) {
                        renewSongs(caster?.music?.value?.index ?: 0, keep = true)
                    }
                }
            }
        }
    }

    /** Puts this phone's slideshow on a television: its photo, and playing by itself if the member had it playing. */
    private fun begin(said: TvState?) {
        resume(said)
        cast()
        settle()
    }

    /**
     * Back in touch with the television: a slideshow the member left playing plays on, unless another phone is
     * moving it on now (that phone's slideshow is followed instead).
     */
    private fun resume(said: TvState?) {
        if (said != null && said.playing && said.driver != me) {
            wanted = false
            return
        }
        if (!wanted) return
        going.value = true
        claimedAt = SystemClock.elapsedRealtime()
        caster?.playing(true, pace.value, me)
    }

    /**
     * The television says what is on it. Another phone may have changed the photo, or started or stopped it moving
     * on: this phone shows the same, and never has two phones moving it on at once.
     */
    private fun heard(said: TvState) {
        heardMap(said)
        if (dark.value != said.away) {
            dark.value = said.away
            settle()
        }
        if (!greeted) {
            greeted = true
            greeting?.cancel()
            val theirs = said.playing && said.driver != me
            // Nothing on the television, or a photo the member chose on purpose (and nobody else is playing a slideshow
            // there): this phone's goes up. Otherwise this phone follows what is on.
            if (said.id == null || asked && !theirs) {
                begin(said)
                return
            }
            resume(said)
        }
        if (said.id != null && said.id != now.value?.id) {
            now.value = listed.value.firstOrNull { it.id == said.id }
                ?: Slide(said.id, said.title.ifBlank { null }, null, said.day.ifBlank { null }, said.place.ifBlank { null }, said.thumb, said.url)
            asked = false
            settle()
        }
        // Only the television's own word makes a photo "showing". An older page says nothing of it, and is taken at its word that it was asked.
        val held = now.value?.id
        if (held != null) {
            if (said.reports && said.shown == held || !said.reports && said.id == held) {
                reached.value = OnTv.SHOWING
                confirming?.cancel()
            } else if (said.failed == held && renewing?.isActive != true && (said.n > 0 || confirming?.isActive != true)) {
                // A page that numbers its answers says "failed" only when the photo really would not come.
                confirming?.cancel()
                reached.value = OnTv.FAILED
            }
        }
        val mine = said.playing && said.driver == me
        other.value = said.playing && !mine
        // Somebody else paused it or took it over. Just after this phone's own Play, the news may be older than that.
        if (going.value && !mine && SystemClock.elapsedRealtime() - claimedAt > 1500) {
            going.value = false
            wanted = false
            settle()
        }
    }

    /** The television says an address has run out: fresh ones are fetched and sent. */
    private fun stale(what: String, id: String?, index: Int) {
        when (what) {
            "photo" -> now.value?.takeIf { it.id == id }?.let { renewThen(it) }
            "music" -> renewSongs(index, keep = false)
            "map" -> staleMap()
        }
    }

    /** Lets the slideshow go: nothing plays, nothing is current, and the notification leaves. The cast is the caller's to end. */
    fun end() {
        watching?.cancel()
        watching = null
        confirming?.cancel()
        renewing?.cancel()
        renewingSongs?.cancel()
        mapping?.cancel()
        atlas.value = TvMap.OFF
        mapsToo.value = false
        mapWhich = null
        mapAddress = null
        greeting = null
        greeted = true
        other.value = false
        showingDay = null
        caster?.onClipEnded = null
        caster?.onState = null
        caster?.onStale = null
        caster?.onNotSent = null
        going.value = false
        wanted = false
        asked = false
        settle()
        app?.let { ShowService.stop(it) }
        caster = null
        now.value = null
        listed.value = emptyList()
        from = null
        mixed.value = false
        tunes.value = emptyList()
        linked.value = TvLink.None
        named.value = null
        dark.value = false
    }

    /**
     * A list fetched again: the photo that is up keeps its place, with its fresh address, and nothing is sent to the
     * television for it. With nothing up yet, the first photo is (but a television already showing something keeps it).
     */
    fun adopt(slides: List<Slide>) {
        val held = now.value
        val fresh = slides.firstOrNull { it.id == held?.id }
        if (fresh != null) now.value = fresh else if (held == null) slides.firstOrNull()?.let { put(it, chosen = false) }
    }

    /**
     * What Next and Back move through from now on. `show` is the trip or collection whose remote listed them, as
     * opened, so the remote can be opened on it again from the notification.
     */
    fun list(slides: List<Slide>, show: Show? = null) {
        listed.value = slides
        from = show
    }

    /** Puts this photo up, because the member chose it. While playing, the wait for the next one starts again from here. */
    fun show(slide: Slide) = put(slide, chosen = true)

    private fun put(slide: Slide, chosen: Boolean) {
        val changed = slide.id != now.value?.id
        // A photo chosen while the map is on the television (a pin tapped) goes up over it, even the one that was up before.
        val overMap = chosen && (atlas.value == TvMap.SENDING || atlas.value == TvMap.SHOWING)
        if (overMap) {
            mapping?.cancel()
            atlas.value = TvMap.OFF
        }
        now.value = slide
        if (chosen) asked = true
        if (changed || overMap) cast()
        settle()
    }

    /** On (`by` 1) or back (`by` -1) through the photos, in the mixed-up order when shuffle is on. */
    fun step(by: Int) {
        Helpers.step(order(), now.value?.id, by)?.let { show(it) }
    }

    /** Starts or stops the slideshow moving on by itself. Stopping stops it whichever phone was moving it. */
    fun setPlaying(on: Boolean) {
        going.value = on
        wanted = on
        if (!on) other.value = false
        claimedAt = SystemClock.elapsedRealtime()
        caster?.playing(on, pace.value, me)
        settle()
    }

    fun setSeconds(value: Int) {
        pace.value = TvWords.pace(value)
        if (going.value) caster?.playing(true, pace.value, me)
        settle()
    }

    /** Turning shuffle on mixes the photos afresh; the one that is up stays up. */
    fun setShuffle(on: Boolean) {
        if (on) seed = System.nanoTime()
        mixed.value = on
    }

    /** Has the television play these songs under the photos, in this order and round again. None stops the music. */
    fun setMusic(list: List<Song>) {
        tunes.value = list
        caster?.playMusic(list.map { it.cast })
    }

    fun pauseMusic() = caster?.pauseMusic()

    fun resumeMusic() = caster?.resumeMusic()

    fun nextSong() = caster?.nextSong()

    /** Ends the show on the television for everyone, from the remote or from the notification. */
    fun stopShow() {
        going.value = false
        wanted = false
        settle()
        caster?.disconnect()
    }

    /**
     * Puts this phone's remote down and leaves the television to the other phones connected to it. A slideshow this
     * phone was moving on is paused first, so one of theirs can carry it on.
     */
    fun leaveShow() {
        if (going.value) caster?.playing(false, pace.value, me)
        going.value = false
        wanted = false
        settle()
        caster?.leave()
    }

    private fun order(): List<Slide> = if (mixed.value) Helpers.shuffled(listed.value, seed) else listed.value

    /** The album, asked as this member, for fresh addresses. */
    private fun album(): AlbumApi? {
        val token = AlbumApi.current ?: return null
        return if (baseUrl.isEmpty()) null else AlbumApi(baseUrl, token)
    }

    /**
     * Fetches fresh addresses for this slide and the ones after it, then sends whichever slide is up by then.
     * At most once a minute, so a phone whose clock is wrong does not ask the album over and over.
     */
    private fun renewThen(slide: Slide): Boolean {
        if (renewing?.isActive == true) return true
        if (SystemClock.elapsedRealtime() - renewedAt < 60_000) return false
        val api = album() ?: return false
        renewedAt = SystemClock.elapsedRealtime()
        reached.value = OnTv.SENDING
        renewing = scope.launch {
            try {
                val ahead = order()
                val at = ahead.indexOfFirst { it.id == slide.id }
                val ids = (if (at < 0) listOf(slide) else ahead.drop(at) + ahead.take(at)).take(Helpers.CAST_CHUNK).map { it.id }
                val fresh = withContext(Dispatchers.IO) { api.photoSlides(ids, Caster.OWN_PAGE) }.associateBy { it.id }
                listed.value = listed.value.map { fresh[it.id] ?: it }
                now.value?.let { held -> fresh[held.id]?.let { now.value = it } }
                Casting.remember(fresh.values)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The album could not be asked: the old address is tried, and the television says if it has run out.
            }
            // Whatever is up now is sent: a photo chosen while the addresses were being fetched (Next tapped twice)
            // was held back by this renewal, and would otherwise never be sent.
            if (now.value != null) cast(renewed = true)
        }
        return true
    }

    /** Fetches the songs' fresh addresses and hands them to the television, from the song it was on. */
    private fun renewSongs(start: Int, keep: Boolean) {
        if (renewingSongs?.isActive == true || SystemClock.elapsedRealtime() - songsRenewedAt < 60_000) return
        val api = album() ?: return
        songsRenewedAt = SystemClock.elapsedRealtime()
        renewingSongs = scope.launch {
            try {
                val fresh = withContext(Dispatchers.IO) { api.songs() }.associateBy { it.id }
                val before = tunes.value
                val list = before.mapNotNull { fresh[it.id] }
                if (list.isEmpty()) return@launch
                tunes.value = list
                caster?.playMusic(list.map { it.cast }, start.coerceIn(0, list.size - 1), keep = keep && list.size == before.size)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Asked again on the next round, or when the television says the music has stopped.
            }
        }
    }

    private fun cast(renewed: Boolean = false) {
        val slide = now.value ?: return
        val tv = caster ?: return
        // Not before the television has said whether another phone's slideshow is already on it, nor while touch is lost.
        if (linked.value !is TvLink.On || !greeted) return
        // An address about to run out is renewed first; the television would only be sent a dead one.
        if (!renewed && TvWords.renewDue(slide.cast, System.currentTimeMillis()) && renewThen(slide)) return
        val next = Helpers.step(order(), slide.id, 1)?.takeIf { it.id != slide.id }
        val card = Helpers.dayCard(slide, showingDay)
        showingDay = slide.dayKey ?: showingDay
        asked = false
        reached.value = OnTv.SENDING
        tv.show(baseUrl, slide, card, title, next?.cast, pace.value, mapped.value)
        // Casting loses a message now and then. Until the television says the photo is up it is asked again, twice,
        // and only then is the member told it did not come.
        confirming?.cancel()
        confirming = scope.launch {
            repeat(2) {
                delay(CONFIRM_MS)
                if (now.value?.id != slide.id || linked.value !is TvLink.On) return@launch
                tv.show(baseUrl, slide, null, title, next?.cast, pace.value, mapped.value)
            }
            delay(CONFIRM_MS)
            if (now.value?.id == slide.id && reached.value != OnTv.SHOWING) reached.value = OnTv.FAILED
        }
    }

    /** How long the television is given to say a photo is up before it is asked again. A large photo on a slow line takes a while. */
    private const val CONFIRM_MS = 8000L

    /** The longest the clock waits for the television to say a photo is up before counting its time anyway. */
    private const val SHOWN_WAIT_MS = 30_000L

    /** Starts or stops the clock that moves on, and keeps the phone's processor awake only while it is needed. */
    private fun settle() {
        timer?.cancel()
        timer = null
        val run = going.value && linked.value is TvLink.On && !dark.value
        hold(going.value && named.value != null)
        if (!run) return
        timer = scope.launch {
            while (isActive) {
                // Each photo's time is counted from when the television says it is up, so a slow picture, or the
                // first of a day after its title card, is on the screen for as long as the others.
                if (Caster.OWN_PAGE) withTimeoutOrNull(SHOWN_WAIT_MS) { reached.first { it != OnTv.SENDING } }
                // A clip is waited out: the television says when it ends (see `attach`), and this is the fallback.
                delay(Helpers.waitMs(now.value, pace.value))
                if (listed.value.size > 1) {
                    Helpers.step(order(), now.value?.id, 1)?.let {
                        now.value = it
                        cast()
                    }
                }
            }
        }
    }

    /**
     * With the screen off a phone stops counting seconds for apps unless one asks it not to. Held only while a
     * slideshow is playing by itself on a television, and let go by the phone itself after six hours whatever happens.
     */
    private fun hold(on: Boolean) {
        try {
            if (on) {
                if (awake?.isHeld == true) return
                val power = app?.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                awake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FamilyAlbum:slideshow").also { it.acquire(6 * 60 * 60 * 1000L) }
            } else {
                awake?.takeIf { it.isHeld }?.release()
                awake = null
            }
        } catch (e: RuntimeException) {
            // Without it the slideshow still plays while the screen is on.
        }
    }
}
