package com.cieply.album

import android.Manifest
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToInt

/*
 * Recording an activity's route on the phone, and adding it to a trip: the route goes to the album as a GPX file
 * through the website's own route import, which makes it an activity on the trip, draws it on the map and puts the
 * photos taken along the way with it. Who may add a route to a trip is the website's rule (its maker, or an admin).
 */

/**
 * Sends a recorded route to a trip through the album's route import (the phone's own route to it, which the
 * activity page's import uses too); answers with the import's job, to follow with `importState`.
 */
fun AlbumApi.sendRoute(gpx: String, fileName: String, tripId: String): String = ActivityJson.importStarted(
    postBody(
        "/api/v1/tracks/import",
        gpx.toRequestBody("application/gpx+xml".toMediaTypeOrNull()),
        mapOf("x-file-name" to Helpers.encodeFileName(fileName), "x-trip-id" to tripId, "x-source-hint" to "gpx"),
    ),
)

/** Asks the album something off the main thread. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> routeAsk(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: org.json.JSONException) {
    say("The album's answer could not be read.")
    null
} catch (e: Exception) {
    say(reachProblem(e))
    null
}

private fun preciseAllowed(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

private fun gpsOn(context: Context): Boolean = try {
    context.getSystemService(LocationManager::class.java)?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true
} catch (e: Exception) {
    false
}

/** Battery Saver is on, and set to turn the GPS off while the screen is. */
private fun batterySaverStops(context: Context): Boolean {
    val pm = context.getSystemService(PowerManager::class.java) ?: return false
    return pm.isPowerSaveMode && pm.locationPowerSaveMode != PowerManager.LOCATION_MODE_NO_CHANGE
}

/** The member (or the phone) has restricted the app's battery use, which stops it in the background. */
private fun backgroundRestricted(context: Context): Boolean = context.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted == true

private fun batteryOptimised(context: Context): Boolean = context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == false

private fun openSettings(context: Context, intent: Intent) {
    try {
        context.startActivity(intent)
    } catch (e: Exception) {
        // A phone without that settings page: the words on the screen still say what to do.
    }
}

private fun appSettings(context: Context): Intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))

