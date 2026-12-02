package com.cieply.album

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DateRangePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDateRangePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.concurrent.ConcurrentHashMap

/**
 * Where this phone's photos were taken, found by looking inside each one and remembered in the app's own storage so a
 * second look is quick. Nothing of it leaves the phone: it is only for narrowing what "Choose what to add" shows.
 */
object PhotoPlaces {
    private const val FILE = "photo-places.txt"
    private val NOWHERE = LatLng(Double.NaN, Double.NaN)
    private val known = ConcurrentHashMap<String, LatLng>()
    @Volatile private var loaded = false

    private fun file(context: Context) = File(context.filesDir, FILE)

    @Synchronized
    private fun load(context: Context) {
        if (loaded) return
        try {
            file(context).takeIf { it.exists() }?.forEachLine { line ->
                PickFilters.readPlaceLine(line)?.let { (key, place) -> known[key] = place ?: NOWHERE }
            }
        } catch (e: Exception) {
            // Unreadable: the places are looked for again.
        }
        loaded = true
    }

    private fun placeFor(key: String): LatLng? = known[key]?.takeIf { it !== NOWHERE && !it.lat.isNaN() }

    /**
     * Finds where each of `items` was taken: those already known at once, the rest a handful at a time, and tells
     * `onFound` (on the main thread) what each batch found and how many have been looked at so far.
     */
    suspend fun find(context: Context, items: List<GridItem>, onFound: (Map<String, LatLng?>, Int) -> Unit) {
        withContext(Dispatchers.IO) { load(context) }
        val ready = items.filter { known.containsKey(it.key) }
        var done = ready.size
        onFound(ready.associate { it.key to placeFor(it.key) }, done)
        val wanted = items.filter { !known.containsKey(it.key) }
        if (wanted.isEmpty()) return
        for (batch in wanted.chunked(24)) {
            val found = withContext(Dispatchers.IO) {
                coroutineScope {
                    ensureActive()
                    batch.map { item -> async { item.key to Media.placeOf(context, item) } }.awaitAll()
                }
            }
            withContext(Dispatchers.IO) {
                for ((key, place) in found) known[key] = place ?: NOWHERE
                try {
                    file(context).appendText(found.joinToString("") { (key, place) -> PickFilters.placeLine(key, place) + "\n" })
                } catch (e: Exception) {
                    // Not remembered this time: looked for again next time.
                }
            }
            done += batch.size
            onFound(found.toMap(), done)
        }
    }
}

/**
 * "Show only some photos": which days, and near which place. `trip` is where the photos are going, whose days are
 * offered first. `onApply` is given what was chosen; Back leaves it as it was.
 */
