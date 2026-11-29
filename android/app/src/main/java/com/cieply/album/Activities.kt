package com.cieply.album

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
 * One of a trip's activities, as its page on the website shows it: its figures (distance, time, climb, speed), its
 * description, its photos and its route, drawn as a plain line. Whoever made the trip (or an admin) can change it or
 * delete it, as on the website, and can import a track file from the phone into the trip, which the album turns into
 * activities as the website's importer does.
 */

/** One figure of an activity, in the website's own words: "Distance", "5.00 mi". */
data class ActivityStat(val label: String, val value: String)

/** An activity's page. Its times are the clock's on the trip ("2025-08-12T15:04"); `line` is its route as (lat, lng). */
data class ActivityPage(
    val id: String,
    val title: String,
    val type: String,
    val label: String,
    val start: String,
    val end: String,
    val timezone: String,
    val description: String?,
    /** Who was on it, by member id. None named means everybody on the trip. */
    val participants: List<String>,
    val page: String,
    val tripId: String,
    val tripSlug: String,
    val tripTitle: String,
    val stats: List<ActivityStat>,
    val hasTrack: Boolean,
    val line: List<Pair<Double, Double>>,
    val items: List<AlbumItem>,
    /** Whether this member arranges the trip, and so may change or delete the activity. */
    val canEdit: Boolean,
    val kinds: List<OutingKind>,
    /** The family, for saying who was there; empty for anyone who may not change it. */
    val members: List<Choice>,
) {
    /** The activity as the rest of the app knows activities: for putting photos on it. */
    val outing: Outing get() = Outing(id, title, label, start, end)
}

/** One track an import made, and the activity made with it, when there is one. */
data class ImportedTrack(val name: String, val activityId: String?, val pointCount: Int, val distanceM: Double, val hasType: Boolean)

/** What an import found in the file. */
data class ImportSummary(val kind: String, val format: String?, val pointsRead: Int, val tracks: List<ImportedTrack>, val skipped: List<String>)

/** How an import is going: the album's word for it ("created", "active", "completed", "failed"), and how it ended. */
data class ImportState(val state: String, val summary: ImportSummary?, val error: String?) {
    val finished: Boolean get() = state == "completed" || state == "failed" || state == "cancelled"
}

/** Reading the album's answers about activities and track imports, and writing what the app sends. Plain JVM: tested. */
object ActivityJson {
    private fun text(o: JSONObject, key: String): String? = if (!o.has(key) || o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }

    private fun objects(array: JSONArray?): List<JSONObject> = if (array == null) emptyList() else (0 until array.length()).mapNotNull { array.optJSONObject(it) }

    fun page(body: String): ActivityPage {
        val root = JSONObject(body)
        val a = root.getJSONObject("activity")
        val trip = root.getJSONObject("trip")
        val track = if (root.isNull("track")) null else root.optJSONObject("track")
        val line = track?.optJSONArray("line")?.let { points ->
            (0 until points.length()).mapNotNull { i ->
                val p = points.optJSONArray(i) ?: return@mapNotNull null
                if (p.length() < 2) null else Pair(p.getDouble(0), p.getDouble(1))
            }
        } ?: emptyList()
        val there = a.optJSONArray("participants")
        return ActivityPage(
            id = a.getString("id"),
            title = a.getString("title"),
            type = a.optString("type", "OTHER"),
            label = text(a, "label") ?: "",
            start = a.getString("start"),
            end = a.getString("end"),
            timezone = text(a, "timezone") ?: "UTC",
            description = text(a, "description"),
            participants = if (there == null) emptyList() else (0 until there.length()).map { there.getString(it) },
            page = text(a, "page") ?: "",
            tripId = trip.getString("id"),
            tripSlug = trip.getString("slug"),
            tripTitle = text(trip, "title") ?: "",
            stats = objects(root.optJSONArray("stats")).map { ActivityStat(it.getString("label"), it.getString("value")) },
            hasTrack = track != null,
            line = line,
            items = if (root.has("items")) AlbumJson.items(body).items else emptyList(),
            canEdit = root.optBoolean("canEdit", false),
            kinds = objects(root.optJSONArray("types")).map { OutingKind(it.getString("type"), text(it, "label") ?: it.getString("type")) },
            members = objects(root.optJSONArray("members")).map { Choice(it.getString("id"), text(it, "label") ?: "") },
        )
    }

