package com.cieply.album

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

/*
 * Arranging a trip or a collection from the phone, as the website's settings, cover, arranging and "add" pages do:
 * its title and description, a trip's days, time zone and who was there, its cover photo, its web address, taking
 * photos out, putting a collection in order, adding photos already in the album, and deleting it. Only whoever made
 * it, or an admin, is offered Settings, and only an admin can delete; anybody may add their own photos.
 */

/** One of the family, as the album names them. */
data class FamilyMember(val id: String, val label: String)

/** A trip's or a collection's settings. `canChange` false means nothing else was sent. */
data class PlaceSettings(
    val kind: String,
    val slug: String,
    val id: String,
    val title: String,
    val canChange: Boolean,
    val canDelete: Boolean = false,
    val description: String = "",
    val startDate: String = "",
    val endDate: String = "",
    val timezone: String = "",
    val zones: List<String> = emptyList(),
    val participants: List<String> = emptyList(),
    val members: List<FamilyMember> = emptyList(),
    val coverThumb: String? = null,
    val coverChosen: Boolean = false,
    val photos: Int = 0,
    /** A collection somebody has put in an order of their own. */
    val arranged: Boolean = false,
    /** What deleting it does, in the website's words. */
    val deleteWarning: String = "",
)

/** A photograph it can be fronted by. */
data class CoverChoice(val id: String, val thumb: String, val title: String?)

data class CoverPage(val photos: List<CoverChoice>, val next: String?)

/** One item of a collection in its saved order: `itemId` is what an order is saved with. */
data class OrderItem(val itemId: String, val id: String, val thumb: String, val day: String?)

data class SavedOrder(val items: List<OrderItem>, val arranged: Boolean)

/**
 * How taking photos out went: how many came out, and how many were somebody else's and stayed. When the album
 * could not be reached part of the way through, `left` is how many were never asked about, and `problem` says why.
 */
data class TakenOut(val removed: Int, val notYours: Int, val left: Int = 0, val problem: String? = null)

/** Reading and writing what the album's arranging routes say. Plain Kotlin and org.json, so it is tested on the JVM. */
object ArrangeJson {
    private fun str(o: JSONObject, key: String): String? = if (!o.has(key) || o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }

    private fun strings(a: JSONArray?): List<String> = if (a == null) emptyList() else (0 until a.length()).map { a.getString(it) }

    fun arrangement(body: String): PlaceSettings {
        val o = JSONObject(body)
        val members = o.optJSONArray("members")
        return PlaceSettings(
            kind = o.getString("kind"),
            slug = o.getString("slug"),
            id = o.optString("id"),
            title = o.optString("title"),
            canChange = o.optBoolean("canChange", false),
            canDelete = o.optBoolean("canDelete", false),
            description = str(o, "description") ?: "",
            startDate = o.optString("startDate"),
            endDate = o.optString("endDate"),
            timezone = o.optString("timezone"),
            zones = strings(o.optJSONArray("zones")),
            participants = strings(o.optJSONArray("participants")),
            members = if (members == null) emptyList() else (0 until members.length()).map { i ->
                val m = members.getJSONObject(i)
                FamilyMember(m.getString("id"), m.optString("label", m.getString("id")))
            },
            coverThumb = o.optJSONObject("cover")?.let { str(it, "thumb") },
            coverChosen = o.optBoolean("coverChosen", false),
            photos = o.optInt("photos", 0),
            arranged = o.optBoolean("arranged", false),
            deleteWarning = o.optString("deleteWarning"),
        )
    }

    fun covers(body: String): CoverPage {
        val o = JSONObject(body)
        val a = o.optJSONArray("photos") ?: JSONArray()
        return CoverPage(
            (0 until a.length()).map { i -> a.getJSONObject(i).let { CoverChoice(it.getString("id"), it.getString("thumb"), str(it, "title")) } },
            str(o, "next"),
        )
    }

    fun order(body: String): SavedOrder {
        val o = JSONObject(body)
        val a = o.optJSONArray("items") ?: JSONArray()
        return SavedOrder(
            (0 until a.length()).map { i -> a.getJSONObject(i).let { OrderItem(it.getString("itemId"), it.getString("id"), it.getString("thumb"), str(it, "day")) } },
            o.optBoolean("arranged", false),
        )
    }

    fun takenOut(body: String): TakenOut = JSONObject(body).let { TakenOut(it.optInt("removed", 0), it.optInt("notYours", 0)) }

    /** What to confirm before adding: that the photos look like another trip's (`mismatch`) first, then who will see them. */
    fun warnings(body: String): List<String> = JSONObject(body).let { strings(it.optJSONArray("mismatch")) + strings(it.optJSONArray("warnings")) }

    /** A trip's details as saved: `participants` empty means everyone. A collection sends only its words. */
    fun detailsRequest(kind: String, slug: String, title: String, description: String, startDate: String?, endDate: String?, timezone: String?, participants: List<String>?): String {
        val o = JSONObject().put("kind", kind).put("slug", slug).put("title", title.trim()).put("description", description.trim())
        if (kind == "trip") {
            if (startDate != null) o.put("startDate", startDate)
            if (endDate != null) o.put("endDate", endDate)
            if (timezone != null) o.put("timezone", timezone)
            if (participants != null) o.put("participants", JSONArray(participants))
        }
        return o.toString()
    }

    fun coverRequest(kind: String, slug: String, photoId: String?): String =
        JSONObject().put("kind", kind).put("slug", slug).put("photoId", photoId ?: JSONObject.NULL).toString()

    fun addressRequest(kind: String, slug: String, address: String): String =
        JSONObject().put("kind", kind).put("slug", slug).put("address", address.trim()).toString()

    fun whichRequest(kind: String, slug: String): String = JSONObject().put("kind", kind).put("slug", slug).toString()

    fun photosRequest(kind: String, slug: String, photoIds: List<String>): String =
        JSONObject().put("kind", kind).put("slug", slug).put("photoIds", JSONArray(photoIds)).toString()

