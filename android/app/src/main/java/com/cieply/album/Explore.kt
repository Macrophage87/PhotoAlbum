package com.cieply.album

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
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
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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

/*
 * The website's ways of looking through the whole album at once, in the app: the Timeline, Search, Favorites,
 * "Photos without a trip", and On this day. Each is a grid by day (or month, or year) whose photos open one at a
 * time in the same viewer as a trip's.
 */

/** Which of the album-wide pages is open. */
enum class ExploreKind(val title: String) {
    TIMELINE("Timeline"),
    SEARCH("Search"),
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
fun AlbumApi.explorePage(kind: ExploreKind, filter: BrowseFilter, newestFirst: Boolean, family: Boolean, from: String?): ItemPage = reading(kind.title.lowercase(Locale.US)) {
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

/** A choice among a few, drawn filled when it is the one in force, and said to a screen reader as chosen or not. */
@Composable
private fun Pick(label: String, chosen: Boolean, onClick: () -> Unit) {
    val spoken = Modifier.heightIn(min = 48.dp).semantics {
        selected = chosen
        role = Role.RadioButton
    }
    if (chosen) Button(modifier = spoken, onClick = onClick) { Text(label, maxLines = 1) } else OutlinedButton(modifier = spoken, onClick = onClick) { Text(label, maxLines = 1) }
}

/** Narrowing the photos down: who is in them, which year, what kind, and who added them. */
@Composable
private fun FilterDialog(choices: FilterChoices?, problem: String?, filter: BrowseFilter, withSender: Boolean, onRetry: () -> Unit, onApply: (BrowseFilter) -> Unit, onClose: () -> Unit) {
    var draft by remember { mutableStateOf(filter) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Narrow it down") },
        confirmButton = { Button(onClick = { onApply(draft) }) { Text("Show these photos") } },
        dismissButton = { OutlinedButton(onClick = { draft = BrowseFilter(words = filter.words) }) { Text("Clear") } },
        text = {
            LazyColumn(Modifier.heightIn(max = 460.dp)) {
                // Who, which years and who added them could not be fetched: said, with a way to ask again.
                if (choices == null) problem?.let { said -> item { TryAgain(said, onRetry) } }
                if (choices == null && problem == null) item { Progress("Fetching the choices…") }
                if (choices != null) {
                    val humans = choices.people.filter { !it.pet }
                    val pets = choices.people.filter { it.pet }
                    for ((heading, list) in listOf("Who is in it" to humans, "Pets" to pets)) {
                        if (list.isEmpty()) continue
                        item(key = "h-$heading") {
                            Column {
                                Text(heading, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
                                if (heading != "Pets") Text("Choose several for the photos they are all in.", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        listItems(list, key = { "p-${it.id}" }) { who ->
                            val on = who.id in draft.people
                            Line(who.name, "", on) { draft = draft.copy(people = if (on) draft.people - who.id else draft.people + who.id) }
                        }
                    }
                    if (choices.years.isNotEmpty()) {
                        item(key = "h-year") { Text("Year", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp)) }
                        item(key = "y-any") { Line("Any year", "", draft.year == null) { draft = draft.copy(year = null) } }
                        listItems(choices.years, key = { "y-$it" }) { y -> Line(y.toString(), "", draft.year == y) { draft = draft.copy(year = y) } }
                    }
                    item(key = "h-kind") { Text("Type", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp)) }
                    item(key = "k-any") { Line("Photos and videos", "", draft.kind == null) { draft = draft.copy(kind = null) } }
                    listItems(Exploring.KINDS, key = { "k-${it.first}" }) { k -> Line(k.second, "", draft.kind == k.first) { draft = draft.copy(kind = k.first) } }
                    if (withSender && choices.uploaders.isNotEmpty()) {
                        item(key = "h-sender") { Text("Added by", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp)) }
                        item(key = "u-any") { Line("Anyone", "", draft.uploader == null) { draft = draft.copy(uploader = null) } }
                        listItems(choices.uploaders, key = { "u-${it.id}" }) { u -> Line(u.label, "", draft.uploader == u.id) { draft = draft.copy(uploader = u.id) } }
                    }
                }
            }
        },
    )
}

/**
 * One of the album-wide pages: its photos as a grid by day (or month, or year), more fetched as the grid nears its
 * end, each opened by a tap. Photos without a trip can also be chosen and put on one, as on the website.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ExploreScreen(api: AlbumApi, baseUrl: String, kind: ExploreKind, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val grid = rememberLazyGridState()
    val ranked = kind == ExploreKind.SEARCH || kind == ExploreKind.FAVOURITES
    val canNarrow = kind == ExploreKind.TIMELINE || kind == ExploreKind.SEARCH || kind == ExploreKind.UNASSIGNED
    var filter by remember { mutableStateOf(BrowseFilter()) }
    var typed by remember { mutableStateOf("") }
    var choices by remember { mutableStateOf<FilterChoices?>(null) }
    var choicesProblem by remember { mutableStateOf<String?>(null) }
    var choicesAgain by remember { mutableIntStateOf(0) }
    var narrowing by remember { mutableStateOf(false) }
    var grouping by remember { mutableStateOf(if (kind == ExploreKind.ON_THIS_DAY) Grouping.YEAR else if (ranked) Grouping.IN_ORDER else Grouping.DAY) }
    var newest by remember { mutableStateOf(true) }
    var family by remember { mutableStateOf(false) }
    var items by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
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
        generation++
        items = null
        next = null
        loadingMore = false
        moreProblem = null
        val asked = filter
        val order = newest
        val whose = family
        val page = fetched({ loadProblem = it }) { api.explorePage(kind, asked, order, whose, null) }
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
    BackHandler {
        if (selecting) {
            selecting = false
            chosen = emptySet()
        } else onBack()
    }
    if (narrowing) {
        FilterDialog(choices, choicesProblem, filter, withSender = true, onRetry = { choicesAgain++ }, onApply = { filter = it; narrowing = false }, onClose = { narrowing = false })
    }
    if (choosingWhere) FilingDialog(api, filing, byDate = false, span = null, onChange = { filing = it }, onClose = { choosingWhere = false })
    val search = { filter = filter.copy(words = typed.trim()) }

    Column(Modifier.fillMaxSize()) {
        LazyVerticalGrid(
            columns = GridCells.Fixed(3),
            state = grid,
            modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            item(span = { GridItemSpan(maxLineSpan) }, contentType = "top") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onBack) { Text("‹ Back") }
                    Heading(kind.title)
                    Text(
                        when (kind) {
                            ExploreKind.TIMELINE -> "Every trip's photos, day by day."
                            ExploreKind.SEARCH -> "Look through captions, notes, titles, trips and collections. Try a place, a food, a year, or somebody's name."
                            ExploreKind.FAVOURITES -> if (family) "What anybody in the family has marked, the ones most of us marked first." else "The photos you marked, the most recently marked first."
                            ExploreKind.UNASSIGNED -> "Photos and videos added to the album that did not match a trip by date. Choose some to put them on a trip or in a collection."
                            ExploreKind.ON_THIS_DAY -> "Photos taken on this day in earlier years."
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (canNarrow) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = typed,
                                onValueChange = { typed = it },
                                label = { Text(if (kind == ExploreKind.SEARCH) "What to look for" else "Words to look for") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                keyboardActions = KeyboardActions(onSearch = { search() }),
                                modifier = Modifier.weight(1f),
                            )
                            Button(onClick = search) { Text("Search") }
                        }
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            OutlinedButton(onClick = { narrowing = true }) { Text("Narrow it down…") }
                            if (filter.active) OutlinedButton(onClick = { typed = ""; filter = BrowseFilter() }) { Text("Clear the search") }
                        }
                        Exploring.filterLine(filter, choices).takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    }
                    if (kind == ExploreKind.FAVOURITES) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Pick("Mine", !family) { family = false }
                            Pick("Everyone's", family) { family = true }
                        }
                    }
                    if (kind == ExploreKind.TIMELINE) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Pick("Newest first", newest) { newest = true }
                            Pick("Oldest first", !newest) { newest = false }
                        }
                    }
                    // Wraps onto a second row on a narrow phone, so every choice is in view.
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (g in Grouping.values()) {
                            if (g == Grouping.IN_ORDER && !ranked) continue
                            Pick(if (g == Grouping.IN_ORDER) (if (kind == ExploreKind.SEARCH) "Best first" else if (family) "Most loved first" else "Latest marked first") else g.label, grouping == g) { grouping = g }
                        }
                    }
                    if (kind == ExploreKind.UNASSIGNED && all.isNotEmpty()) {
                        if (selecting) OutlinedButton(onClick = { selecting = false; chosen = emptySet(); said = null }) { Text("Stop choosing photos") }
                        else OutlinedButton(onClick = { selecting = true; chosen = emptySet(); said = null }) { Text("Put photos on a trip") }
                        if (selecting) Text("Tap photos to choose them, then say where they go. Only photos you added can be moved, unless you are an admin.", style = MaterialTheme.typography.bodySmall)
                    }
                    said?.let { Text(it, color = Good, modifier = Modifier.announced()) }
                    // While photos are being chosen, what goes wrong is said beside the button at the bottom instead.
                    if (!selecting) problem?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
                    if (items == null) Progress("Fetching the photos…")
                    if (items != null) loadProblem?.let { failed -> TryAgain(failed) { again++ } }
                    if (items != null && all.isEmpty() && loadProblem == null) {
                        Text(
                            when (kind) {
                                ExploreKind.TIMELINE -> if (filter.active) "Nothing in the album matches that." else "Nothing to show yet."
                                ExploreKind.SEARCH -> if (filter.words.isBlank()) "Type what to look for, then tap Search." else "Nothing matches “${filter.words}”."
                                ExploreKind.FAVOURITES -> if (family) "Nobody in the family has marked a favorite yet." else "You have no favorites yet. Mark a photo with the heart and it will be here."
                                ExploreKind.UNASSIGNED -> if (filter.active) "Nothing here matches that. Try fewer words, or clear the search." else "Every photo is on a trip."
                                ExploreKind.ON_THIS_DAY -> "Nothing was taken on this day in earlier years."
                            },
                        )
                    }
                    if (kind == ExploreKind.SEARCH && all.isNotEmpty()) Text(if (all.size == 1) "1 match." else "${all.size} matches.", style = MaterialTheme.typography.bodySmall)
                }
            }
            for ((key, ofPart) in parts) {
                if (grouping != Grouping.IN_ORDER) {
                    item(key = "part-$key", span = { GridItemSpan(maxLineSpan) }, contentType = "part") {
                        Text(Exploring.groupLabel(key, grouping), fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 10.dp))
                    }
                }
                items(ofPart, key = { it.id }, contentType = { "item" }) { entry ->
                    val picked = entry.id in chosen
                    Box(
                        Modifier.aspectRatio(1f).background(Color(0xFFE6E9EE)).tileTap(selecting, picked, choosable = entry.mine) {
                            if (selecting) chosen = if (picked) chosen - entry.id else chosen + entry.id
                            else viewing = shown.indexOfFirst { it.id == entry.id }.coerceAtLeast(0)
                        },
                    ) {
                        AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = tileDescription(entry))
                        if (picked) Box(Modifier.fillMaxSize().background(Color(0x661F3A5F)))
                        if (selecting && !entry.mine) Box(Modifier.fillMaxSize().background(Color(0x99FFFFFF)))
                        val mark = when {
                            picked -> "✓ Chosen"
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
            OutlinedButton(modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp), onClick = { choosingWhere = true }) {
                Text(Helpers.filingLine(filing, byDate = false), maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            problem?.let { Text(it, color = Rust, modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp).announced()) }
            Button(
                modifier = Modifier.fillMaxWidth().padding(12.dp),
                enabled = !busy && chosen.isNotEmpty() && filing.chosen,
                onClick = {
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
                Text(
                    when {
                        busy -> "Putting them there…"
                        chosen.isEmpty() -> "Choose photos"
                        !filing.chosen -> "Say where ${chosen.size} should go"
                        else -> "Put ${chosen.size} there"
                    },
                )
            }
        }
    }
}

/** The front page's ways into the whole album, two to a row. */
@Composable
internal fun ExploreButtons(onExplore: (ExploreKind) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (row in listOf(listOf(ExploreKind.TIMELINE, ExploreKind.SEARCH), listOf(ExploreKind.FAVOURITES, ExploreKind.ON_THIS_DAY), listOf(ExploreKind.UNASSIGNED))) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (kind in row) {
                    OutlinedButton(modifier = Modifier.weight(1f), onClick = { onExplore(kind) }) { Text(kind.title, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
            }
        }
    }
}