    fun saveRequest(title: String, type: String, start: String, end: String, description: String, participants: List<String>): String =
        JSONObject()
            .put("title", title.trim())
            .put("type", type)
            .put("start", start)
            .put("end", end)
            .put("description", description.trim())
            .put("participants", JSONArray(participants))
            .toString()

    fun deleteRequest(deleteTrack: Boolean): String = JSONObject().put("deleteTrack", deleteTrack).toString()

    /** The job the album started for an import. */
    fun importStarted(body: String): String = JSONObject(body).getString("jobId")

    fun importState(body: String): ImportState {
        val root = JSONObject(body)
        val s = if (root.isNull("summary")) null else root.optJSONObject("summary")
        return ImportState(
            root.optString("state", ""),
            s?.let { summary ->
                val skipped = summary.optJSONArray("skipped")
                ImportSummary(
                    kind = summary.optString("kind", ""),
                    format = text(summary, "format"),
                    pointsRead = summary.optInt("pointsRead", 0),
                    tracks = objects(summary.optJSONArray("tracks")).map {
                        ImportedTrack(it.optString("name", "Track"), text(it, "activityId"), it.optInt("pointCount", 0), it.optDouble("distanceM", 0.0), text(it, "type") != null)
                    },
                    skipped = if (skipped == null) emptyList() else (0 until skipped.length()).map { skipped.optString(it) }.filter { it.isNotBlank() },
                )
            },
            text(root, "error"),
        )
    }
}

/** The words and shapes of the activity page that need no phone to work out. Plain JVM: tested. */
object ActivityText {
    private val day: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, MMM d, yyyy", Locale.US)
    private val wall: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")

    /** "2025-08-12T15:04" as a date and a time, or null when it is not one. */
    fun parseWall(value: String): LocalDateTime? = try {
        LocalDateTime.parse(value.take(16), wall)
    } catch (e: Exception) {
        null
    }

    /** When it happened, as the website's heading says it: "Mon, Aug 11, 2025, 8:00 AM – 11:00 AM", with the end's day when it is another. */
    fun whenLine(start: String, end: String): String {
        val s = parseWall(start) ?: return "${start.replace('T', ' ')} – ${end.replace('T', ' ')}"
        val e = parseWall(end)
        val from = "${s.format(day)}, ${Helpers.clock(s.hour, s.minute)}"
        if (e == null) return from
        val to = if (e.toLocalDate() == s.toLocalDate()) Helpers.clock(e.hour, e.minute) else "${e.format(day)}, ${Helpers.clock(e.hour, e.minute)}"
        return "$from – $to"
    }

    /** Metres as the website shows a distance, in miles: two decimals under ten miles, one above. */
    fun miles(meters: Double): String {
        val mi = meters / 1609.344
        return String.format(Locale.US, if (meters >= 16_093) "%.1f mi" else "%.2f mi", mi)
    }

    private fun count(n: Int): String = String.format(Locale.US, "%,d", n)

    /** One line for a track the import made: "Morning walk · 1,204 points · 3.10 mi". */
    fun importedLine(t: ImportedTrack): String =
        listOfNotNull(t.name, "${count(t.pointCount)} points", if (t.distanceM > 0 && t.hasType) miles(t.distanceM) else null).joinToString(" · ")

    /** What the import read, in a line: "GPX file · 2,408 points read". */
    fun importHeadline(s: ImportSummary): String {
        val what = (s.kind.uppercase(Locale.US) + (s.format?.let { " ($it)" } ?: "")).ifBlank { "The file" }
        val made = when (s.tracks.size) {
            0 -> "nothing was added"
            1 -> "1 track added"
            else -> "${s.tracks.size} tracks added"
        }
        return "$what · ${count(s.pointsRead)} points read · $made"
    }

    /**
     * Why a file should not be sent at all, or null to send it. The album reads GPX, FIT and Google Timeline (.json)
     * files and tells the rest apart by what is in them, so only a kind it is known not to read is stopped here.
     */
    fun fileProblem(name: String): String? {
        val ext = name.substringAfterLast('.', "").lowercase(Locale.US)
        return when (ext) {
            "tcx" -> "The album does not read TCX files. Export the activity as a GPX or FIT file from the same app instead."
            "kml", "kmz" -> "The album does not read KML files. Export a GPX file instead."
            "jpg", "jpeg", "png", "heic", "mp4", "mov" -> "That is a photo or video, not a track. Use \"Add from this phone\" for photos."
            else -> null
        }
    }

