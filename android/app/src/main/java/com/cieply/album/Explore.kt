package com.cieply.album

import androidx.compose.ui.semantics.paneTitle
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items as listItems
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URLEncoder
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import androidx.compose.foundation.layout.size

/*
 * The website's ways of looking through the whole album at once, in the app: the Timeline, Search, Favorites,
 * "Photos without a trip", and On this day. Each is a grid by day (or month, or year) whose photos open one at a
 * time in the same viewer as a trip's.
 */

/** Which of the album-wide pages is open. */
enum class ExploreKind(val title: String) {
    TIMELINE("Photos"),
    SEARCH("Find a photo"),
    FAVOURITES("Favorites"),
    UNASSIGNED("Photos without a trip"),
    ON_THIS_DAY("On this day"),
}

/** How the grid is cut into headed parts. `IN_ORDER` keeps the album's own order (best match, most loved) with no headings. */
enum class Grouping(val label: String) { IN_ORDER("In order"), DAY("By day"), MONTH("By month"), YEAR("By year") }

/** What is being looked for, as the website's filters ask it. Several people means the photos they are all in. */
data class BrowseFilter(
    val words: String = "",
    val people: Set<String> = emptySet(),
    val year: Int? = null,
    val kind: String? = null,
    val uploader: String? = null,
) {
    val active: Boolean get() = words.isNotBlank() || people.isNotEmpty() || year != null || kind != null || uploader != null
}

/** Somebody who can be asked for: a person or a pet. */
data class Who(val id: String, val name: String, val pet: Boolean)

/** What the filters offer: who is on the photos, who added them, and the years they cover. */
data class FilterChoices(val people: List<Who>, val uploaders: List<Choice>, val years: List<Int>)

/** The pure parts, kept apart from the screens so they can be tested on a computer. */
object Exploring {
    /** The kinds a filter can ask for, as the album names them, and what they are called here. */
    val KINDS: List<Pair<String, String>> = listOf("PHOTO" to "Photos", "VIDEO" to "Videos", "EXTERNAL_VIDEO" to "YouTube videos")

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    /** The filter as the album's address reads it, with anything else the page needs, and no leading "?". */
    fun query(filter: BrowseFilter, vararg extra: Pair<String, String?>): String {
        val parts = ArrayList<String>()
        if (filter.words.isNotBlank()) parts.add("q=${enc(filter.words.trim())}")
        for (id in filter.people.sorted()) parts.add("person=${enc(id)}")
        filter.year?.let { parts.add("year=$it") }
        filter.kind?.let { parts.add("kind=${enc(it)}") }
        filter.uploader?.let { parts.add("uploader=${enc(it)}") }
        for ((key, value) in extra) if (!value.isNullOrEmpty()) parts.add("$key=${enc(value)}")
        return parts.joinToString("&")
    }

    /** The part of the grid an item goes in: its day, its month or its year; empty when it has no date. */
    fun groupKey(day: String?, by: Grouping): String {
        if (day == null || day.length < 10) return ""
        return when (by) {
            Grouping.IN_ORDER -> ""
            Grouping.DAY -> day.take(10)
            Grouping.MONTH -> day.take(7)
            Grouping.YEAR -> day.take(4)
        }
    }

    /** What a part of the grid is headed: "Tue, Aug 12, 2025", "August 2025", "2025", or "No date". */
    fun groupLabel(key: String, by: Grouping): String = try {
        when {
            key.isEmpty() -> "No date"
            by == Grouping.MONTH -> YearMonth.parse(key).format(DateTimeFormatter.ofPattern("MMMM yyyy", Locale.US))
            by == Grouping.YEAR -> key
            else -> Helpers.dayLabel(key, true)
        }
    } catch (e: Exception) {
        key
    }

    /**
     * The grid's parts, in the order they first come, with anything undated at the end. `byDate` puts a list that is
     * in some other order (best match, most loved) into date order first, newest first, so each day is one part.
     */
    fun groups(items: List<AlbumItem>, by: Grouping, byDate: Boolean): List<Pair<String, List<AlbumItem>>> {
        if (items.isEmpty()) return emptyList()
        if (by == Grouping.IN_ORDER) return listOf("" to items)
        val list = if (byDate) items.sortedByDescending { it.day ?: "" } else items
        val grouped = list.groupBy { groupKey(it.day, by) }
        return grouped.filterKeys { it.isNotEmpty() }.toList() + listOfNotNull(grouped[""]?.let { "" to it })
    }