/** What may stop a recording part way, said before it does. Read again every few seconds, as the member changes it. */
@Composable
private fun BatteryNotes(tick: Long) {
    val context = LocalContext.current
    val every = tick / 5_000
    val saver = remember(every) { batterySaverStops(context) }
    val restricted = remember(every) { backgroundRestricted(context) }
    val optimised = remember(every) { batteryOptimised(context) }
    if (saver) {
        Text("Battery Saver is on, and it may stop the phone finding where it is while the screen is off. Turn Battery Saver off while you record, or the route may have gaps.", color = Rust)
    }
    if (restricted) {
        Text("This app's battery use is restricted, which can stop a recording part way. In the app's settings, under Battery, choose Unrestricted.", color = Rust)
        OutlinedButton(onClick = { openSettings(context, appSettings(context)) }) { Text("Open the app's settings") }
    } else if (optimised) {
        Text("Some phones stop apps in the background to save battery. If a recording ever stops by itself, let the album app run without battery limits.", style = MaterialTheme.typography.bodySmall)
        OutlinedButton(onClick = { openSettings(context, Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }) { Text("Open battery settings") }
    }
}

/** Recording a route: start, pause, resume and stop, and then adding the route to a trip. */
@Composable
internal fun RecordScreen(api: AlbumApi, onBack: () -> Unit) {
    val context = LocalContext.current
    val status by Recorder.status.collectAsState()
    val capped by Recorder.capped.collectAsState()
    val accuracy by Recorder.accuracy.collectAsState()
    val full by Recorder.full.collectAsState()
    val locationOff by Recorder.locationOff.collectAsState()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var asked by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    var explaining by remember { mutableStateOf(false) }
    var confirmStop by remember { mutableStateOf(false) }

    // The notification's Stop opens the app here, to be asked about first: a tap by mistake in the shade must not end
    // the route. The link is looked at here as well as where the app opens, so it is seen whichever comes first.
    val askStop by Recorder.askStop.collectAsState()
    DisposableEffect(context) {
        val activity = context as? ComponentActivity
        RecordingService.asksStop(activity?.intent)
        val listener = Consumer<Intent> { RecordingService.asksStop(it) }
        activity?.addOnNewIntentListener(listener)
        onDispose { activity?.removeOnNewIntentListener(listener) }
    }
    val stateNow = status?.state
    LaunchedEffect(askStop, stateNow) {
        if (askStop && (stateNow == RecordingState.RECORDING || stateNow == RecordingState.PAUSED)) {
            confirmStop = true
            Recorder.askStop.value = false
        }
    }

    LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) { Recorder.load(context) }
        // A recording found in its file with nothing recording it (the phone stopped the app): it is taken up again.
        val state = Recorder.status.value?.state
        if (state == RecordingState.RECORDING || state == RecordingState.PAUSED) RecordingService.carryOn(context)
    }
    LaunchedEffect(Unit) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }

    val begin = {
        problem = when {
            !gpsOn(context) -> "Location is turned off on this phone. Turn it on (swipe down from the top of the screen and tap Location), then tap Start recording again."
            !RecordingService.start(context) -> "The phone would not start recording. Please try again."
            else -> null
        }
    }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        asked++
        problem = when {
            granted[Manifest.permission.ACCESS_FINE_LOCATION] == true -> null
            granted[Manifest.permission.ACCESS_COARSE_LOCATION] == true ->
                "The phone gave only a rough location, which cannot draw a route. In the app's settings, under Location, turn on \"Use precise location\"."
            else -> "Without your location the app cannot record the route. You can allow it in the app's settings, under Location."
        }
        if (granted[Manifest.permission.ACCESS_FINE_LOCATION] == true) begin()
    }
    val allowed = remember(asked) { preciseAllowed(context) }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        OutlinedButton(onClick = onBack) { Text("‹ Back") }
        Heading("Record a route")
        val s = status
        if (s == null) {
            Text("Record the route of a walk, a bike ride, a paddle or a drive. When you stop, you can add it to a trip: it is drawn on the trip's map, and photos taken along the way are put with it.")
            Text("You can close the app or lock the phone while it records. Recording stops by itself after ${Route.CAP_MS / 3_600_000} hours.", style = MaterialTheme.typography.bodySmall)
            problem?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
            if (full) Text("The phone's storage is full, so a route cannot be saved. Free some space on the phone, then try again.", color = Rust, modifier = Modifier.announced())
            if (!allowed && problem != null) OutlinedButton(onClick = { openSettings(context, appSettings(context)) }) { Text("Open the app's settings") }
            BatteryNotes(now)
            Button(modifier = Modifier.fillMaxWidth(), onClick = { if (preciseAllowed(context)) begin() else explaining = true }) { Text("Start recording") }
        } else when (s.state) {
            RecordingState.RECORDING, RecordingState.PAUSED -> {
                val recording = s.state == RecordingState.RECORDING
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(if (recording) "Recording" else "Paused", fontWeight = FontWeight.Bold, color = if (recording) Good else Rust)
                        Text(Route.distanceLine(s.distanceM), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, color = Navy)
                        Text(Route.durationLine(s.activeMsAt(now)), style = MaterialTheme.typography.titleMedium)
                        if (recording && locationOff) {
                            Text(
                                "Location is turned off on this phone, so nothing is being recorded. Turn it on (swipe down from the top of the screen and tap Location) and recording carries on by itself.",
                                color = Rust,
                                modifier = Modifier.announced(),
                            )
                        } else if (recording) {
                            val acc = accuracy
                            Text(
                                when {
                                    s.points == 0 && acc == null -> "Finding where you are. This is quickest outdoors, away from tall buildings."
                                    acc != null && acc > 30f -> "The phone is unsure where it is (to about ${acc.roundToInt()} m), so it is waiting for a better fix."
                                    acc != null -> "Position good to about ${acc.roundToInt()} m."
                                    else -> ""
                                },
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
                Text("You can close the app or lock the phone: recording carries on. The notification has Pause and Stop too.", style = MaterialTheme.typography.bodySmall)
                problem?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
                if (full) Text("The phone's storage is full, so the route is no longer being saved. Free some space on the phone, or stop and add what was recorded so far.", color = Rust, modifier = Modifier.announced())
                BatteryNotes(now)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        onClick = {
                            if (recording) {
                                RecordingService.pause(context)
                            } else if (!preciseAllowed(context)) {
                                explaining = true
                            } else if (!RecordingService.resume(context)) {
                                problem = "The phone would not start recording again. Please try again."
                            }
                        },
                    ) { Text(if (recording) "Pause" else "Resume") }
                    Button(modifier = Modifier.weight(1f), onClick = { confirmStop = true }) { Text("Stop") }
                }
            }
            RecordingState.STOPPED -> SendRoute(api, s, capped, onDone = onBack)
        }
    }

    if (explaining) {
        AlertDialog(
            onDismissRequest = { explaining = false },
            title = { Text("Your location while recording") },
            text = {
                Text("To draw the route, the app needs to know where the phone is while it records, including with the screen off. It is used only for this route, and only sent to the album when you add the route to a trip.")
            },
            confirmButton = {
                Button(onClick = {
                    explaining = false
                    val wanted = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
                    // The recording's notification, with its Pause and Stop, needs this on newer phones.
                    if (Build.VERSION.SDK_INT >= 33) wanted.add(Manifest.permission.POST_NOTIFICATIONS)
                    permissions.launch(wanted.toTypedArray())
                }) { Text("Allow location") }
            },
            dismissButton = { OutlinedButton(onClick = { explaining = false }) { Text("Not now") } },
        )
    }
    if (confirmStop) {
        AlertDialog(
            onDismissRequest = { confirmStop = false },
            title = { Text("Stop recording?") },
            text = { Text("Nothing more can be added to this route once it is stopped. To take a break and carry on later, tap Pause instead.") },
            confirmButton = { Button(onClick = { confirmStop = false; RecordingService.stop(context) }) { Text("Stop recording") } },
            dismissButton = { OutlinedButton(onClick = { confirmStop = false }) { Text("Keep recording") } },
        )
    }
}