    /**
     * The route fitted inside a box `width` by `height` with `pad` all round, as points to draw. East is right and
     * north up; a degree of longitude is narrowed by the latitude, so the shape is the one a map would show.
     */
    fun fit(line: List<Pair<Double, Double>>, width: Float, height: Float, pad: Float): List<Pair<Float, Float>> {
        if (line.isEmpty() || width <= 2 * pad || height <= 2 * pad) return emptyList()
        val minLat = line.minOf { it.first }
        val maxLat = line.maxOf { it.first }
        val minLng = line.minOf { it.second }
        val maxLng = line.maxOf { it.second }
        val squeeze = Math.cos(Math.toRadians((minLat + maxLat) / 2)).coerceAtLeast(0.01)
        val spanX = (maxLng - minLng) * squeeze
        val spanY = maxLat - minLat
        val roomX = width - 2 * pad
        val roomY = height - 2 * pad
        val scale = when {
            spanX <= 0 && spanY <= 0 -> 0.0
            spanX <= 0 -> roomY / spanY
            spanY <= 0 -> roomX / spanX
            else -> minOf(roomX / spanX, roomY / spanY)
        }
        // Centred in whatever room the shape leaves.
        val offX = pad + (roomX - spanX * scale) / 2
        val offY = pad + (roomY - spanY * scale) / 2
        return line.map { (lat, lng) ->
            Pair((offX + (lng - minLng) * squeeze * scale).toFloat(), (offY + (maxLat - lat) * scale).toFloat())
        }
    }
}

/** Reads one activity's page. */
fun AlbumApi.activity(id: String): ActivityPage = try {
    ActivityJson.page(getJson("/api/v1/activities/${java.net.URLEncoder.encode(id, "UTF-8")}"))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's activity could not be read.")
}

/** Saves an activity's title, kind, times, description and who was there; answers with the page as it now is. */
fun AlbumApi.saveActivity(id: String, title: String, type: String, start: String, end: String, description: String, participants: List<String>): ActivityPage = try {
    ActivityJson.page(postJson("/api/v1/activities/${java.net.URLEncoder.encode(id, "UTF-8")}", ActivityJson.saveRequest(title, type, start, end, description, participants)))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album saved it, but its answer could not be read. Go back and open the activity again.")
}

fun AlbumApi.deleteActivity(id: String, deleteTrack: Boolean) {
    postJson("/api/v1/activities/${java.net.URLEncoder.encode(id, "UTF-8")}/delete", ActivityJson.deleteRequest(deleteTrack))
}

/** Sends a track file's own bytes to be imported into a trip, and answers with the job to ask after. */
fun AlbumApi.importTrack(context: Context, uri: Uri, fileName: String, bytes: Long?, tripId: String): String {
    val body = object : RequestBody() {
        override fun contentType() = "application/octet-stream".toMediaTypeOrNull()
        override fun contentLength() = bytes ?: -1L
        override fun isOneShot() = false
        override fun writeTo(sink: BufferedSink) {
            val input = context.contentResolver.openInputStream(uri) ?: throw AlbumException("The phone would not open that file.")
            input.use { sink.writeAll(it.source()) }
        }
    }
    val headers = mapOf("x-file-name" to Helpers.encodeFileName(fileName), "x-trip-id" to tripId, "x-source-hint" to "auto")
    return try {
        ActivityJson.importStarted(postBody("/api/v1/tracks/import", body, headers))
    } catch (e: org.json.JSONException) {
        throw AlbumException("The album took the file, but its answer could not be read.")
    }
}

fun AlbumApi.importState(jobId: String): ImportState = try {
    ActivityJson.importState(getJson("/api/v1/tracks/import/${java.net.URLEncoder.encode(jobId, "UTF-8")}"))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's answer about the import could not be read.")
}