    internal fun addRequest(target: AddTarget, photoIds: List<String>): String {
        val o = JSONObject().put("kind", target.kind).put("photoIds", JSONArray(photoIds))
        if (target.slug != null && target.kind != "activity") o.put("slug", target.slug) else o.put("id", target.id)
        return o.toString()
    }

    fun orderRequest(slug: String, itemIds: List<String>): String = JSONObject().put("slug", slug).put("itemIds", JSONArray(itemIds)).toString()

    fun byDateRequest(slug: String): String = JSONObject().put("slug", slug).put("byDate", true).toString()
}

/** The small sums the arranging screens do, kept apart so they are tested on the JVM. */
object Arranging {
    /** The list with one entry moved from one place to another; a move off either end changes nothing. */
    fun <T> moved(list: List<T>, from: Int, to: Int): List<T> {
        if (from !in list.indices || to !in list.indices || from == to) return list
        val next = list.toMutableList()
        val item = next.removeAt(from)
        next.add(to, item)
        return next
    }

    /** Who was on a trip, as the website says it: everyone, or how many of the family. */
    fun whoLine(chosen: Int): String = if (chosen == 0) "Everyone" else if (chosen == 1) "1 of the family" else "$chosen of the family"

    fun takenOutLine(kind: String, r: TakenOut): String {
        val out = when (r.removed) {
            0 -> "Nothing was taken out."
            1 -> "1 taken out. It is still in the album${if (kind == "trip") ", on no trip, and can be put on a trip again" else ""}."
            else -> "${r.removed} taken out. They are still in the album${if (kind == "trip") ", on no trip, and can be put on a trip again" else ""}."
        }
        val done = if (r.notYours == 0) out else "$out ${r.notYours} not yours to change."
        if (r.left <= 0) return done
        // Stopped part of the way: what was done is said, and what is left to do again.
        val rest = if (r.left == 1) "The last 1 was not taken out" else "The other ${r.left} were not taken out"
        return "$done $rest. ${r.problem ?: "The album could not be reached."} Choose ${if (r.left == 1) "it" else "them"} again to finish."
    }

    /** What the settings are called, in the More list and as the heading: "Trip settings" or "Collection settings". */
    fun settingsName(kind: String): String = if (kind == "trip") "Trip settings" else "Collection settings"

    /** Whether photos were moved since the order was fetched (`fetched` holds its item ids); nothing fetched is nothing moved. */
    fun orderChanged(fetched: List<String>, now: List<OrderItem>?): Boolean = now != null && now.map { it.itemId } != fetched

    /** What is said on leaving settings with changes not saved. */
    fun unsavedLine(kind: String): String =
        "You changed this ${if (kind == "trip") "trip" else "collection"}'s details and have not saved them."

    /** The page's card, made to match settings just saved, so the page shows them at once. */
    fun showFor(show: Show, a: PlaceSettings): Show = show.copy(
        slug = a.slug,
        title = a.title,
        description = a.description.ifBlank { null },
        startDate = if (a.kind == "trip") a.startDate else show.startDate,
        endDate = if (a.kind == "trip") a.endDate else show.endDate,
        detail = if (a.kind == "trip") Helpers.tripDays(a.startDate, a.endDate) else show.detail,
        cover = a.coverThumb ?: show.cover,
    )
}

private fun arrangeEnc(s: String): String = URLEncoder.encode(s, "UTF-8")

/** Calls the album and reads its answer; an answer that will not read is said plainly. */
private fun <T> arrangeRead(what: String, ask: () -> T): T = try {
    ask()
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's $what could not be read.")
}

internal fun AlbumApi.arrangement(kind: String, slug: String): PlaceSettings =
    arrangeRead("settings") { ArrangeJson.arrangement(getJson("/api/v1/album/arrange?kind=$kind&slug=${arrangeEnc(slug)}")) }

internal fun AlbumApi.saveDetails(json: String): PlaceSettings = arrangeRead("settings") { ArrangeJson.arrangement(postJson("/api/v1/album/arrange", json)) }

internal fun AlbumApi.covers(kind: String, slug: String, after: String?): CoverPage =
    arrangeRead("photos") { ArrangeJson.covers(getJson("/api/v1/album/arrange/cover?kind=$kind&slug=${arrangeEnc(slug)}" + (after?.let { "&after=${arrangeEnc(it)}" } ?: ""))) }

internal fun AlbumApi.setCover(kind: String, slug: String, photoId: String?): PlaceSettings =
    arrangeRead("settings") { ArrangeJson.arrangement(postJson("/api/v1/album/arrange/cover", ArrangeJson.coverRequest(kind, slug, photoId))) }

internal fun AlbumApi.changeAddress(kind: String, slug: String, address: String): PlaceSettings =
    arrangeRead("settings") { ArrangeJson.arrangement(postJson("/api/v1/album/arrange/address", ArrangeJson.addressRequest(kind, slug, address))) }

internal fun AlbumApi.deletePlace(kind: String, slug: String) {
    postJson("/api/v1/album/arrange/delete", ArrangeJson.whichRequest(kind, slug))
}

/**
 * Takes photos out, as many at a time as the album takes them. If the album cannot be reached after some have
 * already come out, the answer says how many did and how many are left, rather than that nothing happened.
 */
internal fun AlbumApi.takeOut(kind: String, slug: String, photoIds: List<String>): TakenOut =
    takeOutInParts(photoIds) { some -> arrangeRead("answer") { ArrangeJson.takenOut(postJson("/api/v1/album/arrange/remove", ArrangeJson.photosRequest(kind, slug, some))) } }

/** The sum of taking out in parts; kept apart from the network so that a failure part of the way is tested. */
internal fun takeOutInParts(photoIds: List<String>, size: Int = 500, ask: (List<String>) -> TakenOut): TakenOut {
    var removed = 0
    var notYours = 0
    var asked = 0
    for (some in photoIds.chunked(size)) {
        val r = try {
            ask(some)
        } catch (e: Exception) {
            // Nothing done yet: it simply failed. Otherwise what was done is reported with what is left.
            if (asked == 0) throw e
            return TakenOut(removed, notYours, left = photoIds.size - asked, problem = reachProblem(e))
        }
        removed += r.removed
        notYours += r.notYours
        asked += some.size
    }
    return TakenOut(removed, notYours)
}

