package com.cieply.album

import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items as listItems
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.text.style.TextAlign
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/*
 * The album itself in the app: its trips and collections, what is in each, one photo at a time, and the making of a
 * trip, an activity or a collection and the putting of photos on them, as the website does these.
 */


/** Asks the album something off the main thread. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> asking(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(reachProblem(e))
    null
}

private fun dayOfMs(ms: Long): LocalDate = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).toLocalDate()

private fun parseDay(day: String): LocalDate? = try {
    LocalDate.parse(day)
} catch (e: Exception) {
    null
}

/** When an activity starts, from the album's "2025-08-12T15:04": "Tue, Aug 12, 2025, 3:04 PM". */
private fun whenText(wall: String): String = try {
    val at = LocalDateTime.parse(wall)
    "${dayText(at.toLocalDate())}, ${timeText(at.toLocalTime())}"
} catch (e: Exception) {
    wall.replace('T', ' ')
}

/** The zone a trip's clock runs in, as the album names it; the phone's own when the album has not said. */
private fun zoneOf(trip: Trip): ZoneId = try {
    if (trip.timezone.isBlank()) ZoneId.systemDefault() else ZoneId.of(trip.timezone)
} catch (e: Exception) {
    ZoneId.systemDefault()
}

/** What a screen reader says for a tile in a grid of photos: "Photo 3 of 30, Tue, Aug 12, 2025, Wellfleet, On the beach". */
internal fun tileDescription(item: AlbumItem, at: Int = -1, of: Int = 0): String = PeopleJson.tileWords(item, at, of)

/**
 * What a tap on a grid's tile does, said as such to a screen reader: it opens the photo, or, while photos are being
 * chosen, it chooses this one or lets it go.
 */
internal fun Modifier.tileTap(selecting: Boolean, picked: Boolean, choosable: Boolean, onTap: () -> Unit): Modifier =
    if (selecting) selectable(selected = picked, enabled = choosable, role = Role.Checkbox, onClick = onTap)
    else clickable(onClickLabel = "open", role = Role.Button, onClick = onTap)

/** One page of a trip's or a collection's photos. `from` is the `next` the page before gave; null for the first. */
internal fun AlbumApi.placePage(kind: String, slug: String, from: String?): ItemPage {
    val trip = kind == "trip"
    val query = if (from.isNullOrEmpty()) "" else "?${if (trip) "cursor" else "from"}=${java.net.URLEncoder.encode(from, "UTF-8")}"
    return try {
        AlbumJson.items(getJson("/api/v1/album/${if (trip) "trips" else "collections"}/$slug$query"))
    } catch (e: org.json.JSONException) {
        throw AlbumException("The album's photos could not be read.")
    }
}

/** The most of one trip or collection fetched, as before: past this the album's own pages are the way to see them. */
private const val MOST_IN_PLACE = 5000

/**
 * One of the things a trip's page does (Map, Cast, Share, More): a picture over its word, so four fit in a row on a
 * phone and the photos start sooner. `says` is what a screen reader calls it, when the word alone is not enough.
 */