/** Asks the album something off the main thread. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> askAlbum(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(if (e is AlbumException) e.message else "Could not reach the album: ${e.message ?: e.javaClass.simpleName}")
    null
}

private val PaleBox = Color(0xFFE6E9EE)
private val dayButton: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.US)

/** The route as a line on a plain background, green where it set off and rust where it ended. No map underneath. */
@Composable
private fun TrackShape(line: List<Pair<Double, Double>>, modifier: Modifier = Modifier) {
    Canvas(modifier.background(PaleBox)) {
        val points = ActivityText.fit(line, size.width, size.height, 12.dp.toPx())
        if (points.isEmpty()) return@Canvas
        val path = Path()
        points.forEachIndexed { i, (x, y) -> if (i == 0) path.moveTo(x, y) else path.lineTo(x, y) }
        drawPath(path, Navy, style = Stroke(width = 4.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        val (sx, sy) = points.first()
        val (ex, ey) = points.last()
        drawCircle(Rust, radius = 7.dp.toPx(), center = Offset(ex, ey))
        drawCircle(Good, radius = 7.dp.toPx(), center = Offset(sx, sy))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OutingDayButton(day: LocalDate, modifier: Modifier = Modifier, onChange: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier, onClick = { open = true }) { Text(day.format(dayButton), maxLines = 1) }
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
private fun OutingTimeButton(hour: Int, minute: Int, onChange: (Int, Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(onClick = { open = true }) { Text(Helpers.clock(hour, minute), maxLines = 1) }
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
private fun KindChip(label: String, chosen: Boolean, onClick: () -> Unit) {
    Text(
        label,
        color = if (chosen) Color.White else Navy,
        fontWeight = if (chosen) FontWeight.Bold else FontWeight.Normal,
        modifier = Modifier.background(if (chosen) Navy else PaleBox).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
    )
}

/** Changes an activity as the website's edit form does: title, kind, times, who was there and its description. */
@Composable
private fun EditActivityDialog(api: AlbumApi, page: ActivityPage, onSaved: (ActivityPage) -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    val from = ActivityText.parseWall(page.start) ?: LocalDateTime.now()
    val to = ActivityText.parseWall(page.end) ?: from
    var title by remember { mutableStateOf(page.title) }
    var kind by remember { mutableStateOf(page.type) }
    var startDay by remember { mutableStateOf(from.toLocalDate()) }
    var startHour by remember { mutableIntStateOf(from.hour) }
    var startMinute by remember { mutableIntStateOf(from.minute) }
    var endDay by remember { mutableStateOf(to.toLocalDate()) }
    var endHour by remember { mutableIntStateOf(to.hour) }
    var endMinute by remember { mutableIntStateOf(to.minute) }
    var description by remember { mutableStateOf(page.description ?: "") }
    var there by remember { mutableStateOf(page.participants.toSet()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("Change this activity") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (page.kinds.isNotEmpty()) {
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (k in page.kinds) KindChip(k.label, k.type == kind) { kind = k.type }
                    }
                }
                Text("Starts", fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutingDayButton(startDay, Modifier.weight(1f)) { startDay = it; if (endDay.isBefore(it)) endDay = it }
                    OutingTimeButton(startHour, startMinute) { h, m -> startHour = h; startMinute = m }
                }
                Text("Ends", fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutingDayButton(endDay, Modifier.weight(1f)) { endDay = it }
                    OutingTimeButton(endHour, endMinute) { h, m -> endHour = h; endMinute = m }
                }
                Text("Times are the clock's where the trip was (${page.timezone}). Photos taken in these hours are put on the activity.", style = MaterialTheme.typography.bodySmall)
                if (page.members.isNotEmpty()) {
                    Text("Who was there", fontWeight = FontWeight.Bold)
                    Text(
                        if (there.isEmpty()) "Nobody ticked means everybody on the trip." else "Only photos taken by the people ticked are put on it.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    for (m in page.members) {
                        val ticked = m.id in there
                        Row(Modifier.fillMaxWidth().clickable { there = if (ticked) there - m.id else there + m.id }, verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = ticked, onCheckedChange = { there = if (it) there + m.id else there - m.id })
                            Text(m.label)
                        }
                    }
                }
                OutlinedTextField(value = description, onValueChange = { description = it }, label = { Text("Notes") }, minLines = 3, modifier = Modifier.fillMaxWidth())
                problem?.let { Text(it, color = Rust) }
            }
        },
        confirmButton = {
            Button(
                enabled = !busy && title.isNotBlank(),
                onClick = {
                    scope.launch {
                        busy = true
                        // Kept in the order the family is listed, so the same choice always reads the same.
                        val named = page.members.map { it.id }.filter { it in there } + there.filter { id -> page.members.none { it.id == id } }
                        val saved = askAlbum({ problem = it }) {
                            api.saveActivity(page.id, title, kind, Helpers.wallTime(startDay, startHour, startMinute), Helpers.wallTime(endDay, endHour, endMinute), description, named)
                        }
                        busy = false
                        if (saved != null) onSaved(saved)
                    }
                },
            ) { Text(if (busy) "Saving…" else "Save") }
        },
        dismissButton = { OutlinedButton(enabled = !busy, onClick = onClose) { Text("Cancel") } },
    )
}

/** Deletes an activity once it is confirmed, its track too when that is ticked. Its photos stay on the trip. */
@Composable
private fun DeleteActivityDialog(api: AlbumApi, page: ActivityPage, onDeleted: () -> Unit, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var withTrack by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("Delete \"${page.title}\"?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Its photos stay on the trip, and go on whatever other activity covers the time they were taken. This cannot be undone.")
                if (page.hasTrack) {
                    Row(Modifier.fillMaxWidth().clickable { withTrack = !withTrack }, verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = withTrack, onCheckedChange = { withTrack = it })
                        Text("Also delete its track")
                    }
                    if (withTrack) Text("Photos placed on the map by this track are placed again from the trip's other tracks.", style = MaterialTheme.typography.bodySmall)
                }
                problem?.let { Text(it, color = Rust) }
            }
        },
        confirmButton = {
            Button(
                enabled = !busy,
                onClick = {
                    scope.launch {
                        busy = true
                        val done = askAlbum({ problem = it }) { api.deleteActivity(page.id, withTrack) }
                        busy = false
                        if (done != null) onDeleted()
                    }
                },
            ) { Text(if (busy) "Deleting…" else "Delete activity") }
        },
        dismissButton = { OutlinedButton(enabled = !busy, onClick = onClose) { Text("Keep it") } },
    )
}