internal fun AlbumApi.savedOrder(slug: String): SavedOrder = arrangeRead("order") { ArrangeJson.order(getJson("/api/v1/album/arrange/order?slug=${arrangeEnc(slug)}")) }

internal fun AlbumApi.saveOrder(slug: String, itemIds: List<String>): SavedOrder = arrangeRead("order") { ArrangeJson.order(postJson("/api/v1/album/arrange/order", ArrangeJson.orderRequest(slug, itemIds))) }

internal fun AlbumApi.orderByDate(slug: String): SavedOrder = arrangeRead("order") { ArrangeJson.order(postJson("/api/v1/album/arrange/order", ArrangeJson.byDateRequest(slug))) }

/**
 * Where "Add from the album" puts what is chosen: a trip, one of its activities, or a collection. The album knows a
 * trip or a collection by its `slug` or its `id`, and an activity only by its `id`; `tripId` is the trip it is on
 * (a trip's own id for a trip), so an activity can offer the photos already on its trip first.
 */
internal data class AddTarget(val kind: String, val id: String, val title: String, val slug: String? = null, val tripId: String? = null) {
    /** "the trip Coast", for saying where they went. */
    val where: String get() = when (kind) {
        "trip" -> "the trip $title"
        "activity" -> "the activity $title"
        else -> "the collection $title"
    }

    /** How the album is told which place this is, in a query string or a request. */
    fun query(): String = "kind=$kind&" + if (slug != null && kind != "activity") "slug=${arrangeEnc(slug)}" else "id=${arrangeEnc(id)}"

    companion object {
        fun of(show: Show) = AddTarget(show.kind, show.id, show.title, slug = show.slug, tripId = if (show.kind == "trip") show.id else null)

        /**
         * The one place the add page is putting photos, or null when it is nowhere yet, or a trip and a collection at
         * once: that is for photos from the phone, and choosing from the album is for one place at a time.
         */
        fun of(filing: Filing): AddTarget? {
            val trip = filing.trip
            val outing = filing.outing
            val collection = filing.collection
            return when {
                collection != null && (trip != null || outing != null) -> null
                outing != null -> AddTarget("activity", outing.id, outing.title, tripId = trip?.id)
                trip != null -> AddTarget("trip", trip.id, trip.title, tripId = trip.id)
                collection != null -> AddTarget("collection", collection.id, collection.title)
                else -> null
            }
        }
    }
}

/**
 * A page of what in the album could be added here: `words` to search by, `loose` for only what nothing has claimed,
 * `onTrip` for only what is on that trip already.
 */
internal fun AlbumApi.candidates(target: AddTarget, words: String, loose: Boolean, onTrip: String?, cursor: String?): ItemPage = arrangeRead("photos") {
    val q = StringBuilder("/api/v1/album/arrange/add?${target.query()}")
    if (words.isNotBlank()) q.append("&q=${arrangeEnc(words.trim())}")
    if (loose) q.append("&loose=1") else if (onTrip != null) q.append("&trip=${arrangeEnc(onTrip)}")
    if (cursor != null) q.append("&cursor=${arrangeEnc(cursor)}")
    AlbumJson.items(getJson(q.toString()))
}

/** What adding these would show to more people than see them now; empty when nothing. */
internal fun AlbumApi.widening(target: AddTarget, photoIds: List<String>): List<String> = arrangeRead("answer") {
    photoIds.chunked(500).flatMap { ArrangeJson.warnings(postJson("/api/v1/album/arrange/widening", ArrangeJson.addRequest(target, it))) }.distinct()
}

/** Puts photos already in the album there. */
internal fun AlbumApi.putThere(target: AddTarget, photoIds: List<String>): Filed = when (target.kind) {
    "trip" -> file(photoIds, target.id, null, null)
    "activity" -> file(photoIds, null, target.id, null)
    else -> file(photoIds, null, null, target.id)
}

/** Asks the album something off the main thread. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> arrangeAsk(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(reachProblem(e))
    null
}

/**
 * Runs one piece of work for a screen that shows it is busy meanwhile. It is marked busy before the work starts,
 * so a second tap cannot start it twice, and unmarked however the work ends.
 */
private fun CoroutineScope.launchBusy(isBusy: () -> Boolean, setBusy: (Boolean) -> Unit, work: suspend () -> Unit) {
    if (isBusy()) return
    setBusy(true)
    launch {
        try {
            work()
        } finally {
            setBusy(false)
        }
    }
}


/**
 * The buttons a trip's or a collection's page gets: Settings, for whoever made it (or an admin), and adding photos
 * already in the album, for anybody. `onReopen` shows the page again as just saved (a new title or address);
 * `onGone` leaves it once it is deleted; `onChanged` fetches its photos again.
 */