    fun choices(body: String): FilterChoices {
        val o = JSONObject(body)
        val people = o.optJSONArray("people")
        val uploaders = o.optJSONArray("uploaders")
        val years = o.optJSONArray("years")
        return FilterChoices(
            people = (0 until (people?.length() ?: 0)).map { i -> people!!.getJSONObject(i).let { Who(it.getString("id"), it.optString("name"), it.optString("kind") == "PET") } },
            uploaders = (0 until (uploaders?.length() ?: 0)).map { i -> uploaders!!.getJSONObject(i).let { Choice(it.getString("id"), it.optString("name")) } },
            years = (0 until (years?.length() ?: 0)).map { years!!.getInt(it) },
        )
    }

    /** What the filters are asking, in words: "Showing photos with Ada, from 2024". Empty when nothing is asked. */
    fun filterLine(filter: BrowseFilter, choices: FilterChoices?): String {
        val parts = ArrayList<String>()
        if (filter.people.isNotEmpty()) {
            val names = filter.people.map { id -> choices?.people?.firstOrNull { it.id == id }?.name ?: "somebody" }.sorted()
            parts.add("with ${names.joinToString(" and ")}")
        }
        filter.year?.let { parts.add("from $it") }
        filter.uploader?.let { id -> parts.add("added by ${choices?.uploaders?.firstOrNull { it.id == id }?.label ?: "one member"}") }
        if (parts.isEmpty() && filter.kind == null) return ""
        val what = KINDS.firstOrNull { it.first == filter.kind }?.second?.lowercase(Locale.US) ?: "photos and videos"
        return "Showing $what${if (parts.isEmpty()) "" else " " + parts.joinToString(", ")}."
    }
}

private fun <T> reading(what: String, ask: () -> T): T = try {
    ask()
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's $what could not be read.")
}

/** One page of an album-wide list. `from` is the `next` the page before gave; null for the first. */
fun AlbumApi.explorePage(kind: ExploreKind, filter: BrowseFilter, newestFirst: Boolean, family: Boolean, from: String?): ItemPage = reading("photos") {
    when (kind) {
        ExploreKind.TIMELINE -> AlbumJson.items(getJson("/api/v1/album/timeline?" + Exploring.query(filter, "order" to (if (newestFirst) "newest" else "oldest"), "from" to from)))
        ExploreKind.UNASSIGNED -> AlbumJson.items(getJson("/api/v1/album/unassigned?" + Exploring.query(filter, "cursor" to from)))
        // These come whole, as the website's pages show them, so there is never a next page.
        ExploreKind.SEARCH -> if (filter.words.isBlank()) ItemPage(emptyList(), null) else ItemPage(AlbumJson.items(getJson("/api/v1/album/search?" + Exploring.query(filter))).items, null)
        ExploreKind.FAVOURITES -> ItemPage(AlbumJson.items(getJson("/api/v1/album/favourites?who=${if (family) "family" else "mine"}")).items, null)
        // The phone's own date, as the website asks with the browser's: the server does not know which day it is here.
        ExploreKind.ON_THIS_DAY -> ItemPage(AlbumJson.items(getJson("/api/v1/album/on-this-day?date=${LocalDate.now()}")).items, null)
    }
}

/** Who is in the photos, who added them, and the years, for narrowing. */
fun AlbumApi.filterChoices(): FilterChoices = reading("filters") { Exploring.choices(getJson("/api/v1/album/filters")) }