/** The top of an activity's page: what and when it was, what can be done with it, its figures, route and description. */
@Composable
private fun ActivityHeader(baseUrl: String, shown: ActivityPage, said: String?, problem: String?, onAdd: () -> Unit, onShare: () -> Unit, onEdit: () -> Unit, onDelete: () -> Unit) {
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(listOf(shown.label, shown.tripTitle).filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
        Heading(shown.title)
        Text(ActivityText.whenLine(shown.start, shown.end))
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = onAdd) { Text("＋ Add from this phone") }
            OutlinedButton(onClick = onShare) { Text("Share this activity") }
            if (shown.canEdit) OutlinedButton(onClick = onEdit) { Text("Change") }
            if (shown.canEdit) OutlinedButton(onClick = onDelete) { Text("Delete") }
            if (shown.page.isNotEmpty()) {
                OutlinedButton(onClick = {
                    try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(baseUrl + shown.page)))
                    } catch (e: Exception) {
                        // No browser to open it with: nothing to do.
                    }
                }) { Text("Open on the website") }
            }
        }
        said?.let { Text(it, color = Good) }
        problem?.let { Text(it, color = Rust) }
        if (shown.stats.isNotEmpty()) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (pair in shown.stats.chunked(2)) {
                        Row(Modifier.fillMaxWidth()) {
                            for (stat in pair) {
                                Column(Modifier.weight(1f)) {
                                    Text(stat.label, style = MaterialTheme.typography.bodySmall)
                                    Text(stat.value, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                                }
                            }
                            if (pair.size == 1) Box(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
        if (shown.line.size >= 2) {
            TrackShape(shown.line, Modifier.fillMaxWidth().aspectRatio(1.3f))
            Text("The route, with north at the top: green where it set off, orange where it ended.", style = MaterialTheme.typography.bodySmall)
        } else if (!shown.hasTrack) {
            Text("No track for this one. A track file from a watch or phone app adds the route and its figures.", style = MaterialTheme.typography.bodySmall)
        }
        Text(shown.description ?: if (shown.canEdit) "No description yet. Tap Change to write one." else "No description yet.")
        Text(if (shown.items.size == 1) "1 photo" else "${shown.items.size} photos", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
        if (shown.items.isEmpty()) Text("No photos on this activity yet. Photos taken during these hours arrive on their own.")
    }
}

/**
 * One activity: what kind it was and when, its figures, its route, its description and its photos, each opened by a
 * tap. Whoever made the trip (or an admin) can change it or delete it.
 */
@Composable
internal fun ActivityScreen(api: AlbumApi, baseUrl: String, activityId: String, onBack: (String?) -> Unit, onAdd: (Outing) -> Unit) {
    var page by remember { mutableStateOf<ActivityPage?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    var viewing by remember { mutableStateOf<Int?>(null) }
    var editing by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var sharing by remember { mutableStateOf(false) }

    LaunchedEffect(api, activityId, again) {
        page = askAlbum({ problem = it }) { api.activity(activityId) } ?: page
    }

    val shown = page
    val open = viewing
    if (shown != null && open != null && shown.items.isNotEmpty()) {
        Viewer(api, baseUrl, shown.items, open, shown.title, onClose = { viewing = null })
        return
    }
    BackHandler { onBack(null) }
    if (shown != null) {
        if (editing) EditActivityDialog(api, shown, onSaved = { page = it; editing = false; said = "Saved." }, onClose = { editing = false })
        if (deleting) DeleteActivityDialog(api, shown, onDeleted = { deleting = false; onBack("Deleted the activity ${shown.title}. Its photos are still on the trip.") }, onClose = { deleting = false })
        if (sharing) ShareDialog(api, "activity", shown.tripSlug, shown.id, onClose = { sharing = false })
    }

    LazyVerticalGrid(
        columns = GridCells.Fixed(3),
        modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { onBack(null) }) { Text("‹ Back") }
                if (shown == null) {
                    problem?.let { Text(it, color = Rust) }
                    if (problem == null) Progress("Fetching the activity…")
                    else OutlinedButton(onClick = { again++ }) { Text("Try again") }
                } else {
                    ActivityHeader(baseUrl, shown, said, problem, onAdd = { onAdd(shown.outing) }, onShare = { sharing = true }, onEdit = { said = null; editing = true }, onDelete = { said = null; deleting = true })
                }
            }
        }
        val list = shown?.items ?: emptyList()
        items(list, key = { it.id }) { entry ->
            Box(Modifier.aspectRatio(1f).background(PaleBox).clickable { viewing = list.indexOfFirst { it.id == entry.id }.coerceAtLeast(0) }) {
                AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop)
                if (entry.video) {
                    Text("Video", color = Color.White, style = MaterialTheme.typography.labelSmall, modifier = Modifier.align(Alignment.BottomStart).background(Color(0xCC000000)).padding(horizontal = 4.dp, vertical = 2.dp))
                }
            }
        }
    }
}