@Composable
internal fun ArrangeButtons(api: AlbumApi, show: Show, onReopen: (Show) -> Unit, onGone: () -> Unit, onChanged: () -> Unit) {
    var arrangement by remember { mutableStateOf<PlaceSettings?>(null) }
    var open by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    // The settings line is always there, for everybody: when the album has not said yet whose this is, or could not,
    // or it is somebody else's, tapping it says so (with a way to ask again) rather than the line not being there.
    val settingsName = Arranging.settingsName(show.kind)
    var problem by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    var explaining by remember { mutableStateOf(false) }
    LaunchedEffect(show.kind, show.slug, again) {
        val got = arrangeAsk({ problem = it }) { api.arrangement(show.kind, show.slug) }
        if (got != null) {
            arrangement = got
            // Asked again from the Settings button: it opens as soon as the album has answered.
            if (explaining && got.canChange) {
                explaining = false
                open = true
            }
        }
    }
    val now = arrangement
    val wrong = problem
    if (explaining) {
        AlertDialog(
            onDismissRequest = { explaining = false },
            title = { Text(settingsName) },
            text = {
                when {
                    now == null && wrong != null -> TryAgain(wrong) { again++ }
                    now == null -> Progress("Asking the album…")
                    else -> Text("Only whoever made this, or ${AlbumAdmin.called("an admin")}, can change its settings.")
                }
            },
            confirmButton = { OutlinedButton(onClick = { explaining = false }) { Text("Close") } },
        )
    }
    if (open && now != null && now.canChange) {
        ArrangeDialog(
            api,
            now,
            onSaved = { a ->
                arrangement = a
                val again = Arranging.showFor(show, a)
                if (again != show) {
                    // The trips list kept from before says the same, so going back to it does not show the old words.
                    Kept.shows = Kept.shows?.map { if (it.kind == show.kind && it.slug == show.slug) again else it }
                    onReopen(again)
                }
            },
            onChanged = onChanged,
            onDeleted = { open = false; onGone() },
            onClose = { open = false },
        )
    }
    if (adding) AddFromAlbumDialog(api, AddTarget.of(show), onAdded = onChanged, onClose = { adding = false })
    Line(settingsName, if (show.kind == "trip") "Title, description, dates, cover photo, delete." else "Title, description, cover photo, order, delete.") { if (now?.canChange == true) open = true else explaining = true }
    Line("Add from the album", "Put photos that are already in the album here as well.") { adding = true }
}

private enum class Part { MAIN, COVER, ORDER, TAKE_OUT, WHO, ZONE }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DayChoice(label: String, day: LocalDate, modifier: Modifier = Modifier, onChange: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier, onClick = { open = true }) { Text("$label ${dayText(day)}", maxLines = 1) }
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

private fun arrangeDay(s: String): LocalDate = try {
    LocalDate.parse(s)
} catch (e: Exception) {
    LocalDate.now()
}

/** The whole screen, for arranging one trip or collection. */
@Composable
private fun FullScreen(title: String, onDismiss: () -> Unit, wide: Boolean = false, content: @Composable () -> Unit) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            // A dialog is a window of its own, drawn under the status bar and the gesture bar on newer phones: what is on it
            // is kept clear of them here.
            Box(Modifier.fillMaxSize().safeDrawingPadding()) {
            Page(title, onBack = onDismiss, wide = wide) { Box(Modifier.weight(1f).fillMaxWidth()) { content() } }
        }
        }
    }
}

/**
 * A trip's or a collection's settings, as its website settings page has them, with its cover, order and contents a
 * tap away. Each part is saved by its own button, and says so.
 */