/** Asks the album something off the main thread; what goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> fetched(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(reachProblem(e))
    null
}

/** Narrowing the photos down, as a page of its own: who is in them, which year, what kind, and who added them. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FilterPage(choices: FilterChoices?, problem: String?, filter: BrowseFilter, withSender: Boolean, onRetry: () -> Unit, onApply: (BrowseFilter) -> Unit, onClose: () -> Unit) {
    var draft by remember { mutableStateOf(filter) }
    val gap = Arrangement.spacedBy(8.dp)
    Page("Filter photos", onClose) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Who, which years and who added them could not be fetched: said, with a way to ask again.
            if (choices == null) problem?.let { said -> TryAgain(said, onRetry) }
            if (choices == null && problem == null) Progress("Fetching the choices…")
            if (choices != null) {
                val humans = choices.people.filter { !it.pet }
                val pets = choices.people.filter { it.pet }
                for ((heading, list) in listOf("Who is in it" to humans, "Pets" to pets)) {
                    if (list.isEmpty()) continue
                    SectionTitle(heading)
                    if (heading != "Pets") Hint("Choose several for the photos they are all in.")
                    EvenRows(list.map { who -> cell { m ->
                        val on = who.id in draft.people
                        ChoiceChip(who.name, on, m, multi = true) { draft = draft.copy(people = if (on) draft.people - who.id else draft.people + who.id) }
                    } })
                }
                if (choices.years.isNotEmpty()) {
                    SectionTitle("Year")
                    EvenRows(
                        listOf<@Composable (Modifier) -> Unit>({ m -> ChoiceChip("Any year", draft.year == null, m) { draft = draft.copy(year = null) } }) +
                            choices.years.map { y -> cell { m -> ChoiceChip(y.toString(), draft.year == y, m) { draft = draft.copy(year = y) } } },
                        narrow = 3, wide = 6,
                    )
                }
                SectionTitle("Type")
                EvenRows(
                    listOf<@Composable (Modifier) -> Unit>({ m -> ChoiceChip("Photos and videos", draft.kind == null, m) { draft = draft.copy(kind = null) } }) +
                        Exploring.KINDS.map { k -> cell { m -> ChoiceChip(k.second, draft.kind == k.first, m) { draft = draft.copy(kind = k.first) } } },
                )
                if (withSender && choices.uploaders.isNotEmpty()) {
                    SectionTitle("Added by")
                    EvenRows(
                        listOf<@Composable (Modifier) -> Unit>({ m -> ChoiceChip("Anyone", draft.uploader == null, m) { draft = draft.copy(uploader = null) } }) +
                            choices.uploaders.map { u -> cell { m -> ChoiceChip(u.label, draft.uploader == u.id, m) { draft = draft.copy(uploader = u.id) } } },
                    )
                }
            }
        }
        // Always in view, however long the lists above are.
        BottomPanel {
            Button(modifier = Modifier.fillMaxWidth(), onClick = { onApply(draft) }) { Text("Show these photos") }
            if (draft.copy(words = "").active) TextButton(modifier = Modifier.fillMaxWidth(), onClick = { draft = BrowseFilter(words = filter.words) }) { Text("Clear the filters") }
        }
    }
}

/** How many of the filters are in force, the words apart: said on the Filter button. */
private fun filterCount(filter: BrowseFilter): Int = filter.people.size + listOfNotNull(filter.year, filter.kind, filter.uploader).size

/**
 * One of the album-wide pages: its photos as a grid by day (or month, or year), more fetched as the grid nears its
 * end, each opened by a tap. Photos without a trip can also be chosen and put on one, as on the website. `frame` is
 * what the page sits in when it is one of the app's main four (the timeline is "Photos"); `words` is what to look
 * for to begin with.
 */
