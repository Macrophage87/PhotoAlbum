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
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.draw.clip

/*
 * One of a trip's activities, as its page on the website shows it: its figures (distance, time, climb, speed), its
 * description, its photos and its route, drawn as a plain line. Whoever made the trip (or an admin) can change it or
 * delete it, as on the website, and can import a route file from the phone into the trip, which the album turns into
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
                        ImportedTrack(it.optString("name", "Route"), text(it, "activityId"), it.optInt("pointCount", 0), it.optDouble("distanceM", 0.0), text(it, "type") != null)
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
            1 -> "1 route added"
            else -> "${s.tracks.size} routes added"
        }
        return "$what · ${count(s.pointsRead)} points read · $made"
    }

    /**
     * Why a file should not be sent at all, or null to send it. The app makes GPX, FIT and TCX files ready itself
     * (TrackFiles.prepare); the album also reads Google Timeline (.json) files and tells the rest apart by what is in
     * them, so only a kind it is known not to read is stopped here.
     */
    fun fileProblem(name: String): String? {
        val ext = name.substringAfterLast('.', "").lowercase(Locale.US)
        return when (ext) {
            "kml", "kmz" -> "The album does not read KML files. Export the activity as a GPX file from the same app instead."
            "jpg", "jpeg", "png", "heic", "mp4", "mov" -> "That is a photo or video, not a route file. Use \"Add photos\" for photos and videos."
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

/**
 * Sends a file's own bytes, as they are, to be imported into a trip, and answers with the job to ask after. For files
 * the phone does not make ready itself (a Google Timeline export, which can be very large): a GPX, FIT or TCX file
 * goes through TrackFiles.prepare and importPrepared instead, so that the health switch applies to it.
 */
fun AlbumApi.importTrack(context: Context, uri: Uri, fileName: String, bytes: Long?, tripId: String, hint: String = "auto"): String {
    val body = object : RequestBody() {
        override fun contentType() = "application/octet-stream".toMediaTypeOrNull()
        override fun contentLength() = bytes ?: -1L
        override fun isOneShot() = false
        override fun writeTo(sink: BufferedSink) {
            val input = context.contentResolver.openInputStream(uri) ?: throw AlbumException("The phone would not open that file.")
            input.use { sink.writeAll(it.source()) }
        }
    }
    val headers = mapOf("x-file-name" to Helpers.encodeFileName(fileName), "x-trip-id" to tripId, "x-source-hint" to hint)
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
/** Asks the album something off the main thread, in a way that stops when the asking is called off. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> askAlbum(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    runInterruptible(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: OutOfMemoryError) {
    say("This file is too large for this phone to make ready.")
    null
} catch (e: Exception) {
    say(if (e is TrackFileException) e.message else reachProblem(e))
    null
}


/**
 * The route as a line on a plain background, with a green dot marked S where it set off and a rust one marked E where
 * it ended, so the two are told apart without their colors. No map underneath.
 */
@Composable
private fun TrackShape(line: List<Pair<Double, Double>>, modifier: Modifier = Modifier) {
    val measurer = rememberTextMeasurer()
    // At the app's least size, and growing with the phone's "Font size" like any other words.
    val letter = TextStyle(color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold)
    val startMark = remember(measurer) { measurer.measure("S", letter) }
    val endMark = remember(measurer) { measurer.measure("E", letter) }
    // Fixed colours for the dots, the same in the light and the dark: white letters are on both.
    val lineColor = Navy
    val endColor = Color(0xFFA3311A)
    val startColor = Color(0xFF1E6B3A)
    Canvas(modifier.clip(MaterialTheme.shapes.medium).background(Pale)) {
        // Each dot is sized from its letter, so a letter made large never spills out of it, and the line is kept
        // that far in from the edges so a dot at the end is never cut off.
        val dot = maxOf(12.dp.toPx(), maxOf(startMark.size.width, startMark.size.height, endMark.size.width, endMark.size.height) / 2f + 4.dp.toPx())
        val points = ActivityText.fit(line, size.width, size.height, maxOf(14.dp.toPx(), dot + 2.dp.toPx()))
        if (points.isEmpty()) return@Canvas
        val path = Path()
        points.forEachIndexed { i, (x, y) -> if (i == 0) path.moveTo(x, y) else path.lineTo(x, y) }
        drawPath(path, lineColor, style = Stroke(width = 4.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        val (sx, sy) = points.first()
        val (ex, ey) = points.last()
        drawCircle(endColor, radius = dot, center = Offset(ex, ey))
        drawText(endMark, topLeft = Offset(ex - endMark.size.width / 2f, ey - endMark.size.height / 2f))
        drawCircle(startColor, radius = dot, center = Offset(sx, sy))
        drawText(startMark, topLeft = Offset(sx - startMark.size.width / 2f, sy - startMark.size.height / 2f))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OutingDayButton(day: LocalDate, modifier: Modifier = Modifier, onChange: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier, onClick = { open = true }) { Text(dayText(day)) }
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
private fun OutingTimeButton(hour: Int, minute: Int, modifier: Modifier = Modifier, onChange: (Int, Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(modifier = modifier, onClick = { open = true }) { Text(Helpers.clock(hour, minute)) }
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
private fun KindChip(label: String, chosen: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    ChoiceChip(label, chosen, modifier, onClick = onClick)
}

/** Changes an activity as the website's edit form does: title, kind, times, who was there and its description. */
@OptIn(ExperimentalLayoutApi::class)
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
        // A tap beside the form does not throw away what has been typed into it.
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("Change this activity") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (page.kinds.isNotEmpty()) {
                    SectionTitle("Kind of activity")
                    // Wraps onto as many rows as it needs, so every kind can be seen without scrolling sideways.
                    EvenRows(page.kinds.map { k -> cell { m -> KindChip(k.label, k.type == kind, m) { kind = k.type } } }, narrow = 2, wide = 2, modifier = Modifier.selectableGroup())
                }
                SectionTitle("Starts")
                // The day and the time sit side by side when there is room, and one under the other at a large text size.
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutingDayButton(startDay, Modifier.weight(1f)) { startDay = it; if (endDay.isBefore(it)) endDay = it }
                    OutingTimeButton(startHour, startMinute, Modifier.weight(1f)) { h, m -> startHour = h; startMinute = m }
                }
                SectionTitle("Ends")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutingDayButton(endDay, Modifier.weight(1f)) { endDay = it }
                    OutingTimeButton(endHour, endMinute, Modifier.weight(1f)) { h, m -> endHour = h; endMinute = m }
                }
                Hint("Times are the clock's where the trip was (${page.timezone}). Photos taken in these hours are put on the activity.")
                if (page.members.isNotEmpty()) {
                    SectionTitle("Who was there")
                    Text(
                        if (there.isEmpty()) "Nobody ticked means everybody on the trip." else "Only photos taken by the people ticked are put on it.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    for (m in page.members) {
                        val ticked = m.id in there
                        // The row is the tick box: one thing for TalkBack to stop on, read with the name beside it.
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(value = ticked, role = Role.Checkbox, onValueChange = { there = if (it) there + m.id else there - m.id }),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(checked = ticked, onCheckedChange = null)
                            Text(m.label, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
                OutlinedTextField(value = description, onValueChange = { description = it }, label = { Text("Description") }, minLines = 3, modifier = Modifier.fillMaxWidth())
                problem?.let { Problem(it) }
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

/** Deletes an activity once it is confirmed, its route too when that is ticked. Its photos stay on the trip. */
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
            DialogBody {
                Text("Its photos stay on the trip, and go on whatever other activity covers the time they were taken. This cannot be undone.")
                if (page.hasTrack) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(value = withTrack, role = Role.Checkbox, onValueChange = { withTrack = it }),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = withTrack, onCheckedChange = null)
                        Text("Also delete its route", modifier = Modifier.padding(start = 8.dp))
                    }
                    if (withTrack) Hint("Photos placed on the map by this route are placed again from the trip's other routes.")
                }
                problem?.let { Problem(it) }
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
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ActivityHeader(baseUrl: String, shown: ActivityPage, said: String?, problem: String?, cast: @Composable (Modifier) -> Unit, onMap: () -> Unit, onAdd: () -> Unit, onShare: () -> Unit, onEdit: () -> Unit, onDelete: () -> Unit) {
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Hint(listOf(shown.label, shown.tripTitle).filter { it.isNotBlank() }.joinToString(" · "))
        Text(ActivityText.whenLine(shown.start, shown.end))
        // Wraps onto as many rows as it needs, so no button is ever off the side of the screen.
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Add photos has a row to itself; the others share the rows under it in equal widths.
            Button(onClick = onAdd) {
                ButtonIcon(AlbumIcons.Add)
                Text("Add photos")
            }
            val even = Modifier.weight(1f)
            OutlinedButton(modifier = even, onClick = onShare) { Text("Share") }
            if (shown.items.isNotEmpty()) cast(even)
            if (shown.tripSlug.isNotEmpty()) OutlinedButton(modifier = even, onClick = onMap) { ButtonIcon(AlbumIcons.Map); Text("Map") }
            if (shown.canEdit) OutlinedButton(modifier = even, onClick = onEdit) { Text("Change") }
            if (shown.canEdit) OutlinedButton(modifier = even, onClick = onDelete) { Text("Delete") }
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
        said?.let { Said(it) }
        problem?.let { Problem(it) }
        if (shown.stats.isNotEmpty()) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (pair in shown.stats.chunked(2)) {
                        Row(Modifier.fillMaxWidth()) {
                            for (stat in pair) {
                                Column(Modifier.weight(1f)) {
                                    Hint(stat.label)
                                    Text(stat.value, style = MaterialTheme.typography.titleMedium)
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
            Hint("The route, with north at the top. The green dot marked S is where it set off, and the orange dot marked E is where it ended.")
        } else if (!shown.hasTrack) {
            Hint("This activity has no route. Importing a route file (GPX, FIT or TCX) from a watch or phone app into the trip adds the route and its figures. " + if (shown.canEdit) "On the trip's page, tap More…, then Import a route file." else "Whoever made this trip, or ${AlbumAdmin.called("an admin")}, can import one.")
        }
        Text(shown.description ?: if (shown.canEdit) "No description yet. Tap Change to write one." else "No description yet.")
        SectionTitle(if (shown.items.size == 1) "1 photo" else "${shown.items.size} photos")
        if (shown.items.isEmpty()) Text("No photos on this activity yet. Photos taken during these hours are put on it automatically.")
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
    var mapping by remember { mutableStateOf(false) }

    LaunchedEffect(api, activityId, again) {
        page = askAlbum({ problem = it }) { api.activity(activityId) } ?: page
    }

    val shown = page
    val open = viewing
    if (shown != null && open != null && shown.items.isNotEmpty()) {
        Viewer(api, baseUrl, shown.items, open, shown.title, onClose = { viewing = null })
        return
    }
    // Its map: the trip's, drawn with this activity's route alone and opened on it.
    if (shown != null && mapping) {
        BackHandler { mapping = false }
        MapScreen(api, baseUrl, MapOf("trip", shown.tripSlug, shown.title, shown.id), onBack = { mapping = false })
        return
    }
    BackHandler { onBack(null) }
    if (shown != null) {
        if (editing) EditActivityDialog(api, shown, onSaved = { page = it; editing = false; said = "Saved." }, onClose = { editing = false })
        if (deleting) DeleteActivityDialog(api, shown, onDeleted = { deleting = false; onBack("Deleted the activity ${shown.title}. Its photos are still on the trip.") }, onClose = { deleting = false })
        if (sharing) ShareDialog(api, "activity", shown.tripSlug, shown.id, onClose = { sharing = false })
    }

    Page(shown?.title ?: "Activity", onBack = { onBack(null) }, wide = true) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = tileSize()),
        modifier = Modifier.fillMaxSize().padding(horizontal = ScreenEdge),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            // Kept to a comfortable width in the middle of a tablet's grid, as other pages' words are.
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
            Column(Modifier.widthIn(max = ReadingWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (shown == null) {
                    val failed = problem
                    if (failed == null) Progress("Fetching the activity…") else TryAgain(failed) { again++ }
                } else {
                    ActivityHeader(baseUrl, shown, said, problem, cast = { m -> CastButton(api, baseUrl, shown.title, m) { shown.items.map { it.id } } }, onMap = { mapping = true }, onAdd = { onAdd(shown.outing) }, onShare = { sharing = true }, onEdit = { said = null; editing = true }, onDelete = { said = null; deleting = true })
                }
            }
            }
        }
        val list = shown?.items ?: emptyList()
        items(list, key = { it.id }) { entry ->
            Box(Modifier.photoTile().clickable(onClickLabel = "open", role = Role.Button) { viewing = list.indexOfFirst { it.id == entry.id }.coerceAtLeast(0) }) {
                val at = remember(list, entry.id) { list.indexOfFirst { it.id == entry.id } }
                AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = tileDescription(entry, at, list.size))
                if (entry.video) {
                    TileMark("Video", Modifier.align(Alignment.BottomStart))
                }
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
    return PickedFile(uri, name?.takeIf { it.isNotBlank() } ?: (uri.lastPathSegment ?: "route"), bytes)
}

/** Where an import from this phone has got to. */
private sealed interface Importing {
    data object Choosing : Importing
    data class Sending(val name: String) : Importing
    data class Reading(val name: String, val trouble: Boolean) : Importing

    /** The album read it. `summary` is null when the album did not say what it made of it. */
    data class Done(val name: String, val summary: ImportSummary?) : Importing

    /** The album has the file and is still reading it; the phone has stopped asking. */
    data class StillReading(val name: String, val message: String) : Importing
    data class Failed(val name: String?, val message: String) : Importing
}

/** The first bytes of a file, enough to tell what kind it is. */
private fun firstBytes(input: java.io.InputStream): ByteArray {
    val head = ByteArray(4096)
    var n = 0
    while (n < head.size) {
        val read = input.read(head, n, head.size - n)
        if (read < 0) break
        n += read
    }
    return head.copyOf(n)
}

/**
 * Sends a picked file to be imported into a trip, and answers with the job to ask after. A GPX, FIT or TCX file is
 * made ready on the phone first, as one shared from another app or fetched from Garmin is (TrackFiles.prepare): heart
 * rate, cadence and power are taken out unless the member chose in Settings to send them, and a TCX file becomes GPX.
 * Making one ready holds it in memory, so a very large one is refused with a word to use the website; a GPX or FIT
 * file sent with everything in it needs no making ready, and goes as it is whatever its size. Anything else (a Google
 * Timeline export) goes as it is too, for the album to tell what it is. Blocks: call off the main thread.
 */
private fun AlbumApi.importPicked(context: Context, file: PickedFile, tripId: String): String {
    val resolver = context.contentResolver
    val head = resolver.openInputStream(file.uri)?.use { firstBytes(it) } ?: throw AlbumException("The phone would not open that file.")
    val kind = TrackFiles.detect(file.name, resolver.getType(file.uri), head) ?: return importTrack(context, file.uri, file.name, file.bytes, tripId)
    val keepHealth = Tracks.keepHealth(context)
    // Nothing is to be taken out of it or changed: it goes as it is, however large, without being held in memory.
    // The phone's own verdict on what it is goes with it, since the name may say nothing or something else.
    if (TrackFiles.sentAsItIs(kind, keepHealth)) return importTrack(context, file.uri, file.name, file.bytes, tripId, if (kind == TrackKind.FIT) "fit" else "gpx")
    if ((file.bytes ?: 0L) > TrackFiles.MOST_PICKED_BYTES) throw TrackFileException(TrackFiles.TOO_LARGE_TO_PREPARE)
    val ready = try {
        val bytes = resolver.openInputStream(file.uri)?.use { TrackFiles.readAll(it, TrackFiles.MOST_PICKED_BYTES, TrackFiles.TOO_LARGE_TO_PREPARE) }
            ?: throw AlbumException("The phone would not open that file.")
        TrackFiles.prepare(kind, file.name, bytes, keepHealth)
    } catch (e: OutOfMemoryError) {
        throw TrackFileException(TrackFiles.TOO_LARGE_TO_PREPARE)
    }
    return importPrepared(ready, tripId)
}

/** How long the phone keeps asking how an import is going. The import itself carries on at the album regardless. */
private const val IMPORT_WAIT_MS = 10 * 60_000L

/**
 * Imports a route file from the phone into a trip, as the website's importer does: each GPX, FIT or TCX file becomes
 * an activity with its route and figures, and a Google Timeline export a trace for each day. Only whoever made the
 * trip (or an admin) is offered this.
 */
@Composable
internal fun TrackImportDialog(api: AlbumApi, trip: Trip, onOpen: (String) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var at by remember { mutableStateOf<Importing>(Importing.Choosing) }
    val keepHealth = remember { Tracks.keepHealth(context) }

    fun start(file: PickedFile) {
        ActivityText.fileProblem(file.name)?.let { at = Importing.Failed(file.name, it); return }
        scope.launch {
            at = Importing.Sending(file.name)
            var problem: String? = null
            val jobId = askAlbum({ if (it != null) problem = it }) { api.importPicked(context, file, trip.id) }
            if (jobId == null) {
                at = Importing.Failed(file.name, problem ?: "The file could not be sent.")
                return@launch
            }
            at = Importing.Reading(file.name, false)
            // Asked every second at first, then every three, then every ten once a minute has gone by, so a long
            // import does not keep the phone's radio busy. A question that goes unanswered (the connection dropped)
            // is asked again; the album saying no to the question itself ends the asking, and so does ten minutes.
            val started = System.currentTimeMillis()
            var asked = 0
            while (true) {
                val waited = System.currentTimeMillis() - started
                if (waited > IMPORT_WAIT_MS) break
                delay(if (asked < 10) 1000L else if (waited < 60_000L) 3000L else 10_000L)
                asked++
                val state = try {
                    withContext(Dispatchers.IO) { api.importState(jobId) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (e is AlbumException && e.status in setOf(401, 403, 404)) {
                        at = Importing.StillReading(
                            file.name,
                            if (e.status == 404) "The album no longer says how this import is going. Open the trip to see whether its activities were added."
                            else "${reachProblem(e)} The file is at the album, and the import carries on there without the phone.",
                        )
                        return@launch
                    }
                    null
                }
                if (state == null) {
                    at = Importing.Reading(file.name, true)
                    continue
                }
                at = Importing.Reading(file.name, false)
                if (state.state == "completed") {
                    at = Importing.Done(file.name, state.summary)
                    return@launch
                }
                if (state.finished) {
                    at = Importing.Failed(file.name, state.error ?: "The album could not finish reading the file.")
                    return@launch
                }
            }
            at = Importing.StillReading(file.name, "The album is still reading the file after ten minutes. The import carries on there without the phone: open the trip later to see its activities.")
        }
    }

    val chooser = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) start(describe(context, uri))
    }
    val busy = at is Importing.Sending || at is Importing.Reading

    AlertDialog(
        // Not closed by the back button while the file is still on its way, nor by a tap beside it at any time.
        onDismissRequest = { if (at !is Importing.Sending) onClose() },
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("Import a route file into ${trip.title}") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (val now = at) {
                    is Importing.Choosing -> {
                        Text("Choose a route file saved on this phone: a GPX, FIT or TCX file from a watch, bike computer or app such as Garmin Connect, Strava, Komoot or AllTrails, or a Google Timeline export (.json).")
                        Text("Each route file becomes an activity on the trip, with its route, distance, time and climb, and photos taken during it are put on it.")
                        Text(
                            if (keepHealth) "Heart rate, cadence and power in the file go to the album with it, as chosen in Settings, under Advanced."
                            else "Heart rate, cadence and power are taken out before the file goes to the album. You can change this in Settings, under Advanced.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Hint("How long it takes: sending the file takes as long as your connection needs. The album then reads it, which is usually under a minute for a route file, and can be several minutes for a large Google export. The album reads one file at a time, so it may wait a little behind someone else's.")
                        Hint("KML files are not read: export a GPX file instead.")
                    }
                    is Importing.Sending -> {
                        Progress("Sending ${now.name} to the album…")
                        Hint("Keep this open until it has gone. A big file on a slow connection can take a few minutes.")
                    }
                    is Importing.Reading -> {
                        Progress(if (now.trouble) "The album is reading ${now.name}… (trying to reach it again)" else "The album is reading ${now.name}…")
                        Hint("This is usually under a minute for a route file, and can be several minutes for a large Google export. The file is safely at the album now: if you close this, the import carries on and its activities appear on the trip when it is done.")
                    }
                    is Importing.Done -> {
                        Text("Imported ${now.name}", fontWeight = FontWeight.Bold, color = Good, modifier = Modifier.announced())
                        val summary = now.summary
                        if (summary == null) {
                            Text("The album has finished reading the file. Close this and look at the trip to see what was added.")
                        } else {
                            Text(ActivityText.importHeadline(summary))
                            for (t in summary.tracks) {
                                val made = t.activityId
                                if (made != null) OutlinedButton(onClick = { onOpen(made) }, modifier = Modifier.fillMaxWidth()) { Text("Open: ${ActivityText.importedLine(t)}") }
                                else Text(ActivityText.importedLine(t))
                            }
                            for (skipped in summary.skipped) Problem(skipped)
                            if (summary.tracks.isNotEmpty()) Hint("Photos are placed on the map from the new route over the next few minutes.")
                        }
                    }
                    is Importing.StillReading -> {
                        Text("The album is still reading ${now.name}", fontWeight = FontWeight.Bold)
                        Text(now.message, modifier = Modifier.announced())
                    }
                    is Importing.Failed -> {
                        Text(now.name?.let { "Could not import $it" } ?: "Could not import that file", fontWeight = FontWeight.Bold)
                        Problem(now.message)
                    }
                }
            }
        },
        confirmButton = {
            if (!busy) {
                Button(onClick = { chooser.launch(arrayOf("*/*")) }) {
                    Text(
                        when (at) {
                            is Importing.Choosing -> "Choose a route file"
                            is Importing.Failed -> "Choose another file"
                            else -> "Import another file"
                        },
                    )
                }
            }
        },
        dismissButton = {
            // Closing while the file is still on its way stops it if it has not all gone yet, so the button says so.
            OutlinedButton(onClick = onClose) { Text(if (at is Importing.Sending) "Stop sending (if it has already gone, the import carries on)" else if (at is Importing.Reading) "Close (the import carries on)" else "Close") }
        },
    )
}