@Composable
private fun ArrangeDialog(api: AlbumApi, start: PlaceSettings, onSaved: (PlaceSettings) -> Unit, onChanged: () -> Unit, onDeleted: () -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var a by remember { mutableStateOf(start) }
    var page by remember { mutableStateOf(Part.MAIN) }
    var title by remember { mutableStateOf(start.title) }
    var description by remember { mutableStateOf(start.description) }
    var from by remember { mutableStateOf(arrangeDay(start.startDate)) }
    var to by remember { mutableStateOf(arrangeDay(start.endDate)) }
    var zone by remember { mutableStateOf(start.timezone) }
    var who by remember { mutableStateOf(start.participants.toSet()) }
    var address by remember { mutableStateOf(start.slug) }
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var confirmAddress by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var confirmLeave by remember { mutableStateOf(false) }
    val isTrip = a.kind == "trip"
    val what = if (isTrip) "trip" else "collection"

    fun took(next: PlaceSettings, line: String) {
        a = next
        said = line
        onSaved(next)
    }

    val dirty = title.trim() != a.title || description.trim() != a.description.trim() ||
        (isTrip && (from.toString() != a.startDate || to.toString() != a.endDate || zone != a.timezone || who != a.participants.toSet()))

    /** Saves the details; `then` runs once the album has taken them. */
    fun save(then: () -> Unit = {}) {
        val json = ArrangeJson.detailsRequest(a.kind, a.slug, title, description, from.toString(), to.toString(), zone, who.toList())
        scope.launchBusy({ busy }, { busy = it }) {
            val next = arrangeAsk({ problem = it }) { api.saveDetails(json) }
            if (next != null) {
                title = next.title
                description = next.description
                who = next.participants.toSet()
                took(next, "Saved.")
                then()
            }
        }
    }

    /** Back, from the button or the phone's own: nothing while saving, and changes not saved are asked about first. */
    fun leave() {
        if (busy) return
        if (dirty) confirmLeave = true else onClose()
    }

    when (page) {
        Part.COVER -> return CoverScreen(api, a, onChosen = { took(it, "Saved the cover."); page = Part.MAIN }, onBack = { page = Part.MAIN })
        Part.ORDER -> return OrderScreen(api, a, onSaved = { said = "Saved the order."; onChanged(); page = Part.MAIN }, onBack = { page = Part.MAIN })
        Part.TAKE_OUT -> return TakeOutScreen(api, a, onDone = { line -> said = line; onChanged(); page = Part.MAIN }, onChanged = onChanged, onBack = { page = Part.MAIN })
        Part.WHO -> return FullScreen("Who was on this trip?", { page = Part.MAIN }) {
            LazyColumn(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Hint("Tap each one who was there. Choose nobody to mean everyone. Remember to tap Save changes after.")
                    }
                }
                items(a.members.size) { i ->
                    val m = a.members[i]
                    Line(m.label, if (m.id in who) "Was there" else "", chosen = m.id in who) { who = if (m.id in who) who - m.id else who + m.id }
                }
            }
        }
        Part.ZONE -> return FullScreen("Time zone of the destination", { page = Part.MAIN }) {
            LazyColumn(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Hint("The album reads the trip's days and times in it. Remember to tap Save changes after.")
                    }
                }
                items(a.zones.size) { i ->
                    val z = a.zones[i]
                    Line(z.replace('_', ' '), "", chosen = z == zone) { zone = z; page = Part.MAIN }
                }
            }
        }
        Part.MAIN -> {}
    }

    if (confirmAddress) {
        AlertDialog(
            onDismissRequest = { confirmAddress = false },
            title = { Text("Change the web address?") },
            text = { Text("Links to the old address stop working, and nothing sends people on from it. Anyone you sent a link to will need the new one.") },
            confirmButton = {
                Button(onClick = {
                    confirmAddress = false
                    scope.launchBusy({ busy }, { busy = it }) {
                        val next = arrangeAsk({ problem = it }) { api.changeAddress(a.kind, a.slug, address) }
                        if (next != null) {
                            address = next.slug
                            took(next, "The address is now ${next.slug}.")
                        }
                    }
                }) { Text("Change address") }
            },
            dismissButton = { OutlinedButton(onClick = { confirmAddress = false }) { Text("Cancel") } },
        )
    }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete this $what?") },
            text = { Text(a.deleteWarning) },
            confirmButton = {
                Button(colors = ButtonDefaults.buttonColors(containerColor = Rust), onClick = {
                    confirmDelete = false
                    scope.launchBusy({ busy }, { busy = it }) {
                        val done = arrangeAsk({ problem = it }) { api.deletePlace(a.kind, a.slug) }
                        if (done != null) onDeleted()
                    }
                }) { Text("Delete this $what") }
            },
            dismissButton = { OutlinedButton(onClick = { confirmDelete = false }) { Text("Keep it") } },
        )
    }

    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirmLeave = false },
            title = { Text("Save your changes?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(Arranging.unsavedLine(a.kind))
                    if (title.isBlank()) Hint("It needs a title before it can be saved.")
                    problem?.let { Problem(it) }
                    Button(modifier = Modifier.fillMaxWidth(), enabled = !busy && title.isNotBlank(), onClick = { save { confirmLeave = false; onClose() } }) { Text(if (busy) "Saving…" else "Save changes") }
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { confirmLeave = false; onClose() }) { Text("Leave without saving") }
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { confirmLeave = false }) { Text("Keep editing") }
                }
            },
            confirmButton = {},
        )
    }

    FullScreen(Arranging.settingsName(a.kind), { leave() }) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            said?.let { Said(it) }
            if (!confirmLeave) problem?.let { Problem(it) }

            Text(if (isTrip) "Trip details" else "Collection details", fontWeight = FontWeight.Bold)
            OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = description, onValueChange = { description = it }, label = { Text("Description") }, minLines = 3, modifier = Modifier.fillMaxWidth())
            if (isTrip) {
                DayChoice("From", from, Modifier.fillMaxWidth()) { from = it; if (to.isBefore(it)) to = it }
                DayChoice("To", to, Modifier.fillMaxWidth()) { to = it; if (from.isAfter(it)) from = it }
                Line("Time zone", zone.replace('_', ' ')) { page = Part.ZONE }
                if (a.members.size >= 2) Line("Who was there", Arranging.whoLine(who.size)) { page = Part.WHO }
            }
            Button(
                modifier = Modifier.fillMaxWidth(),
                enabled = !busy && dirty && title.isNotBlank(),
                onClick = { save() },
            ) { Text(if (busy) "Saving…" else if (dirty) "Save changes" else "Nothing to save") }
            Hint("A description that names somebody is kept for the family until a member chooses to show it to everyone, as on the website.")

            Text("Cover photo", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(80.dp).background(Pale)) {
                    a.coverThumb?.let { AlbumPicture(api, it, Modifier.fillMaxSize(), ContentScale.Crop) }
                }
                Text(
                    when {
                        a.coverChosen -> "Chosen by hand."
                        a.coverThumb != null && isTrip -> "Nobody has chosen one, so the album leads with the earliest photograph on the trip."
                        a.coverThumb != null -> "Nobody has chosen one, so the album leads with the first photograph in the collection."
                        else -> "Nothing to lead with yet."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.weight(1f),
                )
            }
            OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { said = null; page = Part.COVER }) { Text("Choose a cover") }

            Text("Photos", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
            if (!isTrip) OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy && a.photos > 1, onClick = { said = null; page = Part.ORDER }) { Text("Put the photos in order") }
            OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy && a.photos > 0, onClick = { said = null; page = Part.TAKE_OUT }) { Text(if (isTrip) "Take photos off this trip" else "Take photos out of this collection") }

            Text("Web address", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
            Hint("Made from the first title, and not changed when the title is. Links to the old address stop working.")
            OutlinedTextField(value = address, onValueChange = { address = it.take(80) }, label = { Text("Address") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy && address.isNotBlank() && address.trim() != a.slug, onClick = { confirmAddress = true }) { Text("Change address") }

            Text("Delete $what", fontWeight = FontWeight.Bold, color = Rust, modifier = Modifier.padding(top = 8.dp))
            if (a.canDelete) {
                Text(
                    if (isTrip) "Activities and routes on this trip are deleted. The photos stay in the album and move to photos without a trip, where they can be put on a trip again."
                    else "The collection goes. Its photos stay in the album and on their trips.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Button(modifier = Modifier.fillMaxWidth(), enabled = !busy, colors = ButtonDefaults.buttonColors(containerColor = Rust), onClick = { confirmDelete = true }) { Text("Delete this $what") }
            } else {
                Hint("Only ${AlbumAdmin.called("an admin")} can delete a $what. Photos are never deleted with it.")
            }
        }
    }
}