private fun clockOf(ms: Long, zone: ZoneId): String {
    val at = Instant.ofEpochMilli(ms).atZone(zone)
    return Helpers.clock(at.hour, at.minute)
}

/** A stopped recording: how far and how long, then which trip it goes on and what the activity is called. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SendRoute(api: AlbumApi, s: Recorder.Status, capped: Boolean, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val zone = remember { ZoneId.systemDefault() }
    val recorded by produceState<Recorded?>(initialValue = null, s.startedAt, s.endedAt) {
        value = withContext(Dispatchers.IO) { Recorder.recorded(context) }
    }
    var trip by remember { mutableStateOf<Trip?>(null) }
    var outings by remember { mutableStateOf<TripOutings?>(null) }
    var choosingTrip by remember { mutableStateOf(false) }
    var kind by remember { mutableStateOf<String?>(null) }
    var title by remember { mutableStateOf(Route.title(null, s.first?.t ?: s.startedAt, zone)) }
    var titleTouched by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var sending by remember { mutableStateOf(false) }
    var following by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<ImportState?>(null) }
    var stillReading by remember { mutableStateOf(false) }
    var confirmThrow by remember { mutableStateOf(false) }
    val sent = result?.let { done -> done.state == "completed" && done.summary?.let { it.tracks.isNotEmpty() || it.skipped.any { line -> line.contains("already on this trip") } } == true } == true

    // Once it is on the trip, the recording on the phone has done its job: it goes when this screen does.
    DisposableEffect(sent) {
        onDispose { if (sent) Recorder.discard(context) }
    }
    val tripId = trip?.id
    // Whether a route may be added to the trip is the album's to say; a failed ask can be made again.
    var outingsProblem by remember { mutableStateOf<String?>(null) }
    var outingsAgain by remember { mutableIntStateOf(0) }
    LaunchedEffect(tripId, outingsAgain) {
        outings = null
        outingsProblem = null
        if (tripId != null) outings = routeAsk({ outingsProblem = it }) { api.outings(tripId) }
    }

    val r = recorded
    val span = r?.let { rec -> rec.first?.let { f -> rec.last?.let { l -> Pair(f.t, l.t) } } }

    Text("Route recorded", fontWeight = FontWeight.Bold, color = Good)
    Text(Route.distanceLine(s.distanceM), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, color = Navy)
    Text(Route.durationLine(s.activeMs), style = MaterialTheme.typography.titleMedium)
    if (span != null) {
        Text("${dayText(Instant.ofEpochMilli(span.first).atZone(zone).toLocalDate())}, ${clockOf(span.first, zone)} to ${clockOf(span.second, zone)}")
    }
    if (capped) Text("Recording stopped by itself after ${Route.CAP_MS / 3_600_000} hours.", color = Rust)

    when {
        r == null -> Progress("Reading the route…")
        r.points < 2 -> {
            Text("Too little was recorded to draw a route: the phone may not have found where it was. Try again outdoors, with Location turned on.", color = Rust)
            Button(modifier = Modifier.fillMaxWidth(), onClick = { Recorder.discard(context) }) { Text("Throw it away") }
        }
        sent -> {
            val done = result!!
            val track = done.summary?.tracks?.firstOrNull()
            Text(
                if (track != null) "Added to ${trip?.title ?: "the trip"} as \"${track.name}\", ${Route.distanceLine(track.distanceM)}. It is on the trip's map, with the photos taken along the way."
                else "This route was already on ${trip?.title ?: "the trip"}, so it was not added again.",
                color = Good,
            )
            if (track != null) for (line in done.summary?.skipped.orEmpty()) Text(line, style = MaterialTheme.typography.bodySmall)
            Button(modifier = Modifier.fillMaxWidth(), onClick = { Recorder.discard(context); onDone() }) { Text("Done") }
        }
        else -> {
            Text("Add it to a trip", fontWeight = FontWeight.Bold)
            Line("Trip", trip?.title ?: "Choose a trip, or make a new one") { choosingTrip = true }
            val found = outings
            outingsProblem?.let { said -> TryAgain(said) { outingsAgain++ } }
            if (trip != null && found != null && !found.canAdd) {
                Text("Only whoever made this trip, or an admin, can add a route to it. Choose another trip, or make a new one.", color = Rust)
            }
            Text("It becomes an activity on the trip, over the hours it was recorded.", style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(
                value = title,
                onValueChange = { title = it; titleTouched = true },
                label = { Text("What to call it") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Text("What kind of activity?", fontWeight = FontWeight.Bold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                val pick = { k: OutingKind? ->
                    kind = k?.type
                    if (!titleTouched) title = Route.title(k?.label, s.first?.t ?: s.startedAt, zone)
                }
                OutlinedButton(onClick = { pick(null) }) { Text(if (kind == null) "✓ Let the album decide" else "Let the album decide") }
                for (k in Route.KINDS) OutlinedButton(onClick = { pick(k) }) { Text(if (kind == k.type) "✓ ${k.label}" else k.label) }
            }
            problem?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
            val ended = result
            if (ended != null && (ended.state == "failed" || ended.state == "cancelled")) {
                Text(ended.error ?: "The album could not add the route.", color = Rust, modifier = Modifier.announced())
            } else if (ended != null) {
                for (line in ended.summary?.skipped.orEmpty()) Text(line, color = Rust)
            }
            if (stillReading) Text("The album is still reading the route. It will appear on the trip by itself; if it does not, add it again here.", color = Rust, modifier = Modifier.announced())
            if (sending) {
                Progress(following ?: "Adding the route…")
            } else {
                val t = trip
                Button(
                    modifier = Modifier.fillMaxWidth(),
                    enabled = t != null && found?.canAdd == true && title.isNotBlank(),
                    onClick = {
                        if (t == null) return@Button
                        scope.launch {
                            sending = true
                            stillReading = false
                            result = null
                            following = null
                            val gpx = Route.gpx(title.trim(), kind, r.segments)
                            val name = Route.fileName(r.startedAt, zone)
                            val job = routeAsk({ problem = it }) { api.sendRoute(gpx, name, t.id) }
                            if (job == null) {
                                sending = false
                                return@launch
                            }
                            following = "The album is reading the route…"
                            var over: ImportState? = null
                            val until = System.currentTimeMillis() + 5 * 60_000L
                            while (over == null && System.currentTimeMillis() < until) {
                                delay(2000)
                                // A failed look is tried again: the route has been sent, and the album is at work on it.
                                val st = routeAsk({ }) { api.importState(job) }
                                if (st != null && st.finished) over = st
                            }
                            result = over
                            stillReading = over == null
                            sending = false
                        }
                    },
                ) { Text("Add the route to the trip") }
            }
            OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !sending, onClick = { confirmThrow = true }) { Text("Throw this route away") }
        }
    }

    if (choosingTrip) {
        TripChooser(api, span, trip, onChoose = { trip = it; choosingTrip = false }, onClose = { choosingTrip = false })
    }
    if (confirmThrow) {
        AlertDialog(
            onDismissRequest = { confirmThrow = false },
            title = { Text("Throw this route away?") },
            text = { Text("It has not been added to the album, and cannot be got back.") },
            confirmButton = { Button(onClick = { confirmThrow = false; Recorder.discard(context) }) { Text("Throw it away") } },
            dismissButton = { OutlinedButton(onClick = { confirmThrow = false }) { Text("Keep it") } },
        )
    }
}

/** Which trip the route goes on: one of the album's, or a new one over the route's days. */
@Composable
private fun TripChooser(api: AlbumApi, span: Pair<Long, Long>?, chosen: Trip?, onChoose: (Trip) -> Unit, onClose: () -> Unit) {
    var trips by remember { mutableStateOf<List<Trip>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var making by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(api, again) {
        trips = null
        trips = routeAsk({ problem = it }) { api.trips() }
    }
    if (making) {
        NewTripDialog(api, span, onMade = { onChoose(it) }, onClose = { making = false })
        return
    }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Which trip?") },
        confirmButton = { OutlinedButton(onClick = onClose) { Text("Back") } },
        text = {
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                item { Line("＋ New trip", "Starts on the day of this route.") { making = true } }
                val list = trips
                val said = problem
                if (list != null) {
                    // The trips a route can be added to come first; the others are shown, so nobody wonders where they went.
                    val (addable, closed) = list.partition { it.canAddRoute }
                    items(addable, key = { it.id }) { t -> Line(t.title, Helpers.tripDays(t.startDate, t.endDate), chosen?.id == t.id) { onChoose(t) } }
                    if (closed.isNotEmpty()) {
                        item { Text("Only whoever made this trip, or an admin, can add a route.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp)) }
                        items(closed, key = { it.id }) { t -> ClosedLine(t.title, Helpers.tripDays(t.startDate, t.endDate)) }
                    }
                } else if (said != null) {
                    item { TryAgain(said) { again++ } }
                } else {
                    item { Text("Fetching the album's trips…", modifier = Modifier.padding(vertical = 8.dp)) }
                }
            }
        },
    )
}

/** A trip that cannot be chosen: drawn like the others, only faint, and said to be unavailable to a screen reader. */
@Composable
private fun ClosedLine(title: String, detail: String) {
    Column(
        Modifier.fillMaxWidth().padding(vertical = 4.dp).alpha(0.5f).border(1.dp, Navy, RoundedCornerShape(12.dp))
            .semantics(mergeDescendants = true) { disabled() }.padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Text(title, fontWeight = FontWeight.Bold, color = Navy)
        if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall)
    }
}