/** A file the member picked, as the phone describes it. */
private data class PickedFile(val uri: Uri, val name: String, val bytes: Long?)

private fun describe(context: Context, uri: Uri): PickedFile {
    var name: String? = null
    var bytes: Long? = null
    try {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val s = c.getColumnIndex(OpenableColumns.SIZE)
                if (n >= 0 && !c.isNull(n)) name = c.getString(n)
                if (s >= 0 && !c.isNull(s)) bytes = c.getLong(s)
            }
        }
    } catch (e: Exception) {
        // Described as well as it can be: the album tells files apart by what is in them too.
    }
    return PickedFile(uri, name?.takeIf { it.isNotBlank() } ?: (uri.lastPathSegment ?: "track"), bytes)
}

/** Where an import from this phone has got to. */
private sealed interface Importing {
    data object Choosing : Importing
    data class Sending(val name: String) : Importing
    data class Reading(val name: String, val trouble: Boolean) : Importing
    data class Done(val name: String, val summary: ImportSummary) : Importing
    data class Failed(val name: String?, val message: String) : Importing
}

/**
 * Imports a track file from the phone into a trip, as the website's importer does: each GPX or FIT file becomes an
 * activity with its route and figures, and a Google Timeline export a trace for each day. Only whoever made the trip
 * (or an admin) is offered this.
 */