/** Choosing the photograph a trip or a collection is known by, from its own finished ones. */
@Composable
private fun CoverScreen(api: AlbumApi, a: PlaceSettings, onChosen: (PlaceSettings) -> Unit, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var photos by remember { mutableStateOf<List<CoverChoice>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(a.slug, again) {
        val got = arrangeAsk({ problem = it }) { api.covers(a.kind, a.slug, null) }
        if (got != null) {
            photos = got.photos
            next = got.next
        }
    }
    fun choose(id: String?) {
        scope.launchBusy({ busy }, { busy = it }) {
            val done = arrangeAsk({ problem = it }) { api.setCover(a.kind, a.slug, id) }
            if (done != null) onChosen(done)
        }
    }
    FullScreen("Choose a cover", { if (!busy) onBack() }, wide = true) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = tileSize()),
            modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Hint("Tap the photo this ${if (a.kind == "trip") "trip" else "collection"} should be known by. It leads on its card and wherever its link is shared.")
                    if (a.coverChosen) OutlinedButton(enabled = !busy, onClick = { choose(null) }) { Text("Let the album choose") }
                    val wrong = problem
                    if (photos == null) {
                        if (wrong != null) TryAgain(wrong) { again++ } else Progress("Fetching the photos…")
                    } else if (wrong != null) {
                        Problem(wrong)
                    }
                    if (busy) Text("Saving…", style = MaterialTheme.typography.bodySmall, modifier = Modifier.announced())
                    if (photos?.isEmpty() == true && wrong == null) Text("There is no finished photo to choose yet.")
                }
            }
            items(photos ?: emptyList(), key = { it.id }) { p ->
                Box(Modifier.photoTile().clickable(enabled = !busy, onClickLabel = "choose this photo as the cover", role = Role.Button) { choose(p.id) }) {
                    AlbumPicture(api, p.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = p.title?.let { "Photo, $it" } ?: "Photo")
                }
            }
            val more = next
            if (more != null) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    OutlinedButton(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp), enabled = !busy, onClick = {
                        scope.launchBusy({ busy }, { busy = it }) {
                            val got = arrangeAsk({ problem = it }) { api.covers(a.kind, a.slug, more) }
                            if (got != null) {
                                val have = (photos ?: emptyList()).map { it.id }.toSet()
                                photos = (photos ?: emptyList()) + got.photos.filter { it.id !in have }
                                next = got.next
                            }
                        }
                    }) { Text("Show more") }
                }
            }
        }
    }
}

/** Putting a collection's photos in an order of its own, a step at a time or straight to either end, or by the dates they were taken. */
@Composable
private fun OrderScreen(api: AlbumApi, a: PlaceSettings, onSaved: () -> Unit, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var order by remember { mutableStateOf<List<OrderItem>?>(null) }
    var arranged by remember { mutableStateOf(a.arranged) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    var confirmDates by remember { mutableStateOf(false) }
    // The order as the album has it, to tell whether anything was moved since.
    var fetched by remember { mutableStateOf<List<String>>(emptyList()) }
    var confirmLeave by remember { mutableStateOf(false) }
    LaunchedEffect(a.slug, again) {
        val got = arrangeAsk({ problem = it }) { api.savedOrder(a.slug) }
        if (got != null) {
            order = got.items
            fetched = got.items.map { it.itemId }
            arranged = got.arranged
        }
    }
    fun saveOrder() {
        val ids = (order ?: emptyList()).map { it.itemId }
        scope.launchBusy({ busy }, { busy = it }) {
            val done = arrangeAsk({ problem = it }) { api.saveOrder(a.slug, ids) }
            if (done != null) {
                confirmLeave = false
                onSaved()
            }
        }
    }
    // Back with photos moved and not saved asks first, rather than quietly dropping the new order.
    fun leave() {
        if (busy) return
        if (Arranging.orderChanged(fetched, order)) confirmLeave = true else onBack()
    }
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirmLeave = false },
            title = { Text("Save your changes?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("You moved photos, and the new order is not saved yet.")
                    problem?.let { Problem(it) }
                    Button(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { saveOrder() }) { Text(if (busy) "Saving…" else "Save this order") }
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { confirmLeave = false; onBack() }) { Text("Leave without saving") }
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { confirmLeave = false }) { Text("Keep editing") }
                }
            },
            confirmButton = {},
        )
    }
    fun byDate() {
        scope.launchBusy({ busy }, { busy = it }) {
            val done = arrangeAsk({ problem = it }) { api.orderByDate(a.slug) }
            if (done != null) onSaved()
        }
    }
    if (confirmDates) {
        AlertDialog(
            onDismissRequest = { confirmDates = false },
            title = { Text("Replace your saved order with date order?") },
            text = { Text("The photos are put in the order they were taken, the undated last, and the order somebody chose is gone.") },
            confirmButton = { Button(onClick = { confirmDates = false; byDate() }) { Text("Put in date order") } },
            dismissButton = { OutlinedButton(onClick = { confirmDates = false }) { Text("Cancel") } },
        )
    }
    val list = order ?: emptyList()
    FullScreen("Put in order", { leave() }) {
        Column(Modifier.fillMaxSize()) {
            LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Hint("Move each photo Up or Down a step, or straight to the Top or the Bottom, then tap Save this order. The collection then opens in this order.")
                        OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy && list.isNotEmpty(), onClick = { if (arranged) confirmDates = true else byDate() }) { Text("Put in date order and save") }
                        val wrong = problem
                        if (order == null) {
                            if (wrong != null) TryAgain(wrong) { again++ } else Progress("Fetching the order…")
                        } else if (wrong != null && !confirmLeave) {
                            Problem(wrong)
                        }
                    }
                }
                itemsIndexed(list, key = { _, o -> o.itemId }) { i, item ->
                    val day = item.day?.let { Helpers.dayLabel(it, true) } ?: "No date"
                    val last = list.size - 1
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("${i + 1}", modifier = Modifier.padding(end = 2.dp), fontWeight = FontWeight.Bold)
                            Box(Modifier.size(64.dp).background(Pale)) { AlbumPicture(api, item.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = "Photo ${i + 1} of ${list.size}") }
                            Text(day, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                        }
                        // Four in a row, or two rows of two with the letters made large, so no word is cut short.
                        val moves = listOf<@Composable (Modifier) -> Unit>(
                            { m -> MoveButton("Top", "Move photo ${i + 1} to the top", m, enabled = !busy && i > 0) { order = Arranging.moved(list, i, 0) } },
                            { m -> MoveButton("Up", "Move photo ${i + 1} up", m, enabled = !busy && i > 0) { order = Arranging.moved(list, i, i - 1) } },
                            { m -> MoveButton("Down", "Move photo ${i + 1} down", m, enabled = !busy && i < last) { order = Arranging.moved(list, i, i + 1) } },
                            { m -> MoveButton("Bottom", "Move photo ${i + 1} to the bottom", m, enabled = !busy && i < last) { order = Arranging.moved(list, i, last) } },
                        )
                        for (row in moves.chunked(if (bigText()) 2 else 4)) {
                            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                for (move in row) move(Modifier.weight(1f).fillMaxHeight())
                            }
                        }
                    }
                }
            }
            Button(
                modifier = Modifier.fillMaxWidth().padding(12.dp),
                enabled = !busy && list.isNotEmpty(),
                onClick = { saveOrder() },
            ) { Text(if (busy) "Saving…" else "Save this order") }
        }
    }
}