@Composable
private fun PlaceAction(icon: ImageVector, label: String, modifier: Modifier, says: String? = null, onClick: () -> Unit) {
    OutlinedButton(modifier = if (says == null) modifier else modifier.semantics { contentDescription = says }, contentPadding = PaddingValues(horizontal = 4.dp, vertical = 8.dp), onClick = onClick) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(24.dp))
            Text(label, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DayButton(label: String, day: LocalDate, modifier: Modifier = Modifier, onChange: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier, onClick = { open = true }) { Text("$label ${dayText(day)}".trim(), maxLines = 1) }
    if (open) {
        // The picker counts days in UTC whatever the phone's zone is, so the day goes in and comes out that way.
        val state = rememberDatePickerState(initialSelectedDateMillis = day.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(
            onDismissRequest = { open = false },
            confirmButton = {
                Button(onClick = {
                    state.selectedDateMillis?.let { onChange(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) }
                    open = false
                }) { Text("OK") }
            },
            dismissButton = { OutlinedButton(onClick = { open = false }) { Text("Cancel") } },
        ) { DatePicker(state = state) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeButton(hour: Int, minute: Int, modifier: Modifier = Modifier, onChange: (Int, Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier, onClick = { open = true }) { Text(Helpers.clock(hour, minute), maxLines = 1) }
    if (open) {
        val state = rememberTimePickerState(initialHour = hour, initialMinute = minute, is24Hour = false)
        AlertDialog(
            onDismissRequest = { open = false },
            confirmButton = { Button(onClick = { onChange(state.hour, state.minute); open = false }) { Text("OK") } },
            dismissButton = { OutlinedButton(onClick = { open = false }) { Text("Cancel") } },
            text = { TimePicker(state = state) },
        )
    }
}

@Composable
private fun Chip(label: String, chosen: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) = ChoiceChip(label, chosen, modifier, onClick = onClick)

/** Makes a trip. Its days start as the days of what is being put on it, when anything is. */
@Composable
internal fun NewTripDialog(api: AlbumApi, span: Pair<Long, Long>?, onMade: (Trip) -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    var start by remember { mutableStateOf(span?.let { dayOfMs(it.first) } ?: LocalDate.now()) }
    var end by remember { mutableStateOf(span?.let { dayOfMs(it.second) } ?: LocalDate.now()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        // Typed words are not lost to a stray tap outside, and it stays until the album has answered.
        onDismissRequest = { if (!busy) onClose() },
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("New trip") },
        text = {
            // Scrolls when it does not all fit, and what went wrong is said first, where it is always in view.
            DialogBody {
                problem?.let { Problem(it) }
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                DayButton("From", start, Modifier.fillMaxWidth()) { start = it; if (end.isBefore(it)) end = it }
                DayButton("To", end, Modifier.fillMaxWidth()) { end = it; if (start.isAfter(it)) start = it }
                Hint("Only the family can see a new trip. Open it and tap Share to give relatives a link.")
            }
        },
        confirmButton = {
            Button(
                enabled = !busy && title.isNotBlank(),
                onClick = {
                    busy = true
                    scope.launch {
                        val made = asking({ problem = it }) { api.createTrip(title, start.toString(), end.toString(), ZoneId.systemDefault().id) }
                        busy = false
                        if (made != null) onMade(made)
                    }
                },
            ) { Text(if (busy) "Making…" else "Make the trip") }
        },
        dismissButton = { OutlinedButton(enabled = !busy, onClick = onClose) { Text("Cancel") } },
    )
}

/** Makes an activity on a trip. Its hours start as those of what is being put on it, when anything is. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NewOutingDialog(api: AlbumApi, trip: Trip, kinds: List<OutingKind>, span: Pair<Long, Long>?, onMade: (Outing) -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    // The album reads an activity's times as the clock's where the trip was, so the photos' moments are put on that clock.
    val zone = remember(trip.timezone) { zoneOf(trip) }
    val from = span?.let { Instant.ofEpochMilli(it.first).atZone(zone) }
    // A minute past the last one, so that the last photo falls inside it.
    val to = span?.let { Instant.ofEpochMilli(it.second).atZone(zone).plusMinutes(1) }
    val firstDay = from?.toLocalDate() ?: parseDay(trip.startDate) ?: LocalDate.now()
    var title by remember { mutableStateOf("") }
    var kind by remember { mutableStateOf("OTHER") }
    var startDay by remember { mutableStateOf(firstDay) }
    var startHour by remember { mutableIntStateOf(from?.hour ?: 9) }
    var startMinute by remember { mutableIntStateOf(from?.minute ?: 0) }
    var endDay by remember { mutableStateOf(to?.toLocalDate() ?: firstDay) }
    var endHour by remember { mutableIntStateOf(to?.hour ?: 12) }
    var endMinute by remember { mutableIntStateOf(to?.minute ?: 0) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("New activity on ${trip.title}") },
        text = {
            // Scrolls when it does not all fit, and what went wrong is said first, where it is always in view.
            DialogBody {
                problem?.let { Problem(it) }
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (kinds.isNotEmpty()) {
                    // Wraps onto as many rows as it needs, so every kind is in view.
                    EvenRows(kinds.map { k -> cell { m -> Chip(k.label, k.type == kind, m) { kind = k.type } } }, narrow = 2, wide = 2)
                }
                SectionTitle("Starts")
                // The day and the time side by side, or one under the other at a large font.
                ButtonRow(
                    Modifier,
                    share(2f) { m -> DayButton("", startDay, m) { startDay = it; if (endDay.isBefore(it)) endDay = it } },
                    share(1f) { m -> TimeButton(startHour, startMinute, m) { h, m2 -> startHour = h; startMinute = m2 } },
                )
                SectionTitle("Ends")
                ButtonRow(
                    Modifier,
                    share(2f) { m -> DayButton("", endDay, m) { endDay = it } },
                    share(1f) { m -> TimeButton(endHour, endMinute, m) { h, m2 -> endHour = h; endMinute = m2 } },
                )
                Hint("Times are the clock's where the trip was. Photos taken on the trip in these hours are put on the activity.")
            }
        },
        confirmButton = {
            Button(
                enabled = !busy && title.isNotBlank(),
                onClick = {
                    busy = true
                    scope.launch {
                        val made = asking({ problem = it }) {
                            api.createOuting(trip.id, title, kind, Helpers.wallTime(startDay, startHour, startMinute), Helpers.wallTime(endDay, endHour, endMinute))
                        }
                        busy = false
                        if (made != null) onMade(made)
                    }
                },
            ) { Text(if (busy) "Making…" else "Make the activity") }
        },
        dismissButton = { OutlinedButton(enabled = !busy, onClick = onClose) { Text("Cancel") } },
    )
}

@Composable
internal fun NewCollectionDialog(api: AlbumApi, onMade: (CollectionName) -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("New collection") },
        text = {
            DialogBody {
                problem?.let { Problem(it) }
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Hint("A collection gathers photos from any trips, such as \"Christmas mornings\". Only the family can see a new one; Share on its page gives relatives a link.")
            }
        },
        confirmButton = {
            Button(
                enabled = !busy && title.isNotBlank(),
                onClick = {
                    busy = true
                    scope.launch {
                        val made = asking({ problem = it }) { api.createCollection(title) }
                        busy = false
                        if (made != null) onMade(made)
                    }
                },
            ) { Text(if (busy) "Making…" else "Make the collection") }
        },
        dismissButton = { OutlinedButton(enabled = !busy, onClick = onClose) { Text("Cancel") } },
    )
}

private enum class Choosing { WHERE, TRIP, OUTING, COLLECTION, NEW_TRIP, NEW_OUTING, NEW_COLLECTION }

/**
 * Where photos go: a trip, one of its activities, a collection, or any of them, each chosen from the album's own or
 * made here. `byDate` is for sending from the phone, where no trip means the album files each one by its date.
 * `span` is the first and last moments of what is being put there, which a new trip or activity starts from.
 */
@Composable
internal fun FilingDialog(api: AlbumApi, filing: Filing, byDate: Boolean, span: Pair<Long, Long>?, onChange: (Filing) -> Unit, onClose: () -> Unit, tripOnly: Boolean = false) {
    var at by remember { mutableStateOf(Choosing.WHERE) }
    var problem by remember { mutableStateOf<String?>(null) }
    var trips by remember { mutableStateOf<List<Trip>?>(null) }
    var collections by remember { mutableStateOf<List<CollectionName>?>(null) }
    var outings by remember { mutableStateOf<TripOutings?>(null) }
    // "Try again" asks for whatever could not be fetched once more.
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(api, again) {
        trips = asking({ problem = it }) { api.trips() } ?: trips ?: emptyList()
        collections = asking({ if (it != null) problem = it }) { api.collections() } ?: collections ?: emptyList()
    }
    val tripId = filing.trip?.id
    LaunchedEffect(tripId, again) {
        outings = null
        if (tripId != null) outings = asking({ if (it != null) problem = it }) { api.outings(tripId) } ?: TripOutings(emptyList(), emptyList(), false)
    }

    val trip = filing.trip
    when (at) {
        Choosing.NEW_TRIP -> return NewTripDialog(api, span, onMade = { trips = listOf(it) + (trips ?: emptyList()); onChange(filing.copy(trip = it, outing = null)); at = Choosing.WHERE }, onClose = { at = Choosing.TRIP })
        Choosing.NEW_OUTING -> if (trip != null) {
            return NewOutingDialog(
                api, trip, outings?.kinds ?: emptyList(), span,
                onMade = { made -> outings = outings?.let { it.copy(outings = it.outings + made) }; onChange(filing.copy(outing = made)); at = Choosing.WHERE },
                onClose = { at = Choosing.OUTING },
            )
        }
        Choosing.NEW_COLLECTION -> return NewCollectionDialog(api, onMade = { collections = (collections ?: emptyList()) + it; onChange(filing.copy(collection = it)); at = Choosing.WHERE }, onClose = { at = Choosing.COLLECTION })
        else -> {}
    }

    AlertDialog(
        onDismissRequest = onClose,
        confirmButton = {
            if (at == Choosing.WHERE) Button(onClick = onClose) { Text("Done") } else OutlinedButton(onClick = { at = Choosing.WHERE }) { Text("Back") }
        },
        title = {
            Text(
                when (at) {
                    Choosing.TRIP -> "Which trip?"
                    Choosing.OUTING -> "Which activity?"
                    Choosing.COLLECTION -> "Which collection?"
                    else -> "Where do they go?"
                },
            )
        },
        text = {
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                problem?.let { said -> item { Column(Modifier.padding(vertical = 8.dp)) { TryAgain(said) { again++ } } } }
                when (at) {
                    Choosing.TRIP -> {
                        // A route goes to a trip and becomes an activity of its own there (see Garmin.kt), so a trip it must be.
                        if (!tripOnly) item {
                            if (byDate) Line("Let the album decide", "Each one goes to the trip its date falls on.", trip == null) { onChange(filing.copy(trip = null, outing = null)); at = Choosing.WHERE }
                            else Line("No trip", "Leave them on the trip they are on.", trip == null) { onChange(filing.copy(trip = null, outing = null)); at = Choosing.WHERE }
                        }
                        item { Line("New trip", icon = AlbumIcons.Add) { at = Choosing.NEW_TRIP } }
                        val list = trips
                        if (list == null) item { Text("Fetching the album's trips…", modifier = Modifier.padding(vertical = 8.dp)) }
                        // For a route, the trips this member may add one to come first; the others say why not.
                        else listItems(if (tripOnly) list.sortedByDescending { it.canAddRoute } else list, key = { it.id }) { t ->
                            val days = Helpers.tripDays(t.startDate, t.endDate)
                            Line(t.title, if (tripOnly && !t.canAddRoute) "$days · Only whoever made this trip, or ${AlbumAdmin.called("an admin")}, can add a route." else days, trip?.id == t.id) {
                                onChange(if (trip?.id == t.id) filing else filing.copy(trip = t, outing = null))
                                at = Choosing.WHERE
                            }
                        }
                    }
                    Choosing.OUTING -> {
                        item { Line("No activity", "The album puts each one on an activity by the time it was taken.", filing.outing == null) { onChange(filing.copy(outing = null)); at = Choosing.WHERE } }
                        val found = outings
                        when {
                            found == null -> item { Text("Fetching the trip's activities…", modifier = Modifier.padding(vertical = 8.dp)) }
                            found.canAdd -> item { Line("New activity", icon = AlbumIcons.Add) { at = Choosing.NEW_OUTING } }
                            else -> item { Text("Only whoever made this trip, or ${AlbumAdmin.called("an admin")}, can add an activity to it.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 8.dp)) }
                        }
                        if (found != null) listItems(found.outings, key = { it.id }) { o ->
                            Line(o.title, listOf(o.label, whenText(o.start)).filter { it.isNotBlank() }.joinToString(" · "), filing.outing?.id == o.id) { onChange(filing.copy(outing = o)); at = Choosing.WHERE }
                        }
                    }
                    Choosing.COLLECTION -> {
                        item { Line("No collection", "", filing.collection == null) { onChange(filing.copy(collection = null)); at = Choosing.WHERE } }
                        item { Line("New collection", icon = AlbumIcons.Add) { at = Choosing.NEW_COLLECTION } }
                        val list = collections
                        if (list == null) item { Text("Fetching the album's collections…", modifier = Modifier.padding(vertical = 8.dp)) }
                        else listItems(list, key = { it.id }) { c ->
                            Line(c.title, "", filing.collection?.id == c.id) { onChange(filing.copy(collection = c)); at = Choosing.WHERE }
                        }
                    }
                    else -> {
                        item { Line("Trip", trip?.title ?: if (byDate) "The album decides by date" else "Not chosen") { at = Choosing.TRIP } }
                        if (!tripOnly) item {
                            if (trip == null) Line("Activity", "Choose a trip first") { at = Choosing.TRIP }
                            else Line("Activity", filing.outing?.title ?: "None") { at = Choosing.OUTING }
                        }
                        if (!tripOnly) item { Line("Collection", filing.collection?.title ?: "None") { at = Choosing.COLLECTION } }
                    }
                }
            }
        },
    )
}

/** A trip or a collection in a list: its cover, its name, its days and how much is in it. */
@Composable
internal fun PlaceCard(api: AlbumApi, show: Show, onClick: () -> Unit) {
    Card(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).clickable(onClickLabel = "open", role = Role.Button, onClick = onClick)) {
        // The cover is as tall as the words beside it turn out to be, so it always fills its end of the card.
        Box {
            Box(Modifier.matchParentSize()) {
                Box(Modifier.width(96.dp).fillMaxHeight().background(Pale)) {
                    // The name beside it says what this is, so the picture itself is not read out.
                    show.cover?.let { AlbumPicture(api, it, Modifier.fillMaxSize(), ContentScale.Crop) }
                }
            }
        Row(Modifier.heightIn(min = 96.dp).padding(start = 96.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(horizontal = 14.dp, vertical = 10.dp)) {
                Text(show.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (show.detail.isNotEmpty()) Hint(show.detail)
                Hint(if (show.items == 1) "1 photo or video" else "${show.items} photos and videos")
            }
            Icon(AlbumIcons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(end = 10.dp).size(24.dp))
        }
        }
    }
}

/**
 * The album's trips and collections, to open one, and the making of a new one. It is the bottom bar's "Trips":
 * `frame` is the bar it sits in.
 */
@Composable
internal fun BrowseScreen(api: AlbumApi, onOpen: (Show) -> Unit, frame: @Composable (@Composable () -> Unit) -> Unit = { it() }) {
    // Which of the two lists is in view. Collections had to be scrolled to past every trip; now they are one tap away.
    // It, and the place in the list, are kept when a trip is opened and Back pressed (Navigation.kt).
    var collections by rememberSaveable { mutableStateOf(false) }
    val grid = rememberLazyGridState()
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    // The list as last fetched is drawn at once (so the list opens where it was left), and asked for again meanwhile.
    var shows by remember { mutableStateOf(Kept.shows) }
    var making by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(api, again) {
        problem = null
        shows = asking({ problem = it }) { api.shows("trip") + api.shows("collection") }?.also { Kept.shows = it } ?: shows ?: emptyList()
    }
    when (making) {
        "trip" -> NewTripDialog(api, null, onMade = { making = null; said = "Made the trip ${it.title}."; again++ }, onClose = { making = null })
        "collection" -> NewCollectionDialog(api, onMade = { making = null; said = "Made the collection ${it.title}."; again++ }, onClose = { making = null })
    }
    val list = shows
    val kind = if (collections) "collection" else "trip"
    val ofKind = (list ?: emptyList()).filter { it.kind == kind }
    frame {
        Page("Trips", onBack = null, wide = true) {
            Segmented(listOf("Trips", "Collections"), if (collections) 1 else 0, Modifier.align(Alignment.CenterHorizontally).padding(horizontal = ScreenEdge).widthIn(max = ReadingWidth)) { collections = it == 1 }
            // As many to a row as fit comfortably: one on a phone, two or three on a tablet.
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 340.dp),
                state = grid,
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Column(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        said?.let { Said(it) }
                        if (list != null) problem?.let { failed -> TryAgain(failed) { again++ } }
                        if (list == null) Progress("Fetching the album's trips and collections…")
                        if (list != null && ofKind.isEmpty() && problem == null) Text(if (collections) "The album has no collections yet." else "The album has no trips yet.", modifier = Modifier.padding(vertical = 12.dp))
                    }
                }
                items(ofKind, key = { "${it.kind}-${it.slug}" }) { show -> PlaceCard(api, show) { onOpen(show) } }
                // Making a new one is for the few who do it: after the list, not before it.
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                        OutlinedButton(modifier = Modifier.padding(top = 8.dp, bottom = 16.dp).widthIn(max = ReadingWidth).fillMaxWidth(), onClick = { making = kind }) {
                            ButtonIcon(AlbumIcons.Add)
                            Text(if (collections) "New collection" else "New trip")
                        }
                    }
                }
            }
        }
    }
}