@Composable
internal fun TrackImportDialog(api: AlbumApi, trip: Trip, onOpen: (String) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var at by remember { mutableStateOf<Importing>(Importing.Choosing) }

    fun start(file: PickedFile) {
        ActivityText.fileProblem(file.name)?.let { at = Importing.Failed(file.name, it); return }
        scope.launch {
            at = Importing.Sending(file.name)
            var problem: String? = null
            val jobId = askAlbum({ if (it != null) problem = it }) { api.importTrack(context, file.uri, file.name, file.bytes, trip.id) }
            if (jobId == null) {
                at = Importing.Failed(file.name, problem ?: "The file could not be sent.")
                return@launch
            }
            at = Importing.Reading(file.name, false)
            // As the website's importer asks: every second at first, then every three, for longer than the album lets
            // an import run. A question that goes unanswered is asked again; only the album's own answer ends it.
            val until = System.currentTimeMillis() + 65 * 60_000L
            var asked = 0
            while (System.currentTimeMillis() < until) {
                delay(if (asked < 10) 1000L else 3000L)
                asked++
                var trouble: String? = null
                val state = askAlbum({ if (it != null) trouble = it }) { api.importState(jobId) }
                if (state == null) {
                    at = Importing.Reading(file.name, true)
                    if (trouble?.startsWith("The album did not accept this sign-in") == true) {
                        at = Importing.Failed(file.name, "$trouble The import carries on at the album without the phone.")
                        return@launch
                    }
                    continue
                }
                at = Importing.Reading(file.name, false)
                if (state.state == "completed" && state.summary != null) {
                    at = Importing.Done(file.name, state.summary)
                    return@launch
                }
                if (state.finished) {
                    at = Importing.Failed(file.name, state.error ?: "The import failed.")
                    return@launch
                }
            }
            at = Importing.Failed(file.name, "The album has not finished with it after an hour. Look on the trip's page on the website later.")
        }
    }

    val chooser = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) start(describe(context, uri))
    }
    val busy = at is Importing.Sending || at is Importing.Reading

    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Import a track into ${trip.title}") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (val now = at) {
                    is Importing.Choosing -> {
                        Text("Choose a track file saved on this phone: a GPX or FIT file from a watch, bike computer or app such as Garmin Connect, Strava, Komoot or AllTrails, or a Google Timeline export (.json).")
                        Text("Each GPX or FIT file becomes an activity on the trip, with its route, distance, time, climb and any heart-rate data, and photos taken during it are put on it.")
                        Text("How long it takes: sending the file takes as long as your connection needs. The album then reads it, which is usually under a minute for a GPX or FIT file, and can be several minutes for a large Google export. The album reads one file at a time, so it may wait a little behind someone else's.", style = MaterialTheme.typography.bodySmall)
                        Text("TCX and KML files are not read: export a GPX instead.", style = MaterialTheme.typography.bodySmall)
                    }
                    is Importing.Sending -> {
                        Progress("Sending ${now.name} to the album…")
                        Text("Keep this open until it has gone. A big file on a slow connection can take a few minutes.", style = MaterialTheme.typography.bodySmall)
                    }
                    is Importing.Reading -> {
                        Progress(if (now.trouble) "The album is reading ${now.name}… (trying to reach it again)" else "The album is reading ${now.name}…")
                        Text("This is usually under a minute for a GPX or FIT file, and can be several minutes for a large Google export. The file is safely at the album now: if you close this, the import carries on and its activities appear on the trip when it is done.", style = MaterialTheme.typography.bodySmall)
                    }
                    is Importing.Done -> {
                        Text("Imported ${now.name}", fontWeight = FontWeight.Bold, color = Good)
                        Text(ActivityText.importHeadline(now.summary))
                        for (t in now.summary.tracks) {
                            val made = t.activityId
                            if (made != null) OutlinedButton(onClick = { onOpen(made) }, modifier = Modifier.fillMaxWidth()) { Text("Open: ${ActivityText.importedLine(t)}") }
                            else Text(ActivityText.importedLine(t))
                        }
                        for (s in now.summary.skipped) Text(s, color = Rust)
                        if (now.summary.tracks.isNotEmpty()) Text("Photos are placed on the map from the new track over the next few minutes.", style = MaterialTheme.typography.bodySmall)
                    }
                    is Importing.Failed -> {
                        Text(now.name?.let { "Could not import $it" } ?: "Could not import that file", fontWeight = FontWeight.Bold)
                        Text(now.message, color = Rust)
                    }
                }
            }
        },
        confirmButton = {
            if (!busy) {
                Button(onClick = { chooser.launch(arrayOf("*/*")) }) { Text(if (at is Importing.Choosing) "Choose a track file" else "Import another file") }
            }
        },
        dismissButton = { OutlinedButton(onClick = onClose) { Text(if (at is Importing.Reading) "Close (it carries on)" else "Close") } },
    )
}