@Composable
internal fun ExploreScreen(api: AlbumApi, baseUrl: String, kind: ExploreKind, onBack: () -> Unit, frame: (@Composable (@Composable () -> Unit) -> Unit)? = null, words: String = "", onMap: (() -> Unit)? = null) {
    val scope = rememberCoroutineScope()
    val grid = rememberLazyGridState()
    val ranked = kind == ExploreKind.SEARCH || kind == ExploreKind.FAVOURITES
    val canNarrow = kind == ExploreKind.TIMELINE || kind == ExploreKind.SEARCH || kind == ExploreKind.UNASSIGNED
    // What is asked for, how it is ordered and where the grid is are kept when the member goes elsewhere and back
    // (Navigation.kt), and also when Android ends the app meanwhile.
    var filter by rememberSaveable(stateSaver = BrowseFilterSaver) { mutableStateOf(BrowseFilter(words = words.trim())) }
    var typed by rememberSaveable { mutableStateOf(words) }
    var choices by remember { mutableStateOf<FilterChoices?>(null) }
    var choicesProblem by remember { mutableStateOf<String?>(null) }
    var choicesAgain by remember { mutableIntStateOf(0) }
    var narrowing by remember { mutableStateOf(false) }
    var ordering by remember { mutableStateOf(false) }
    var grouping by rememberSaveable { mutableStateOf(if (kind == ExploreKind.ON_THIS_DAY) Grouping.YEAR else if (ranked) Grouping.IN_ORDER else Grouping.DAY) }
    var newest by rememberSaveable { mutableStateOf(true) }
    var family by rememberSaveable { mutableStateOf(false) }
    // The list as it was left a moment ago, when there is one: drawn at once, so the grid opens where it was.
    val kept = remember { Kept.get<ExploreKept>(ExploreKept.key(kind, filter, newest, family))?.takeIf { it.fresh() } }
    var items by remember { mutableStateOf(kept?.items) }
    var next by remember { mutableStateOf(kept?.next) }
    var reusing by remember { mutableStateOf(kept != null) }
    var fetchedAt by remember { mutableStateOf(kept?.at ?: 0L) }
    // Whatever changes the list (a page more, a photo moved or put in the trash) is kept as it now is.
    LaunchedEffect(items, next) {
        items?.let { Kept.put(ExploreKept.key(kind, filter, newest, family), ExploreKept(it, next, fetchedAt)) }
    }
    var loadingMore by remember { mutableStateOf(false) }
    var generation by remember { mutableIntStateOf(0) }
    var again by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    // What went wrong fetching the list, which "Try again" asks for once more; and fetching more of it.
    var loadProblem by remember { mutableStateOf<String?>(null) }
    var moreProblem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var viewing by remember { mutableStateOf<Int?>(null) }
    // Choosing photos without a trip to put on one: only your own can be moved, unless you are an admin.
    var selecting by remember { mutableStateOf(false) }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    var filing by remember { mutableStateOf(Filing()) }
    var choosingWhere by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(api, kind, filter, newest, family, again) {
        if (reusing) {
            reusing = false
            // Drawn from memory at once, where it was left. The first page is still asked for behind it, quietly, and
            // when the album's has changed since (a photo added, a heart, the trash) the list starts again from it.
            val asked = filter
            val order = newest
            val whose = family
            val gen = generation
            val page = fetched({ }) { api.explorePage(kind, asked, order, whose, null) } ?: return@LaunchedEffect
            val first = page.items.distinctBy { it.id }
            if (gen == generation && ExploreKept.changed(items ?: emptyList(), first)) {
                generation++
                loadingMore = false
                moreProblem = null
                fetchedAt = System.currentTimeMillis()
                items = first
                next = if (page.items.isEmpty()) null else page.next
            }
            return@LaunchedEffect
        }
        generation++
        items = null
        next = null
        loadingMore = false
        moreProblem = null
        val asked = filter
        val order = newest
        val whose = family
        val page = fetched({ loadProblem = it }) { api.explorePage(kind, asked, order, whose, null) }
        fetchedAt = if (page != null) System.currentTimeMillis() else 0L
        // The grid tells its tiles apart by id, so one the album gave twice is shown once.
        items = page?.items?.distinctBy { it.id } ?: emptyList()
        next = if (page == null || page.items.isEmpty()) null else page.next
    }
    LaunchedEffect(narrowing, choicesAgain) {
        if (narrowing && choices == null) choices = fetched({ choicesProblem = it }) { api.filterChoices() }
    }

    fun loadMore() {
        val from = next ?: return
        if (loadingMore) return
        loadingMore = true
        val gen = generation
        val asked = filter
        val order = newest
        val whose = family
        scope.launch {
            var trouble: String? = null
            val page = fetched({ trouble = it }) { api.explorePage(kind, asked, order, whose, from) }
            // A page asked for before the filter changed belongs to the old list, and is dropped.
            if (gen == generation) moreProblem = trouble
            if (gen == generation && page != null) {
                val have = (items ?: emptyList()).map { it.id }.toSet()
                items = (items ?: emptyList()) + page.items.distinctBy { it.id }.filter { it.id !in have }
                next = if (page.items.isEmpty()) null else page.next
            }
            if (gen == generation) loadingMore = false
        }
    }
    val nearEnd by remember {
        derivedStateOf {
            val info = grid.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 12
        }
    }
    LaunchedEffect(nearEnd, next, viewing) { if (viewing == null && nearEnd && next != null) loadMore() }

    val all = items ?: emptyList()
    val parts = remember(all, grouping) { Exploring.groups(all, grouping, byDate = ranked) }
    val shown = remember(parts) { parts.flatMap { it.second } }
    val open = viewing
    if (open != null && shown.isNotEmpty()) {
        Viewer(
            api, baseUrl, shown, open, kind.title,
            onClose = { viewing = null },
            // Swiping on past the photos fetched so far fetches the next ones, as scrolling the grid does.
            more = next != null,
            onNearEnd = { if (next != null) loadMore() },
            // What was changed while looking: a favorite list is asked for again; elsewhere the grid keeps its place,
            // drops what went to the trash and shows the new words.
            onChanged = { changes ->
                if (kind == ExploreKind.FAVOURITES) again++
                else {
                    val before = items ?: emptyList()
                    val kept = before.filter { changes[it.id]?.trashed != true }
                    items = kept.map { withDetails(it, changes[it.id]) }
                    // The album counts the next page from the start of the list, now shorter by what was trashed.
                    val removed = before.size - kept.size
                    val from = next
                    if (removed > 0 && from != null) {
                        val moved = PeopleJson.nextAfterRemoving(from, removed)
                        if (moved != null) next = moved else again++
                    }
                }
            },
        )
        return
    }
    if (narrowing) {
        BackHandler { narrowing = false }
        FilterPage(choices, choicesProblem, filter, withSender = true, onRetry = { choicesAgain++ }, onApply = { filter = it; narrowing = false }, onClose = { narrowing = false })
        return
    }
    // Back while choosing asks before letting go of photos chosen one by one; with none chosen it just stops.
    var askStop by remember { mutableStateOf(false) }
    val goBack: () -> Unit = {
        if (selecting && chosen.isNotEmpty()) {
            askStop = true
        } else if (selecting) {
            selecting = false
        } else {
            onBack()
        }
    }
    BackHandler(onBack = goBack)
    if (askStop) {
        AlertDialog(
            onDismissRequest = { askStop = false },
            title = { Text("Stop choosing photos?") },
            text = { Text(if (chosen.size == 1) "The photo you chose is let go." else "The ${chosen.size} photos you chose are let go.") },
            confirmButton = { Button(onClick = { askStop = false }) { Text("Keep choosing") } },
            dismissButton = { OutlinedButton(onClick = { askStop = false; selecting = false; chosen = emptySet() }) { Text("Stop choosing") } },
        )
    }
    if (choosingWhere) FilingDialog(api, filing, byDate = false, span = null, onChange = { filing = it }, onClose = { choosingWhere = false })
    val search = { filter = filter.copy(words = typed.trim()) }
    val inOrder = if (kind == ExploreKind.SEARCH) "Best match first" else if (family) "Most loved first" else "Latest marked first"
    if (ordering) {
        AlertDialog(
            onDismissRequest = { ordering = false },
            title = { Text("Order and grouping") },
            text = {
                Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (kind == ExploreKind.TIMELINE) {
                        SectionTitle("Which comes first")
                        Line("Newest first", "", newest) { newest = true }
                        Line("Oldest first", "", !newest) { newest = false }
                    }
                    SectionTitle("Group the photos")
                    for (g in Grouping.values()) {
                        if (g == Grouping.IN_ORDER && !ranked) continue
                        Line(if (g == Grouping.IN_ORDER) inOrder else g.label, "", grouping == g) { grouping = g }
                    }
                }
            },
            confirmButton = { Button(onClick = { ordering = false }) { Text("Done") } },
        )
    }
    val orderWords = listOfNotNull(
        if (kind == ExploreKind.TIMELINE) (if (newest) "Newest first" else "Oldest first") else null,
        if (grouping == Grouping.IN_ORDER) inOrder else grouping.label.lowercase(Locale.US).let { if (kind == ExploreKind.TIMELINE) it else it.replaceFirstChar { c -> c.uppercase() } },
    ).joinToString(", ")
    val tile = tileSize()

    val page: @Composable () -> Unit = {
        Column(Modifier.fillMaxSize().semantics { paneTitle = if (frame != null) "Photos" else kind.title }) {
            TopBar(if (frame != null) "Photos" else kind.title, if (frame != null) null else goBack)
            // On a short screen (a phone on its side) the search box scrolls away with the photos rather than
            // staying put over them, so the photos keep the little height there is.
            val short = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 480
            if (canNarrow && !selecting && !short) {
                // Stays put above the photos, so looking for something is always one tap away.
                // At a large font "Find" goes under the box, so the box keeps the width for the words. Kept to a
                // comfortable width in the middle of a tablet, as the page's other words are.
                Box(Modifier.fillMaxWidth().padding(start = ScreenEdge, end = ScreenEdge, bottom = 8.dp), contentAlignment = Alignment.TopCenter) {
                    SearchRow(typed, { typed = it }, if (kind == ExploreKind.SEARCH) "What to look for" else "Find a photo", onSearch = search, modifier = Modifier.widthIn(max = ReadingWidth))
                }
            }
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = tile),
                state = grid,
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                item(span = { GridItemSpan(maxLineSpan) }, contentType = "top") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (canNarrow && !selecting && short) {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                                SearchRow(typed, { typed = it }, if (kind == ExploreKind.SEARCH) "What to look for" else "Find a photo", onSearch = search, modifier = Modifier.widthIn(max = ReadingWidth))
                            }
                        }
                        when (kind) {
                            ExploreKind.TIMELINE -> {}
                            ExploreKind.SEARCH -> if (filter.words.isBlank()) Hint("Look through captions, notes, titles, trips and collections. Try a place, a food, a year, or somebody's name.")
                            ExploreKind.FAVOURITES -> Segmented(listOf("Mine", "Everyone's"), if (family) 1 else 0) { family = it == 1 }
                            ExploreKind.UNASSIGNED -> Hint("Photos and videos added to the album that did not match a trip by date. Choose some to put them on a trip or in a collection.")
                            ExploreKind.ON_THIS_DAY -> Hint("Photos taken on this day in earlier years.")
                        }
                        if (!selecting) {
                            val n = filterCount(filter)
                            val filterButton = share(1f) { m ->
                                OutlinedButton(modifier = m, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp), onClick = { narrowing = true }) {
                                    ButtonIcon(AlbumIcons.Tune)
                                    Text(if (n == 0) "Filter" else "Filter ($n)")
                                }
                            }
                            val orderButton = share(1f) { m ->
                                OutlinedButton(
                                    modifier = m.semantics { contentDescription = "Order and grouping: $orderWords" },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                    onClick = { ordering = true },
                                ) {
                                    ButtonIcon(AlbumIcons.Sort)
                                    Text(orderWords, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                            }
            // What is listed goes on a television, in the order it is listed.
                            val castButton = share(1f) { m -> CastButton(api, baseUrl, kind.title, m) { shown.map { it.id } } }
                            // Kept to a comfortable width in the middle of a tablet's grid.
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                                Column(Modifier.widthIn(max = ReadingWidth), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    val mapButton = share(1f) { m -> OutlinedButton(modifier = m, onClick = { onMap?.invoke() }) { ButtonIcon(AlbumIcons.Map); Text("Map") } }
                                    val narrow = listOfNotNull(filterButton.takeIf { canNarrow }, orderButton.takeIf { kind != ExploreKind.ON_THIS_DAY })
                                    val see = listOfNotNull(mapButton.takeIf { onMap != null }, castButton.takeIf { shown.isNotEmpty() })
                                    if (narrow.isNotEmpty()) ButtonRow(Modifier, *narrow.toTypedArray())
                                    if (see.isNotEmpty()) ButtonRow(Modifier, *see.toTypedArray())
                                }
                            }
                        }
                        if (canNarrow && filter.active && !selecting) {
                            // What is being shown keeps the width; at a large font Clear goes full width under it.
                            WordsAndButton(
                                listOfNotNull(filter.words.takeIf { it.isNotBlank() }?.let { "Looking for “$it”." }, Exploring.filterLine(filter, choices).takeIf { it.isNotEmpty() }).joinToString(" "),
                            ) { m ->
                                OutlinedButton(modifier = m, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp), onClick = { typed = ""; filter = BrowseFilter() }) { Text("Clear") }
                            }
                        }
                        if (kind == ExploreKind.UNASSIGNED && all.isNotEmpty()) {
                            if (selecting) {
                                OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { selecting = false; chosen = emptySet(); said = null }) { Text("Stop choosing photos") }
                                Hint("Tap photos to choose them, then say where they go. Only photos you added can be moved, unless you are an admin.")
                            } else {
                                Button(modifier = Modifier.fillMaxWidth(), onClick = { selecting = true; chosen = emptySet(); said = null }) { Text("Put photos on a trip") }
                            }
                        }
                        said?.let { Said(it) }
                        // While photos are being chosen, what goes wrong is said beside the button at the bottom instead.
                        if (!selecting) problem?.let { Problem(it) }
                        if (items == null) Progress("Fetching the photos…")
                        if (items != null) loadProblem?.let { failed -> TryAgain(failed) { again++ } }
                        if (items != null && all.isEmpty() && loadProblem == null) {
                            Text(
                                when (kind) {
                                    ExploreKind.TIMELINE -> if (filter.active) "Nothing in the album matches that. Try fewer words, or tap Clear to show all photos." else "Nothing to show yet."
                                    ExploreKind.SEARCH -> if (filter.words.isBlank()) "Type what to look for, then tap Find." else "Nothing matches “${filter.words}”."
                                    ExploreKind.FAVOURITES -> if (family) "Nobody in the family has marked a favorite yet." else "You have no favorites yet. Mark a photo with the heart and it will be here."
                                    ExploreKind.UNASSIGNED -> if (filter.active) "Nothing here matches that. Try fewer words, or tap Clear to show all photos." else "Every photo is on a trip."
                                    ExploreKind.ON_THIS_DAY -> "Nothing was taken on this day in earlier years."
                                },
                                modifier = Modifier.padding(vertical = 16.dp).announced(),
                            )
                        }
                        if (kind == ExploreKind.SEARCH && all.isNotEmpty()) Hint(if (all.size == 1) "1 match." else "${all.size} matches.", Modifier.padding(bottom = 6.dp).announced())
                    }
                }
                for ((key, ofPart) in parts) {
                    if (grouping != Grouping.IN_ORDER) {
                        item(key = "part-$key", span = { GridItemSpan(maxLineSpan) }, contentType = "part") { DayRow(Exploring.groupLabel(key, grouping)) }
                    }
                    items(ofPart, key = { it.id }, contentType = { "item" }) { entry ->
                        val picked = entry.id in chosen
                        Box(
                            Modifier.photoTile().tileTap(selecting, picked, choosable = entry.mine) {
                                if (selecting) chosen = if (picked) chosen - entry.id else chosen + entry.id
                                else viewing = shown.indexOfFirst { it.id == entry.id }.coerceAtLeast(0)
                            },
                        ) {
                            val at = remember(shown, entry.id) { shown.indexOfFirst { it.id == entry.id } }
                            AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = tileDescription(entry, at, shown.size))
                            if (picked) PickedOverlay()
                            if (selecting && !entry.mine) DimOverlay()
                            val mark = when {
                                selecting && !entry.mine -> "Not yours"
                                entry.video -> "Video"
                                else -> null
                            }
                            if (mark != null) TileMark(mark, Modifier.align(Alignment.BottomStart))
                        }
                    }
                }
                if (next != null) {
                    item(key = "more", span = { GridItemSpan(maxLineSpan) }, contentType = "more") {
                        Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            val failed = moreProblem
                            when {
                                loadingMore -> Progress("Fetching more…")
                                failed != null -> TryAgain(failed) { loadMore() }
                                else -> OutlinedButton(onClick = { loadMore() }) { Text("Show more") }
                            }
                        }
                    }
                }
            }
            if (selecting) {
                BottomPanel {
                    WhereRow(Helpers.filingLine(filing, byDate = false)) { choosingWhere = true }
                    problem?.let { Problem(it) }
                    // What is still to do is said in words above the button, never on a greyed-out button.
                    MoveHint(chosen.size, filing.chosen)
                    Button(
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                        onClick = move@{
                            if (chosen.isEmpty() || !filing.chosen) {
                                if (chosen.isNotEmpty()) choosingWhere = true
                                return@move
                            }
                            val ids = all.filter { it.id in chosen }.map { it.id }
                            val where = filing
                            busy = true
                            scope.launch {
                                val done = fetched({ problem = it }) { api.file(ids, where.trip?.id, where.outing?.id, where.collection?.id) }
                                busy = false
                                if (done != null) {
                                    said = Helpers.filedLine(done, Helpers.filingNames(where))
                                    chosen = emptySet()
                                    selecting = false
                                    again++
                                }
                            }
                        },
                    ) {
                        Text(moveLabel(busy, chosen.size))
                    }
                }
            }
        }
    }
    if (frame != null) frame(page) else page()
}