/**
 * One photo at a time, swiped through, with what is written on it. When something about a photo was changed while
 * looking (its words, the trash, a favorite), `onChanged` is told as the viewer closes, with the album's new account
 * of each photo whose words or trash changed, so the grid behind can show it.
 *
 * `more` says the album has more photos than `items` so far; `onNearEnd` is asked for them when the photo being looked
 * at comes near the end of those, and `items` then grows under the viewer, which stays on the same photo.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Viewer(
    api: AlbumApi,
    baseUrl: String,
    items: List<AlbumItem>,
    first: Int,
    title: String?,
    onClose: () -> Unit,
    onChanged: (Map<String, PhotoDetails>) -> Unit = {},
    more: Boolean = false,
    onNearEnd: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var sending by remember { mutableStateOf<AlbumItem?>(null) }
    sending?.let { one -> SendDialog(api, listOf(one), title, onClose = { _ -> sending = null }) }
    // The Details sheet, and what the album says about an item after a change made there, so the viewer shows it.
    var details by remember { mutableStateOf<AlbumItem?>(null) }
    var changed by remember { mutableStateOf(mapOf<String, PhotoDetails>()) }
    // This member's heart on each photo looked at, as the album last said it.
    var hearts by remember { mutableStateOf(mapOf<String, Heart>()) }
    var heartsChanged by remember { mutableStateOf(false) }
    // Counts the taps on the heart, so that an answer asked for before a tap does not undo it.
    val heartTaps = remember { intArrayOf(0) }
    details?.let { one ->
        PhotoDetailsDialog(
            api, one,
            onChanged = {
                changed = changed + (it.id to it)
                // The heart can be changed in Details too, and the one here keeps in step with it.
                val before = hearts[it.id]
                if (before != null && before.mine != it.heart.mine) heartsChanged = true
                hearts = hearts + (it.id to it.heart)
            },
            onClose = { details = null },
        )
    }
    // Showing on a television, from the photo that was up when Cast was tapped.
    var casting by remember { mutableStateOf<Int?>(null) }
    // A television that is connected follows the photo being looked at, here and from anywhere else in the album.
    val caster = remember { Casting.ready(context, baseUrl) }
    val tv by caster.connected.collectAsState()
    val tvPlaying by ShowPlayer.playing.collectAsState()
    val tvSlide by ShowPlayer.current.collectAsState()
    val tvReached by ShowPlayer.onTv.collectAsState()
    val ids = remember(items) { items.map { it.id } }
    var heartBusy by remember { mutableStateOf(false) }
    var heartProblem by remember { mutableStateOf<String?>(null) }
    val pager = rememberPagerState(initialPage = first.coerceIn(0, (items.size - 1).coerceAtLeast(0))) { items.size }
    val close = {
        if (changed.isNotEmpty() || heartsChanged) onChanged(changed)
        onClose()
    }
    val settledId = items.getOrNull(pager.settledPage)?.id
    val detailsOpen = details != null
    // Asked once the photo has come to rest, and again after Details closes, where the heart can be changed too.
    LaunchedEffect(settledId, detailsOpen) {
        heartProblem = null
        if (settledId == null || detailsOpen) return@LaunchedEffect
        delay(250)
        try {
            val taps = heartTaps[0]
            val heart = withContext(Dispatchers.IO) { api.photoDetails(settledId).photo.heart }
            // The heart was tapped while this was being asked: what the tap made of it stands, not this older answer.
            if (heartTaps[0] != taps) return@LaunchedEffect
            val before = hearts[settledId]
            if (before != null && before.mine != heart.mine) heartsChanged = true
            hearts = hearts + (settledId to heart)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // The heart is drawn empty until the album says otherwise; tapping it still marks the photo.
        }
    }
    casting?.let { from ->
        CastPhotos(api, baseUrl, title ?: "Photos", ids, from, onClose = {
            casting = null
            // The remote may have moved on: the photo here is brought to the one on the television.
            val at = ids.indexOf(ShowPlayer.current.value?.id)
            if (tv != null && at >= 0) scope.launch { pager.scrollToPage(at) }
        })
    }
    val remoteOpen = casting != null
    LaunchedEffect(tv, settledId, remoteOpen) {
        if (tv == null || settledId == null || remoteOpen) return@LaunchedEffect
        // Not every photo swiped past is sent: only the one the member stops on.
        delay(350)
        try {
            val slide = Casting.slideFor(api, ids, ids.indexOf(settledId)) ?: return@LaunchedEffect
            ShowPlayer.list(Casting.known(ids))
            ShowPlayer.show(slide)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // The album could not be asked: the television keeps what it has.
        }
    }
    // While the photos play by themselves on the television, the one here keeps step with it.
    LaunchedEffect(tvSlide?.id, tvPlaying) {
        val at = ids.indexOf(tvSlide?.id)
        if (tv != null && tvPlaying && !remoteOpen && at >= 0 && at != pager.currentPage) pager.animateScrollToPage(at)
    }
    // The photos after these are asked for a few before the end, so Next never seems to be the last. Not once one
    // has gone to the trash here: the album would count the next ones from a list that is now shorter.
    val askForMore by rememberUpdatedState(onNearEnd)
    val trashedHere = changed.values.any { it.trashed }
    LaunchedEffect(pager.currentPage, items.size, more, trashedHere) {
        if (more && !trashedHere && pager.currentPage >= items.size - 6) askForMore?.invoke()
    }
    // Should the list grow anywhere but at its end, the viewer stays on the photo it was showing.
    val lookingAt = remember { arrayOf<String?>(null) }
    LaunchedEffect(pager.currentPage) { lookingAt[0] = items.getOrNull(pager.currentPage)?.id }
    LaunchedEffect(items) {
        val id = lookingAt[0] ?: return@LaunchedEffect
        val at = items.indexOfFirst { it.id == id }
        if (at >= 0 && at != pager.currentPage) pager.scrollToPage(at)
    }

    // Full screen: the bars step aside and the photo has the whole screen. A tap on the photo, the button in its
    // corner, or Back brings them again. Not saved with the screen: which photo is open is not either, so a saved
    // "hidden" would be handed to the next photo opened, which would then open with no buttons. (Turning the phone
    // does not start the screen again, so nothing is lost by that.)
    var bars by remember { mutableStateOf(true) }
    val zoom = remember { Zoom() }
    LaunchedEffect(pager.currentPage) { zoom.reset() }
    FullScreenWindow(!bars)
    BackHandler { if (!bars) bars = true else close() }

    val config = LocalConfiguration.current
    // A phone on its side: the photo takes the width, and what is said and done about it goes in a column beside it.
    val sideways = config.screenWidthDp > config.screenHeightDp && config.screenHeightDp < 480
    val item = items.getOrNull(pager.currentPage)?.let { withDetails(it, changed[it.id]) }
    // Whether this photo is really the one on the TV, as the TV says (see `ShowPlayer.onTv`), not merely that one is connected.
    val onThis = tv != null && tvSlide?.id == items.getOrNull(pager.currentPage)?.id
    val tvWords = when {
        tv == null -> ""
        !onThis || tvReached == ShowPlayer.OnTv.FAILED -> " · not on the TV"
        tvReached == ShowPlayer.OnTv.SHOWING -> " · on $tv"
        else -> " · sending to the TV…"
    }
    // Read out when it changes, except while the TV is playing by itself: then it would talk over everything.
    val counter = "${pager.currentPage + 1} of ${items.size}" + (if (more) " so far" else "") + tvWords

    val topRow: @Composable () -> Unit = {
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = close, modifier = Modifier.padding(start = 4.dp).size(56.dp)) { Icon(AlbumIcons.Back, contentDescription = "Back", tint = Color.White, modifier = Modifier.size(28.dp)) }
            Text(counter, color = Color.White, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f).padding(start = 4.dp).then(if (tv != null && tvPlaying) Modifier else Modifier.announced()))
            ViewerAction(ViewerIcons.FullScreen, "Full screen", says = "Full screen: show only the photo", modifier = Modifier.widthIn(min = 88.dp)) { bars = false }
        }
    }

    val photoArea: @Composable (Modifier) -> Unit = { area ->
        Box(area.clipToBounds()) {
            HorizontalPager(state = pager, modifier = Modifier.fillMaxSize(), beyondViewportPageCount = 1, userScrollEnabled = !zoom.zoomed) { page ->
                val one = items[page]
                val here = page == pager.currentPage
                val gestures = if (one.video) Modifier.pointerInput(Unit) { detectTapGestures(onTap = { bars = !bars }) } else Modifier.zoomable(zoom) { bars = !bars }
                Box(Modifier.fillMaxSize().then(gestures), contentAlignment = Alignment.Center) {
                    val sized = if (here && !one.video) Modifier.graphicsLayer {
                        scaleX = zoom.scale
                        scaleY = zoom.scale
                        translationX = zoom.offset.x
                        translationY = zoom.offset.y
                    } else Modifier
                    Box(Modifier.fillMaxSize().then(sized), contentAlignment = Alignment.Center) {
                        AlbumPicture(api, one.medium, Modifier.fillMaxSize(), ContentScale.Fit, description = tileDescription(one), under = one.thumb, alone = true)
                        // Made bigger, the full-size copy is fetched and laid over the medium one once it has come.
                        val full = one.full
                        if (here && full != null && zoom.scale > Zooming.SHARPER) AlbumPicture(api, full, Modifier.fillMaxSize(), ContentScale.Fit, quiet = true)
                    }
                    if (one.video) ClipPlayer(api, one, active = here, modifier = Modifier.fillMaxSize())
                }
            }
            val onVideo = items.getOrNull(pager.currentPage)?.video == true
            if (bars) {
                // Swiping is not something every hand can do: an arrow at each side goes a photo at a time.
                // Beside a video they sit at the top, clear of its own Play button and slider along the bottom.
                if (pager.currentPage > 0) ViewerArrow(AlbumIcons.ChevronLeft, "Previous photo", Modifier.align(if (onVideo) Alignment.TopStart else Alignment.CenterStart)) { scope.launch { pager.animateScrollToPage(pager.currentPage - 1) } }
                if (pager.currentPage < items.size - 1) ViewerArrow(AlbumIcons.ChevronRight, "Next photo", Modifier.align(if (onVideo) Alignment.TopEnd else Alignment.CenterEnd)) { scope.launch { pager.animateScrollToPage(pager.currentPage + 1) } }
                // Pinching is not something every hand can do either: these make the photo bigger and smaller.
                if (!onVideo) {
                    Row(Modifier.align(Alignment.BottomCenter).padding(8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        ZoomButton(ViewerIcons.ZoomOut, "Smaller", "Make the photo smaller", enabled = zoom.zoomed) { zoom.smaller() }
                        ZoomButton(ViewerIcons.ZoomIn, "Bigger", "Make the photo bigger", enabled = zoom.scale < Zooming.MOST) { zoom.bigger() }
                    }
                }
            } else {
                // The way back from full screen, there to be seen and for TalkBack to find, small in its corner.
                ViewerArrow(ViewerIcons.FullScreenExit, "Show the buttons", Modifier.align(Alignment.TopEnd).statusBarsPadding()) { bars = true }
            }
        }
    }

    val about: @Composable (Int) -> Unit = { perRow ->
        if (item != null) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                // A long caption is cut at three lines, so the photo keeps its room; Details has all of it.
                (item.caption ?: item.title)?.let { Text(it, color = Color.White, style = MaterialTheme.typography.titleSmall, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 4.dp)) }
                val where = listOfNotNull(item.day?.let { Helpers.dayLabel(it, true) }, item.place).joinToString(" · ")
                if (where.isNotEmpty()) Text(where, color = LocalAlbumColors.current.softOnBlack, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 4.dp))
                if (changed[item.id]?.trashed == true) Text("In the trash: ${AlbumAdmin.called("an admin")} can put it back.", color = LocalAlbumColors.current.warnOnBlack, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 4.dp))
                heartProblem?.let { Text(it, color = LocalAlbumColors.current.warnOnBlack, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 4.dp).announced()) }
                // The heart, sending and the details are what most people want; they wrap onto as many rows as they
                // need, so nothing is ever off the side of the screen.
                val mine = hearts[item.id]?.mine == true
                val actions = buildList<@Composable (Modifier) -> Unit> {
                    add { cell -> ViewerAction(
                        if (mine) AlbumIcons.Heart else AlbumIcons.HeartOutline,
                        if (mine) "Favorited" else "Favorite",
                        says = if (mine) "One of my favorites. Tap to take it out." else "Mark as a favorite",
                        tint = if (mine) LocalAlbumColors.current.heartOnBlack else Color.White,
                        enabled = !heartBusy,
                        modifier = cell,
                        onClick = {
                            val id = item.id
                            val on = !mine
                            heartTaps[0]++
                            heartBusy = true
                            heartProblem = null
                            scope.launch {
                                try {
                                    val heart = withContext(Dispatchers.IO) { api.setFavourite(id, on) }
                                    hearts = hearts + (id to heart)
                                    heartsChanged = true
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    heartProblem = reachProblem(e)
                                } finally {
                                    heartBusy = false
                                }
                            }
                        },
                    ) }
                    add { cell -> ViewerAction(AlbumIcons.Send, "Send", says = "Send to another app", modifier = cell) { sending = item } }
                    add { cell -> ViewerAction(AlbumIcons.Info, "Details", modifier = cell) { details = item } }
                    add { cell -> WhoIsInItButton(api, item, cell) }
                    add { cell -> CommentsButton(api, item, cell) }
                    // Its page on the website is in Details, for the few who want it.
                    val showingHere = tv != null && tvSlide?.id == item.id && tvReached == ShowPlayer.OnTv.SHOWING
                    add { cell -> ViewerAction(AlbumIcons.Tv, if (showingHere) "On TV" else if (tv != null) "TV remote" else "Cast", says = if (showingHere) "Showing on $tv. Open the TV remote." else if (tv != null) "Not on the TV yet. Open the TV remote." else "Show on a TV", tint = if (showingHere) LocalAlbumColors.current.goodOnBlack else Color.White, modifier = cell) { casting = pager.currentPage } }
                }
                val across = if (perRow <= 0) actions.size else perRow
                Column(Modifier.fillMaxWidth().padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    for (row in actions.chunked(across)) {
                        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            for (action in row) action(Modifier.weight(1f).fillMaxHeight())
                            repeat(across - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }
    }

    val big = bigText()
    Box(Modifier.fillMaxSize().background(Color.Black).semantics { paneTitle = "Photo" }) {
        if (sideways) {
            Row(Modifier.fillMaxSize()) {
                photoArea(Modifier.weight(1f).fillMaxHeight())
                if (bars) {
                    Column(Modifier.width(if (big) 300.dp else 248.dp).fillMaxHeight().verticalScroll(rememberScrollState())) {
                        topRow()
                        about(2)
                    }
                }
            }
        } else {
            Column(Modifier.fillMaxSize()) {
                if (bars) topRow()
                photoArea(Modifier.weight(1f).fillMaxWidth())
                if (bars) {
                    // Never more than about half the screen, whatever the words' size: past that it scrolls, and the
                    // photo keeps the rest. Equal places to tap, three to a row on a phone (two with large letters)
                    // and all in one row where there is the width.
                    Column(Modifier.fillMaxWidth().heightIn(max = (config.screenHeightDp * 0.5f).dp).verticalScroll(rememberScrollState())) {
                        about(if (config.screenWidthDp >= 600 && !big) 0 else if (big) 2 else 3)
                    }
                }
            }
        }
    }
}

/**
 * Full screen hides the phone's own bars at the top and bottom as well; a swipe in from an edge shows them for a
 * moment. They come back when the viewer closes.
 */