@Composable
internal fun PickFilterPage(api: AlbumApi, start: PickFilter, trip: Trip?, onApply: (PickFilter) -> Unit, onBack: () -> Unit) {
    var draft by remember { mutableStateOf(start) }
    var calendar by remember { mutableStateOf(false) }
    var choosingEvent by remember { mutableStateOf(false) }
    var words by remember { mutableStateOf("") }
    var found by remember { mutableStateOf<List<NamedPlace>?>(null) }
    var looking by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val today = remember { LocalDate.now() }
    val tripDays = remember(trip) { PickFilters.tripDays(trip) }
    BackHandler(onBack = onBack)

    val look: () -> Unit = {
        val q = words.trim()
        if (q.length < 2) {
            problem = "Type at least two letters of the place's name."
        } else {
            looking = true
            problem = null
            found = null
            scope.launch {
                try {
                    val body = withContext(Dispatchers.IO) { api.getJson("/api/geocode?q=" + Helpers.encodeFileName(q)) }
                    if (PickFilters.lookupOff(body)) problem = "Looking up places is switched off on the album."
                    else found = PickFilters.places(body)
                } catch (e: Exception) {
                    problem = reachProblem(e)
                } finally {
                    looking = false
                }
            }
        }
    }

    if (calendar) {
        DaysDialog(draft.from ?: tripDays?.from, draft.to ?: tripDays?.to, onChosen = { from, to -> draft = PickFilters.chosen(from, to, draft) }, onClose = { calendar = false })
    }

    if (choosingEvent) {
        EventsPage(onPick = { draft = PickFilters.fromEvent(it, draft); choosingEvent = false }, onBack = { choosingEvent = false })
        return
    }

    Page("Show only some photos", onBack) {
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            SectionTitle("When were they taken?")
            Line("Any day", chosen = draft.days == Days.ANY) { draft = PickFilters.recent(Days.ANY, today, draft) }
            if (tripDays != null) {
                Line("The trip's days", PickFilters.daysText(tripDays.from, tripDays.to), chosen = draft.days == Days.TRIP) {
                    draft = draft.copy(days = Days.TRIP, from = tripDays.from, to = tripDays.to, zone = tripDays.zone, event = null)
                }
            }
            Line("Today", chosen = draft.days == Days.TODAY) { draft = PickFilters.recent(Days.TODAY, today, draft) }
            Line("The last 7 days", chosen = draft.days == Days.WEEK) { draft = PickFilters.recent(Days.WEEK, today, draft) }
            Line("The last 30 days", chosen = draft.days == Days.MONTH) { draft = PickFilters.recent(Days.MONTH, today, draft) }
            Line(
                "Choose days on a calendar",
                if (draft.days == Days.CHOSEN) PickFilters.daysText(draft.from, draft.to) + ". Tap to change." else "Pick the first and the last day.",
                chosen = draft.days == Days.CHOSEN,
            ) { calendar = true }
            Line(
                "From an event in my calendar",
                if (draft.days == Days.EVENT) PickFilters.daysWords(draft) + ". Tap to change." else "A birthday, a holiday or a visit in your calendar: its days.",
                chosen = draft.days == Days.EVENT,
            ) { choosingEvent = true }

            SectionTitle("Where were they taken?", Modifier.padding(top = 12.dp))
            Line("Anywhere", chosen = draft.near == null) { draft = draft.copy(near = null) }
            draft.near?.let { place -> Line(PickFilters.shortName(place.label), place.label, chosen = true) {} }
            Hint("Look up a town, a park or an address, then tap the right one.")
            SearchField(words, { words = it }, "Look up a place", Modifier.fillMaxWidth(), onSearch = look)
            Button(onClick = look, enabled = !looking) { Text("Look it up") }
            if (looking) Progress("Looking it up…")
            problem?.let { Problem(it) }
            found?.let { places ->
                if (places.isEmpty()) Hint("Nothing was found by that name. Try fewer words, or add the state or country.")
                for (place in places) {
                    Line(PickFilters.shortName(place.label), place.label, chosen = draft.near == place) {
                        draft = draft.copy(near = place)
                        found = null
                        words = ""
                    }
                }
            }
            if (draft.near != null) {
                SectionTitle("How near to it?", Modifier.padding(top = 12.dp))
                EvenRows(
                    PickFilters.MILES.map { miles ->
                        cell { m -> ChoiceChip("Within ${PickFilters.milesText(miles)}", draft.miles == miles, m) { draft = draft.copy(miles = miles) } }
                    },
                    narrow = 2,
                    wide = 5,
                )
                Hint("Only photos with their place saved inside them can be found this way. The phone looks inside each one, so choosing days too makes it quicker.")
            }
        }
        BottomPanel {
            Hint(PickFilters.summary(draft))
            Button(onClick = { onApply(draft) }) { Text("Show these photos") }
            if (start.active || draft.active) OutlinedButton(onClick = { onApply(PickFilters.NONE) }) { Text("Show all photos") }
        }
    }
}

/** The calendar for choosing the first and last day. It counts days in UTC whatever the phone's zone, so days go in and come out that way. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DaysDialog(from: LocalDate?, to: LocalDate?, onChosen: (LocalDate, LocalDate) -> Unit, onClose: () -> Unit) {
    fun ms(day: LocalDate?) = day?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli()
    fun day(ms: Long) = Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate()
    val state = rememberDateRangePickerState(initialSelectedStartDateMillis = ms(from), initialSelectedEndDateMillis = ms(to), initialDisplayedMonthMillis = ms(to ?: from))
    DatePickerDialog(
        onDismissRequest = onClose,
        confirmButton = {
            Button(
                modifier = Modifier,
                enabled = state.selectedStartDateMillis != null,
                onClick = {
                    val first = state.selectedStartDateMillis
                    if (first != null) onChosen(day(first), day(state.selectedEndDateMillis ?: first))
                    onClose()
                },
            ) { Text("OK") }
        },
        dismissButton = { OutlinedButton(modifier = Modifier, onClick = onClose) { Text("Cancel") } },
    ) {
        DateRangePicker(
            state = state,
            modifier = Modifier.weight(1f),
            title = { Text("Tap the first day, then the last", Modifier.padding(start = 24.dp, end = 12.dp, top = 16.dp)) },
        )
    }
}
