package com.cieply.album

import androidx.compose.runtime.saveable.Saver

/*
 * Keeping the member's place. Screens are swapped by MainActivity's `when`, which throws away what a screen held the
 * moment another is shown, and Android may end the app altogether while the member is in another app (the YouTube
 * app, a phone call). So:
 *
 *  - which screen is open, and the page of the bottom bar it came from, are saved with the app (ScreenSaver), so
 *    coming back after Android ended the app opens where the member was;
 *  - each screen keeps what it saves (a list's place, the tab chosen, a filter) under its own name (keyOf), so going
 *    back to a screen finds it as it was left;
 *  - the lists last fetched are kept for a while in memory (Kept), so a list returned to is drawn at once, at the
 *    place it was left, rather than fetched again from the top.
 */

/** The name a screen's saved state is kept under: the same place gets the same name, whichever way it was reached. */
internal fun keyOf(screen: Screen): String = when (screen) {
    is Screen.Place -> "place:${screen.show.kind}:${screen.show.slug}"
    is Screen.Explore -> "explore:${screen.kind.name}:${screen.words}"
    is Screen.OnMap -> "map:${screen.of.kind}:${screen.of.slug}:${screen.of.activityId ?: ""}"
    is Screen.Remote -> "remote:${screen.show.kind}:${screen.show.slug}"
    is Screen.YouTube -> "youtube:${screen.itemId}"
    is Screen.Pick -> "pick"
    is Screen.Queue -> "queue"
    is Screen.Item -> "item:${screen.uri}"
    is Screen.Incoming -> "incoming"
    is Screen.SharedTracks -> "tracks"
    else -> screen.toString()
}

/**
 * A screen as words, to be saved with the app and read back. Screens that hold what another app handed over (its
 * permission to read them ends with the app) are not kept: they come back as null, and the front page opens.
 */
internal object ScreenWords {
    private val simple: List<Screen> = listOf(
        Screen.Home, Screen.Menu, Screen.Browse, Screen.People, Screen.More, Screen.Phones, Screen.Shows,
        Screen.Record, Screen.Outings, Screen.Help, Screen.Testing, Screen.FillIn,
    )

    fun write(screen: Screen): List<String>? = when (screen) {
        Screen.Setup -> null
        is Screen.Explore -> listOf("Explore", screen.kind.name, screen.words)
        is Screen.Place -> listOf("Place") + show(screen.show)
        is Screen.Remote -> write(screen.from)?.let { listOf("Remote") + show(screen.show) + it }
        is Screen.OnMap -> write(screen.back)?.let { listOf("OnMap", screen.of.kind, screen.of.slug, screen.of.title, screen.of.activityId ?: "") + it }
        // Where the photos were to go is chosen again; where Back goes is kept.
        is Screen.Pick -> write(screen.back)?.let { listOf("Pick") + it }
        is Screen.Queue -> write(screen.back)?.let { listOf("Queue") + it }
        is Screen.YouTube -> write(screen.back)?.let { listOf("YouTube", screen.itemId) + it }
        is Screen.Item, is Screen.Incoming, is Screen.SharedTracks -> null
        else -> simple.firstOrNull { it == screen }?.let { listOf(name(it)) }
    }

    fun read(words: List<String>): Screen? = try {
        Reader(words).screen()
    } catch (e: Exception) {
        null
    }

    private fun name(screen: Screen): String = screen.toString()

    private fun show(s: Show): List<String> =
        listOf(s.kind, s.slug, s.title, s.detail, s.items.toString(), s.id, s.cover ?: "", s.description ?: "", s.startDate, s.endDate, s.timezone)

    private class Reader(val words: List<String>) {
        var at = 0

        fun next(): String = words[at++]

        fun show(): Show {
            val kind = next(); val slug = next(); val title = next(); val detail = next(); val items = next().toInt()
            val id = next(); val cover = next().ifEmpty { null }; val description = next().ifEmpty { null }
            return Show(kind, slug, title, detail, items, id, cover, description, next(), next(), next())
        }