/** One of the four buttons that move a photo in the order; `says` is what a screen reader calls it. */
@Composable
private fun MoveButton(label: String, says: String, modifier: Modifier, enabled: Boolean, onClick: () -> Unit) {
    OutlinedButton(enabled = enabled, onClick = onClick, contentPadding = PaddingValues(horizontal = 4.dp), modifier = modifier.semantics { contentDescription = says }) {
        Text(label, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

/** Taking photos off a trip or out of a collection. They stay in the album. */
@Composable
private fun TakeOutScreen(api: AlbumApi, a: PlaceSettings, onDone: (String) -> Unit, onChanged: () -> Unit, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    var problem by remember { mutableStateOf<String?>(null) }
    // What a taking-out that stopped part of the way said: kept while the photos are fetched again.
    var partly by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    var confirming by remember { mutableStateOf(false) }
    val isTrip = a.kind == "trip"
    LaunchedEffect(a.slug, again) {
        val got = arrangeAsk({ problem = it }) { api.items(a.kind, a.slug) }
        if (got != null) {
            items = got
            // What is no longer here is no longer chosen.
            val here = got.map { it.id }.toSet()
            chosen = chosen.filter { it in here }.toSet()
        }
    }
    if (confirming) {
        val n = chosen.size
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(if (isTrip) "Take $n off this trip?" else "Take $n out of this collection?") },
            text = {
                Text(
                    if (isTrip) "${if (n == 1) "It stays" else "They stay"} in the album, on no trip, and can be put on a trip again. Nothing is deleted."
                    else "${if (n == 1) "It stays" else "They stay"} in the album and on ${if (n == 1) "its trip" else "their trips"}. Nothing is deleted.",
                )
            },
            confirmButton = {
                Button(onClick = {
                    confirming = false
                    val ids = chosen.toList()
                    scope.launchBusy({ busy }, { busy = it }) {
                        partly = null
                        val r = arrangeAsk({ problem = it }) { api.takeOut(a.kind, a.slug, ids) }
                        if (r != null && r.left > 0) {
                            // Some came out before the album could not be reached: said, and the photos fetched again
                            // here and on the page behind, so both show what is really left.
                            partly = Arranging.takenOutLine(a.kind, r)
                            onChanged()
                            again++
                        } else if (r != null) {
                            onDone(Arranging.takenOutLine(a.kind, r))
                        }
                    }
                }) { Text(if (n == 1) "Take it out" else "Take them out") }
            },
            dismissButton = { OutlinedButton(onClick = { confirming = false }) { Text("Cancel") } },
        )
    }
    FullScreen(if (isTrip) "Take photos off" else "Take photos out", { if (!busy) onBack() }, wide = true) {
        Column(Modifier.fillMaxSize()) {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = tileSize()),
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Hint("Tap the photos to take out. They stay in the album.")
                        partly?.let { Problem(it) }
                        val wrong = problem
                        if (items == null) {
                            if (wrong != null) TryAgain(wrong) { again++ } else Progress("Fetching the photos…")
                        } else if (wrong != null) {
                            Problem(wrong)
                        }
                    }
                }
                items(items ?: emptyList(), key = { it.id }) { item ->
                    val picked = item.id in chosen
                    Box(
                        Modifier.photoTile()
                            .selectable(selected = picked, enabled = !busy, role = Role.Checkbox) { chosen = if (picked) chosen - item.id else chosen + item.id },
                    ) {
                        val all = items ?: emptyList()
                        val at = remember(all, item.id) { all.indexOfFirst { it.id == item.id } }
                        AlbumPicture(api, item.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = PeopleJson.tileWords(item, at, all.size))
                        if (picked) PickedOverlay()
                    }
                }
            }
            Button(modifier = Modifier.fillMaxWidth().padding(12.dp), enabled = !busy && chosen.isNotEmpty(), onClick = { confirming = true }) {
                Text(if (busy) "Taking them out…" else if (chosen.isEmpty()) "Choose photos to take out" else "Take ${chosen.size} out")
            }
        }
    }
}

/**
 * Putting photographs already in the album on a trip, on one of its activities, or in a collection, as the website's
 * "add" pages do: search the whole album, or ask for the ones nothing has claimed. An activity starts with the photos
 * already on its own trip, the ones most likely wanted, and the whole album is a tap away. Only a member's own photos (anything, for an
 * admin) can be put here; the others are shown but cannot be chosen. Anything that would be seen by more people
 * than see it now is said first.
 */