@Composable
private fun FullScreenWindow(on: Boolean) {
    val view = LocalView.current
    DisposableEffect(on) {
        val window = (view.context as? android.app.Activity)?.window
        val bars = window?.let { WindowCompat.getInsetsController(it, view) }
        if (on && bars != null) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        }
        onDispose { bars?.show(WindowInsetsCompat.Type.systemBars()) }
    }
}

/** Bigger or Smaller, over the bottom of the photo: a picture and its word, on a dark pill that shows on any photo. */
@Composable
private fun ZoomButton(icon: ImageVector, label: String, says: String, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.clip(CircleShape).background(Color(0xCC000000)).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 8.dp).clearAndSetSemantics { contentDescription = says; if (!enabled) disabled() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val shade = if (enabled) Color.White else Color.White.copy(alpha = 0.5f)
        Icon(icon, contentDescription = null, tint = shade, modifier = Modifier.size(26.dp))
        Text(label, color = shade, style = MaterialTheme.typography.labelLarge, maxLines = 1)
    }
}

/** A round arrow at the side of the photo being looked at, to go to the one before or after without swiping. */
@Composable
private fun ViewerArrow(icon: ImageVector, says: String, modifier: Modifier, onClick: () -> Unit) {
    Box(modifier.padding(6.dp).size(52.dp).clip(CircleShape).background(Color(0x99000000)).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = says }, contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(32.dp))
    }
}