        fun screen(): Screen? = when (val word = next()) {
            "Explore" -> Screen.Explore(ExploreKind.valueOf(next()), next())
            "Place" -> Screen.Place(show())
            "Remote" -> { val s = show(); screen()?.let { Screen.Remote(s, it) } }
            "OnMap" -> { val of = MapOf(next(), next(), next(), next().ifEmpty { null }); screen()?.let { Screen.OnMap(of, it) } }
            "Pick" -> screen()?.let { Screen.Pick(back = it) }
            "Queue" -> screen()?.let { Screen.Queue(back = it) }
            "YouTube" -> { val id = next(); screen()?.let { Screen.YouTube(id, it) } }
            else -> simple.firstOrNull { it.toString() == word }
        }
    }
}

/** Saves a screen with the app, as words (ScreenWords); one that cannot be kept comes back as the front page. */
internal val ScreenSaver: Saver<Screen, Any> = Saver(
    save = { screen -> ScreenWords.write(screen)?.let { ArrayList(it) } },
    restore = { saved -> (saved as? List<*>)?.map { it.toString() }?.let { ScreenWords.read(it) } ?: Screen.Home },
)

/**
 * The lists last fetched, kept in memory while the app runs so a screen gone back to draws at once where it was. Each
 * screen still asks the album again in the background (the album-wide pages ask for their first page, and start
 * again from it if it has changed), so nothing kept is out of date for long. Only the last few are kept.
 */
internal object Kept {
    private const val MOST = 6

    /** The album's trips and collections (the bottom bar's "Trips"). */
    @Volatile var shows: List<Show>? = null

    private val lists = object : LinkedHashMap<String, Any>(MOST, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Any>?): Boolean = size > MOST
    }

    @Suppress("UNCHECKED_CAST")
    fun <T : Any> get(key: String): T? = synchronized(lists) { lists[key] as? T }

    fun put(key: String, value: Any) {
        synchronized(lists) { lists[key] = value }
    }

    /**
     * Something changed what the album-wide pages show (a heart, a move, the trash, a photo added): their kept lists
     * are dropped, so they are fetched afresh next time rather than drawn as they were.
     */
    fun forgetPhotos() {
        synchronized(lists) { lists.keys.removeAll { it.startsWith(ExploreKept.PREFIX) } }
    }

    /** Signing out, or another member signing in: nothing of the last member's is kept. */
    fun clear() {
        shows = null
        synchronized(lists) { lists.clear() }
    }
}

/** A page of the album-wide photos as it was left (ExploreScreen): what was fetched, where the next page starts, and when. */
internal data class ExploreKept(val items: List<AlbumItem>, val next: String?, val at: Long = System.currentTimeMillis()) {
    /**
     * Kept long enough to go back to; after that the list is fetched afresh, with whatever was added since. An empty
     * list is never reused: "No favorites yet" is just what is most likely to have changed.
     */
    fun fresh(now: Long = System.currentTimeMillis()): Boolean = items.isNotEmpty() && now - at in 0 until KEPT_FOR_MS

    companion object {
        const val KEPT_FOR_MS = 10 * 60 * 1000L
        const val PREFIX = "explore:"

        fun key(kind: ExploreKind, filter: BrowseFilter, newest: Boolean, family: Boolean): String = "$PREFIX${kind.name}:$filter:$newest:$family"

        /**
         * Whether the album's first page, asked for again behind a kept list, differs from the start of that list: if
         * so the list is replaced by it.
         */
        fun changed(have: List<AlbumItem>, first: List<AlbumItem>): Boolean =
            first.map { it.id } != have.take(first.size).map { it.id } || (first.isEmpty() && have.isNotEmpty())
    }
}

/** Saves the filter of a page of photos with the app (ExploreScreen), so it is still in force when the member comes back. */
internal val BrowseFilterSaver: Saver<BrowseFilter, Any> = Saver(
    save = { f -> ArrayList(listOf(f.words, f.year?.toString() ?: "", f.kind ?: "", f.uploader ?: "") + f.people.sorted()) },
    restore = { saved ->
        (saved as? List<*>)?.map { it.toString() }?.takeIf { it.size >= 4 }?.let { w ->
            BrowseFilter(w[0], w.drop(4).toSet(), w[1].toIntOrNull(), w[2].ifEmpty { null }, w[3].ifEmpty { null })
        }
    },
)