@Composable
internal fun AddFromAlbumDialog(api: AlbumApi, target: AddTarget, onAdded: () -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var words by remember { mutableStateOf("") }
    var loose by remember { mutableStateOf(false) }
    // Only an activity is offered its trip's own photos: a trip's are already on it, and a collection is on no trip.
    val tripOfIt = target.tripId?.takeIf { target.kind == "activity" }
    var fromTrip by remember { mutableStateOf(tripOfIt != null) }
    var asked by remember { mutableIntStateOf(0) }
    // What the list on screen was searched with: "Show more" asks for more of that same search, whatever has been
    // typed in the box since.
    var searchedWords by remember { mutableStateOf("") }
    var searchedLoose by remember { mutableStateOf(false) }
    var searchedTrip by remember { mutableStateOf<String?>(null) }
    var items by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var warnings by remember { mutableStateOf<List<String>?>(null) }
    LaunchedEffect(asked) {
        items = null
        next = null
        val forWords = words
        val forTrip = tripOfIt?.takeIf { fromTrip }
        val forLoose = loose && forTrip == null
        val got = arrangeAsk({ problem = it }) { api.candidates(target, forWords, forLoose, forTrip, null) }
        if (got != null) {
            searchedWords = forWords
            searchedLoose = forLoose
            searchedTrip = forTrip
            items = got.items
            next = got.next
        }
    }

    /** Puts what was chosen here. Called while already marked busy. */
    suspend fun addNow(ids: List<String>) {
        val done = arrangeAsk({ problem = it }) { api.putThere(target, ids) }
        if (done != null) {
            said = Helpers.filedLine(done, target.where)
            chosen = emptySet()
            onAdded()
            asked++
        } else if (ids.size > 200) {
            // So many go to the album in parts, and some parts may have got there before it failed: both lists are
            // fetched again, so they show what really happened.
            problem = "Some of them may already have been added before this went wrong. The photos below were fetched again: anything still listed was not added. ${problem ?: ""}".trim()
            chosen = emptySet()
            onAdded()
            asked++
        }
    }

    warnings?.let { lines ->
        AlertDialog(
            onDismissRequest = { warnings = null },
            title = { Text("Before you add them") },
            text = {
                Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (line in lines) Problem(line)
                }
            },
            confirmButton = {
                Button(onClick = {
                    warnings = null
                    val ids = chosen.toList()
                    scope.launchBusy({ busy }, { busy = it }) { addNow(ids) }
                }) { Text("Add them anyway") }
            },
            dismissButton = { OutlinedButton(onClick = { warnings = null }) { Text("Cancel") } },
        )
    }
    val list = items ?: emptyList()
    FullScreen("Add from the album", { if (!busy) onClose() }, wide = true) {
        Column(Modifier.fillMaxSize()) {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = tileSize()),
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (tripOfIt != null) {
                            // Two plain choices side by side: the trip's own photos, or anything in the album.
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                ChoiceChip("From this trip", fromTrip, Modifier.weight(1f)) { if (!busy && !fromTrip) { fromTrip = true; chosen = emptySet(); asked++ } }
                                ChoiceChip("From the whole album", !fromTrip, Modifier.weight(1f)) { if (!busy && fromTrip) { fromTrip = false; chosen = emptySet(); asked++ } }
                            }
                        }
                        Hint(
                            if (tripOfIt != null && fromTrip) "Photos already on this trip. Anything already on this activity is not shown. Only photos you added can be put here, unless you are an admin."
                            else "Photos already in the album. Anything already here is not shown. Only photos you added can be put here, unless you are an admin.",
                        )
                        OutlinedTextField(value = words, onValueChange = { words = it }, label = { Text("Words, a place, or a file name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        if (!(tripOfIt != null && fromTrip)) {
                            Line("Only photos on no trip and in no collection", if (loose) "Yes" else "No", chosen = loose) { if (!busy) { loose = !loose; chosen = emptySet(); asked++ } }
                        }
                        val wrong = problem
                        OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy && (items != null || wrong != null), onClick = { chosen = emptySet(); asked++ }) { Text("Search") }
                        said?.let { Said(it) }
                        if (items == null) {
                            if (wrong != null) TryAgain(wrong) { asked++ } else Progress("Looking through the album…")
                        } else if (wrong != null) {
                            Problem(wrong)
                        }
                        if (items != null && list.isEmpty() && wrong == null) Text("Nothing matches that. Try fewer words.")
                    }
                }
                items(list, key = { it.id }) { item ->
                    val picked = item.id in chosen
                    Box(
                        Modifier.photoTile()
                            .selectable(selected = picked, enabled = item.mine && !busy, role = Role.Checkbox) { chosen = if (picked) chosen - item.id else chosen + item.id },
                    ) {
                        val at = remember(list, item.id) { list.indexOfFirst { it.id == item.id } }
                        AlbumPicture(api, item.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = PeopleJson.tileWords(item, at, list.size))
                        if (picked) PickedOverlay()
                        if (!item.mine) DimOverlay()
                        val mark = when {
                            !item.mine -> "Not yours"
                            item.video -> "Video"
                            else -> null
                        }
                        if (mark != null) {
                            TileMark(mark, Modifier.align(Alignment.BottomStart))
                        }
                    }
                }
                val more = next
                if (more != null) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        OutlinedButton(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp), enabled = !busy, onClick = {
                            // More of the search the list came from, not of whatever is in the box now.
                            val search = asked
                            val forWords = searchedWords
                            val forLoose = searchedLoose
                            val forTrip = searchedTrip
                            scope.launchBusy({ busy }, { busy = it }) {
                                val got = arrangeAsk({ problem = it }) { api.candidates(target, forWords, forLoose, forTrip, more) }
                                // A new search begun meanwhile has its own list: this page is not put into it.
                                if (got != null && search == asked) {
                                    val have = (items ?: emptyList()).map { it.id }.toSet()
                                    items = (items ?: emptyList()) + got.items.filter { it.id !in have }
                                    next = got.next
                                }
                            }
                        }) { Text("Show more") }
                    }
                }
            }
            Button(
                modifier = Modifier.fillMaxWidth().padding(12.dp),
                enabled = !busy && chosen.isNotEmpty(),
                onClick = {
                    val ids = chosen.toList()
                    scope.launchBusy({ busy }, { busy = it }) {
                        val lines = arrangeAsk({ problem = it }) { api.widening(target, ids) }
                        if (lines != null) {
                            if (lines.isEmpty()) addNow(ids) else warnings = lines
                        }
                    }
                },
            ) {
                Text(
                    when {
                        busy -> "Working…"
                        chosen.isEmpty() -> "Choose photos"
                        target.kind == "trip" -> "Put ${chosen.size} on the trip"
                        target.kind == "activity" -> "Put ${chosen.size} on the activity"
                        else -> "Add ${chosen.size} to the collection"
                    },
                )
            }
        }
    }
}