/**
 * One of the things that can be done with the photo being looked at: a picture with its word under it, white on the
 * viewer's black, and a place to tap big enough for any thumb. `says` is what a screen reader calls it when the word
 * alone would not be enough. With the phone's letters large the word takes a second line rather than being cut.
 */
@Composable
internal fun ViewerAction(icon: ImageVector, label: String, says: String = label, tint: Color = Color.White, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Column(
        modifier.clip(MaterialTheme.shapes.small).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .defaultMinSize(minHeight = 64.dp).padding(horizontal = 2.dp, vertical = 8.dp)
            .clearAndSetSemantics { contentDescription = says },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
    ) {
        Icon(icon, contentDescription = null, tint = if (enabled) tint else tint.copy(alpha = 0.5f), modifier = Modifier.size(28.dp))
        Text(label, color = Color.White, style = MaterialTheme.typography.labelSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

/**
 * One trip or one collection: its photos by day, each opened by a tap. "Send to another app" and "Move photos" turn
 * taps into choosing, and what is chosen is handed to another app, or put on a trip, an activity or a collection.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PlaceScreen(api: AlbumApi, baseUrl: String, show: Show, onBack: () -> Unit, onTv: (Show) -> Unit, onAdd: (Filing) -> Unit, onMap: (Show) -> Unit = {}, onReopen: (Show) -> Unit = {}) {
    val scope = rememberCoroutineScope()
    val grid = rememberLazyGridState()
    var problem by remember { mutableStateOf<String?>(null) }
    // What went wrong fetching the photos, which "Try again" asks for once more.
    var loadProblem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    // The "Are these on the right trip?" card's words and Undo, kept here rather than in the grid that draws it.
    val wrongTrip = remember(show.slug) { WrongTripState() }
    // What was fetched last time this trip was open is drawn at once, so going back to it finds it where it was left;
    // it is asked for again meanwhile (Navigation.kt).
    val keptKey = "place:${show.kind}:${show.slug}"
    var items by remember(keptKey) { mutableStateOf(Kept.get<List<AlbumItem>>(keptKey)) }
    var outings by remember(keptKey) { mutableStateOf(Kept.get<TripOutings>("$keptKey:outings")) }
    var viewing by remember { mutableStateOf<Int?>(null) }
    var selecting by remember { mutableStateOf(false) }
    // Choosing to send on, rather than to move: anybody's photo can be sent, only your own moved.
    var forSending by remember { mutableStateOf(false) }
    var sharingOpen by remember { mutableStateOf(false) }
    // The less used things, behind "More…".
    var moreOpen by remember { mutableStateOf(false) }
    // An activity's own page, opened from it (see Activities.kt), and the import of a route file into the trip.
    var outingPage by remember { mutableStateOf<String?>(null) }
    var importingTrack by remember { mutableStateOf(false) }
    var sendingNow by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    // Whether more were asked for than can be sent at once, so it is said.
    var full by remember { mutableStateOf(false) }
    var filing by remember { mutableStateOf(Filing()) }
    var choosingWhere by remember { mutableStateOf(false) }
    var makingOuting by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val isTrip = show.kind == "trip"
    val asTrip = Trip(show.id, show.title, show.startDate, show.endDate, show.timezone)

    // Whether more pages of photos are still coming after those already shown.
    var loadingRest by remember { mutableStateOf(false) }
    // Its words as the album gave them with the photos, which may be newer than the card it was opened from (a
    // description written on the website, or opened from somewhere that does not carry one). Forgotten when the page
    // is shown again as just saved, so what was saved shows straight away.
    var told by remember(show) { mutableStateOf<PlaceAbout?>(null) }
    val description = told.let { if (it != null) it.description else show.description }
    LaunchedEffect(api, show, again) {
        if (isTrip && show.id.isNotEmpty()) outings = asking({ }) { api.outings(show.id) } ?: outings
    }
    LaunchedEffect(api, show, again) {
        // The first page is shown as soon as it comes and the rest follow behind it a page at a time, so a big trip
        // shows its first photos at once. Fetched again (after a move, say), the photos in view stay until the new
        // list is whole, so the grid does not jump about; and leaving the page stops the fetching.
        val first = items == null
        val got = ArrayList<AlbumItem>()
        val seen = HashSet<String>()
        var from: String? = null
        var whole = false
        loadingRest = true
        try {
            while (got.size < MOST_IN_PLACE) {
                val page = asking({ loadProblem = it }) { api.placePage(show.kind, show.slug, from) } ?: break
                // The grid tells its tiles apart by id, so one the album gave twice is shown once.
                for (item in page.items) if (seen.add(item.id)) got.add(item)
                if (from == null) page.about?.let { told = it }
                if (first) items = got.toList()
                from = if (page.items.isEmpty()) null else page.next
                if (from == null) {
                    whole = true
                    break
                }
            }
            if (got.size >= MOST_IN_PLACE) whole = true
            if (!first && whole) items = got.toList()
            if (items == null) items = emptyList()
        } finally {
            loadingRest = false
        }
    }
    LaunchedEffect(keptKey, items, outings) {
        items?.let { Kept.put(keptKey, it) }
        outings?.let { Kept.put("$keptKey:outings", it) }
    }

    fun startChoosing(toSend: Boolean) {
        selecting = true
        forSending = toSend
        chosen = emptySet()
        full = false
        said = null
        problem = null
    }

    fun stopChoosing() {
        selecting = false
        forSending = false
        chosen = emptySet()
        full = false
    }

    /** Chooses these too. No more than can be sent at once are taken when they are for sending, and it is said. */
    fun choose(ids: List<String>) {
        val fresh = ids.filter { it !in chosen }
        if (!forSending) {
            chosen = chosen + fresh
            return
        }
        val room = (MOST_TO_SEND - chosen.size).coerceAtLeast(0)
        chosen = chosen + fresh.take(room)
        full = fresh.size > room
    }

    fun letGo(ids: Collection<String>) {
        chosen = chosen - ids.toSet()
        full = false
    }

    val all = items ?: emptyList()
    // Looking for something within this trip or collection: the album says which photos match the words (captions,
    // notes, who is in them), and what is written on the photos here is matched as well.
    var typed by rememberSaveable { mutableStateOf("") }
    var words by rememberSaveable { mutableStateOf("") }
    var matching by remember { mutableStateOf<Set<String>?>(null) }
    var finding by remember { mutableStateOf(false) }
    LaunchedEffect(api, show, words) {
        matching = null
        if (words.isBlank()) return@LaunchedEffect
        finding = true
        matching = asking({ }) { api.slideShow(show.kind, show.slug, ShowFilter(words = words), clips = true).slides.map { it.id }.toSet() }
        finding = false
    }
    val shown = remember(all, words, matching) { Helpers.within(all, words, matching) }
    val open = viewing
    if (open != null && shown.isNotEmpty()) {
        Viewer(api, baseUrl, shown, open, show.title, onClose = { viewing = null }, onChanged = { again++ })
        return
    }
    val pageOf = outingPage
    if (pageOf != null) {
        ActivityScreen(api, baseUrl, pageOf, onBack = { done -> outingPage = null; if (done != null) said = done; again++ }, onAdd = { o -> onAdd(Filing(trip = asTrip, outing = o)) })
        return
    }
    // Back while choosing asks before letting go of photos chosen one by one; with none chosen it just stops.
    var askStop by remember { mutableStateOf(false) }
    val back: () -> Unit = {
        if (selecting && chosen.isNotEmpty()) {
            askStop = true
        } else if (selecting) {
            stopChoosing()
        } else {
            onBack()
        }
    }
    BackHandler(onBack = back)
    if (askStop) {
        AlertDialog(
            onDismissRequest = { askStop = false },
            title = { Text("Stop choosing photos?") },
            text = { Text(if (chosen.size == 1) "The photo you chose is let go." else "The ${chosen.size} photos you chose are let go.") },
            confirmButton = { Button(onClick = { askStop = false }) { Text("Keep choosing") } },
            dismissButton = { OutlinedButton(onClick = { askStop = false; stopChoosing() }) { Text("Stop choosing") } },
        )
    }
    if (choosingWhere) FilingDialog(api, filing, byDate = false, span = null, onChange = { filing = it }, onClose = { choosingWhere = false })
    if (importingTrack) TrackImportDialog(api, asTrip, onOpen = { importingTrack = false; outingPage = it }, onClose = { importingTrack = false; again++ })
    if (sharingOpen) ShareDialog(api, show.kind, show.slug, outings = outings?.outings ?: emptyList(), onSendPhotos = { sharingOpen = false; startChoosing(true) }, onClose = { sharingOpen = false })
    sendingNow?.let { list -> SendDialog(api, list, show.title, onClose = { handedOver -> sendingNow = null; if (handedOver) stopChoosing() }) }
    if (makingOuting) {
        NewOutingDialog(api, asTrip, outings?.kinds ?: emptyList(), null, onMade = { makingOuting = false; said = "Made the activity ${it.title}."; again++ }, onClose = { makingOuting = false })
    }
    if (moreOpen) {
        AlertDialog(
            onDismissRequest = { moreOpen = false },
            title = { Text("More") },
            text = {
                Column(Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Line("Send some photos", "Choose photos here and send them by Messages, WhatsApp or email.", icon = AlbumIcons.Send) { moreOpen = false; startChoosing(true) }
                    Line("Move photos", "Choose photos here and put them on another trip, an activity or a collection.") { moreOpen = false; startChoosing(false) }
                    if (isTrip && outings?.canAdd == true) {
                        Line("New activity", "A walk, a ride, a meal: something done on this trip.") { moreOpen = false; makingOuting = true }
                        Line("Import a route file", "A route file (GPX, FIT or TCX) on this phone becomes an activity with its route.") { moreOpen = false; importingTrack = true }
                    }
                    // Settings and "Add from the album" (see ArrangeSettings.kt) are lines of this list like the others.
                    ArrangeButtons(api, show, onReopen = onReopen, onGone = onBack, onChanged = { again++ })
                }
            },
            confirmButton = { OutlinedButton(onClick = { moreOpen = false }) { Text("Close") } },
        )
    }
    val days = remember(shown) { shown.groupBy { it.day ?: "" }.toList() }
    val tile = tileSize()

    Page(show.title, onBack = back, wide = true) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = tile),
            state = grid,
            modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            item(span = { GridItemSpan(maxLineSpan) }) {
              // A grid gives this the whole row; the box keeps it to a comfortable width in the middle of it.
              Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                Column(Modifier.widthIn(max = ReadingWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    // Counted from the album's own total while the rest of the photos are still coming.
                    val total = if (loadingRest && show.items > all.size) show.items else all.size
                    val count = if (total == 1) "1 photo or video" else "$total photos and videos"
                    Hint(listOfNotNull(show.detail.takeIf { it.isNotEmpty() }, count.takeIf { items != null && all.isNotEmpty() }).joinToString(" · "))
                    description?.let { words ->
                        // A long description shows its first lines, so the photos are not pushed far down; the rest is a tap away.
                        var whole by remember { mutableStateOf(false) }
                        var cut by remember { mutableStateOf(false) }
                        Text(words, maxLines = if (whole) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis, onTextLayout = { if (!whole) cut = it.hasVisualOverflow })
                        if (cut || whole) TextButton(onClick = { whole = !whole }) { Text(if (whole) "Show less of this" else "Read all of this") }
                    }
                    // A day that looks like another trip's, asked only of whoever arranges this one (see WrongTrip.kt).
                    if (isTrip && !selecting) WrongTripNotes(api, show.id, show.slug, again, wrongTrip, scope, onChanged = { again++ })
                    if (selecting) {
                        OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { stopChoosing(); said = null }) { Text("Stop choosing photos") }
                    } else {
                        // What most people come to a trip to do sits here; the rest is behind "More". Adding is the
                        // widest thing on the page; the four others share one row under it (two rows at a large font),
                        // so the photos start soon after.
                        Button(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), onClick = { onAdd(if (isTrip) Filing(trip = asTrip) else Filing(collection = CollectionName(show.id, show.title))) }) {
                            ButtonIcon(AlbumIcons.Add)
                            Text("Add photos")
                        }
                        val actions = listOf<@Composable (Modifier) -> Unit>(
                            { m -> PlaceAction(AlbumIcons.Map, "Map", m) { onMap(show) } },
                            { m -> PlaceAction(AlbumIcons.Tv, "Cast", m, says = "Cast: show on a TV") { onTv(show) } },
                            { m -> PlaceAction(AlbumIcons.Share, "Share", m, says = "Share: send photos, or choose who can see this") { sharingOpen = true } },
                            { m -> PlaceAction(AlbumIcons.MoreVert, "More", m) { moreOpen = true } },
                        )
                        for (row in actions.chunked(if (bigText()) 2 else 4)) {
                            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                for (action in row) action(Modifier.weight(1f).fillMaxHeight())
                            }
                        }
                        outings?.outings?.takeIf { it.isNotEmpty() }?.let { list ->
                            SectionTitle("Activities")
                            // One row of them, with the rest a tap away, so a long trip's photos are not two screens down.
                            var allOfThem by remember { mutableStateOf(false) }
                            val oneRow = if (bigText()) 1 else if (LocalConfiguration.current.screenWidthDp >= 600) 3 else 2
                            val showing = if (allOfThem || list.size <= oneRow + 1) list else list.take(oneRow)
                            // A tap opens the activity's own page, where photos are added to it and it is shared.
                            EvenRows(showing.map { o -> cell { m -> OutlinedButton(modifier = m, onClick = { outingPage = o.id }, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)) { Text(o.title, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.Center) } } }, narrow = 2, wide = 3)
                            if (showing.size < list.size || allOfThem && list.size > oneRow + 1) {
                                TextButton(modifier = Modifier.fillMaxWidth(), onClick = { allOfThem = !allOfThem }) {
                                    Text(if (allOfThem) "Show fewer activities" else "All ${list.size} activities")
                                }
                            }
                        }
                    }
                    if (selecting && forSending) Hint("Tap photos to choose them, then send them to another app: Messages, WhatsApp, email. $MOST_TO_SEND at a time is the most.")
                    if (selecting && !forSending) Hint("Tap photos to choose them, then say where they go. Only photos you added can be moved, unless you are an admin.")
                    said?.let { Said(it) }
                    // While photos are being moved, what goes wrong is said beside the button at the bottom instead.
                    if (!(selecting && !forSending)) problem?.let { Problem(it) }
                    if (items == null) Progress("Fetching the photos…")
                    if (items != null) loadProblem?.let { failed -> TryAgain(failed) { again++ } }
                    if (items != null && all.isEmpty() && loadProblem == null && !loadingRest) Text("Nothing here yet. Tap Add photos to put some here.", modifier = Modifier.padding(vertical = 12.dp))
                    if (all.isNotEmpty()) {
                        val look = { words = typed.trim() }
                        SearchRow(typed, { typed = it; if (it.isEmpty()) words = "" }, if (isTrip) "Find in this trip" else "Find in here", onSearch = look)
                        if (words.isNotBlank()) {
                            if (finding && shown.isEmpty()) Progress("Looking…")
                            else Text(
                                when (shown.size) {
                                    0 -> "Nothing here matches “$words”."
                                    1 -> "1 photo or video matches “$words”."
                                    else -> "${shown.size} photos and videos match “$words”."
                                },
                                modifier = Modifier.announced(),
                            )
                            OutlinedButton(onClick = { typed = ""; words = "" }) { Text("Show all the photos here") }
                        }
                    }
                }
              }
            }
            for ((day, ofDay) in days) {
                val mine = ofDay.filter { forSending || it.mine }.map { it.id }
                val allChosen = mine.isNotEmpty() && mine.all { it in chosen }
                item(key = "day-$day", span = { GridItemSpan(maxLineSpan) }, contentType = "day") {
                    DayRow(if (day.isEmpty()) "No date" else Helpers.dayLabel(day, true), if (!selecting || mine.isEmpty()) null else if (allChosen) "Clear day" else "Select day") { if (allChosen) letGo(mine) else choose(mine) }
                }
                items(ofDay, key = { it.id }, contentType = { "item" }) { entry ->
                    val picked = entry.id in chosen
                    val choosable = forSending || entry.mine
                    Box(
                        Modifier.photoTile().tileTap(selecting, picked, choosable) {
                            if (selecting) {
                                if (picked) letGo(listOf(entry.id)) else choose(listOf(entry.id))
                            } else viewing = shown.indexOfFirst { it.id == entry.id }.coerceAtLeast(0)
                        },
                    ) {
                        val at = remember(shown, entry.id) { shown.indexOfFirst { it.id == entry.id } }
                        AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = tileDescription(entry, at, shown.size))
                        if (picked) PickedOverlay()
                        if (selecting && !choosable) DimOverlay()
                        val mark = when {
                            selecting && !choosable -> "Not yours"
                            entry.video -> "Video"
                            else -> null
                        }
                        if (mark != null) TileMark(mark, Modifier.align(Alignment.BottomStart))
                    }
                }
            }
            if (loadingRest && items != null) {
                item(key = "more", span = { GridItemSpan(maxLineSpan) }, contentType = "more") {
                    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) { Progress("Fetching more photos…") }
                }
            }
        }
        if (selecting && forSending) {
            // Said here, beside the button, where it is in view however far the photos are scrolled.
            BottomPanel {
                if (full) Problem("$MOST_TO_SEND at a time is the most that can be sent. Send these $MOST_TO_SEND first, then choose more.")
                // What is still to do is said in words, never on a greyed-out button too faint to read.
                if (chosen.isEmpty()) Text("First tap photos to choose them.", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.announced())
                Button(
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { if (chosen.isNotEmpty()) sendingNow = all.filter { it.id in chosen }.take(MOST_TO_SEND) },
                ) {
                    ButtonIcon(AlbumIcons.Send)
                    Text(if (chosen.isEmpty()) "Send to another app" else "Send ${chosen.size} to another app")
                }
            }
        }
        if (selecting && !forSending) BottomPanel {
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
                        val done = asking({ problem = it }) { api.file(ids, where.trip?.id, where.outing?.id, where.collection?.id) }
                        busy = false
                        if (done != null) {
                            said = Helpers.filedLine(done, Helpers.filingNames(where))
                            stopChoosing()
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
