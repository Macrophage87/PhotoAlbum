package com.cieply.album

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.KeyStore
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/*
 * Garmin, and route files shared from other apps. A member who wears a Garmin pastes their own Personal API key into
 * the app; once a day the app asks Garmin for their recent activities, and lists them under "Garmin activities to
 * add". The member says which trip each one goes to, or skips it, and the app fetches the activity's file from Garmin
 * and sends it to the album's route import, where it becomes an activity on that trip as an import on the website does.
 *
 * The key never leaves this phone. Garmin's terms are understood to forbid handing it to anybody else, and it opens
 * every bit of the wearer's health data, so the album never sees it: the phone fetches, the album only gets the file.
 * Unless the member chooses otherwise, heart rate, cadence and power are taken out of the file before it goes (see
 * TrackFiles.prepare).
 */

/** Garmin said no, or could not be understood. The message is written to be shown as it is. */
class GarminException(message: String, val status: Int = 0) : IOException(message)

/** The member's Garmin key, encrypted as TokenStore keeps the album's token: with a key that cannot leave the phone. */
class GarminKey(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("garmin_key", Context.MODE_PRIVATE)

    fun read(): String? {
        val sealed = prefs.getString(KEY, null) ?: return null
        return try {
            val parts = sealed.split(":")
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
            String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8)
        } catch (e: Exception) {
            // Only when the phone's own key can no longer open it (a restored phone, a changed screen lock) or what
            // was kept is damaged is it thrown away, for the member to paste the Garmin key again. A keystore that is
            // just busy or not ready yet gives other errors, and the key is kept for the next try.
            if (e is javax.crypto.AEADBadTagException || e is android.security.keystore.KeyPermanentlyInvalidatedException ||
                e is IllegalArgumentException || e is IndexOutOfBoundsException
            ) {
                clear()
            }
            null
        }
    }

    fun save(value: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        prefs.edit().putString(KEY, Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
    }

    fun clear() {
        prefs.edit().remove(KEY).apply()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "garmin-key"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val KEY = "key"
    }
}

/**
 * What the app keeps about Garmin and shared route files: the activities Garmin last listed, what has been sent or set
 * aside (so it is not offered again), when Garmin was last asked and what went wrong, and whether heart rate and the
 * like are sent. None of it is secret beyond the phone; the app is left out of backups.
 */
object Tracks {
    private const val FILE = "garmin"
    private const val LIST = "list"
    private const val HANDLED = "handled"
    private const val CHECKED = "checkedAt"
    private const val PROBLEM = "problem"
    private const val KEEP_HEALTH = "keepHealth"

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun outings(context: Context): List<GarminActivity> = try {
        TrackFiles.garminActivities(prefs(context).getString(LIST, null) ?: "[]")
    } catch (e: Exception) {
        emptyList()
    }

    /** The outings still to file: listed by Garmin, and neither sent nor set aside. */
    fun toFile(context: Context): List<GarminActivity> = TrackFiles.toFile(outings(context), handled(context))

    fun handled(context: Context): Set<String> = prefs(context).getStringSet(HANDLED, emptySet())?.toSet() ?: emptySet()

    /** Marks an outing or a file as dealt with, so it is not offered (or warned about) again. */
    fun handle(context: Context, key: String) {
        // A copy: Android's own set must not be changed in place.
        prefs(context).edit().putStringSet(HANDLED, handled(context) + key).apply()
    }

    fun checkedAt(context: Context): Long = prefs(context).getLong(CHECKED, 0L)

    fun problem(context: Context): String? = prefs(context).getString(PROBLEM, null)

    fun keepHealth(context: Context): Boolean = prefs(context).getBoolean(KEEP_HEALTH, false)

    fun setKeepHealth(context: Context, on: Boolean) {
        prefs(context).edit().putBoolean(KEEP_HEALTH, on).apply()
    }

    internal fun saveFetched(context: Context, list: List<GarminActivity>) {
        prefs(context).edit().putString(LIST, TrackFiles.saveActivities(list)).putLong(CHECKED, System.currentTimeMillis()).remove(PROBLEM).apply()
    }

    internal fun saveProblem(context: Context, problem: String) {
        prefs(context).edit().putString(PROBLEM, problem).putLong(CHECKED, System.currentTimeMillis()).apply()
    }

    /** Everything about Garmin on this phone gone: the key, the list and the daily check. What was sent is remembered. */
    fun forgetGarmin(context: Context) {
        GarminKey(context).clear()
        GarminWorker.cancel(context)
        prefs(context).edit().remove(LIST).remove(CHECKED).remove(PROBLEM).apply()
    }

    /** Signing out: the next member on this phone starts with nothing of this one's, sent marks included. */
    fun forgetAll(context: Context) {
        forgetGarmin(context)
        prefs(context).edit().clear().apply()
    }
}

/**
 * Garmin's Personal API, as far as it could be checked. Verified from Garmin's own pages: the host, the token
 * endpoint, and that the key goes as "Authorization: ApiKey …" for a token good for 24 hours. Verified from other
 * people's working clients: the token comes back as plain text and is sent as "Authorization: Bearer …"; the list of
 * activities is /activitylist-service/activities/search/activities; an activity's file is
 * /download-service/files/activity/{id} and comes as a ZIP, with a 406 if only octet-stream is accepted. NOT verified:
 * the list's query parameters (start, limit) and its field names, which TrackFiles.garminActivities reads defensively.
 */
object GarminApi {
    private const val BASE = "https://personal.connectapi.garmin.com"
    private const val TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    private fun call(request: Request): ByteArray {
        client.newCall(request).execute().use { response ->
            val length = response.body?.contentLength() ?: -1L
            if (length > TrackFiles.MOST_BYTES) throw GarminException("Garmin offered a file far larger than any activity's, so it was not fetched.")
            val body = response.body?.byteStream()?.use { TrackFiles.readAll(it) }
            if (response.isSuccessful && body != null) return body
            throw GarminException(
                when (response.code) {
                    401, 403 -> "Garmin did not accept the key. It may be mistyped, expired or deleted: make a new one in Garmin Connect and paste it here."
                    429 -> "Garmin asked the app to slow down. It will try again later."
                    else -> "Garmin answered with an error (${response.code}). Try again in a while."
                },
                response.code,
            )
        }
    }

    /** A token for the next day of calls, for this key. There is no refreshing it: a new one is asked for each time. */
    fun token(key: String): String {
        val request = Request.Builder().url(BASE + TOKEN_PATH)
            .post(ByteArray(0).toRequestBody(null))
            .header("Authorization", "ApiKey ${key.trim()}")
            .header("Accept", "text/plain, application/json")
            .build()
        return TrackFiles.garminToken(String(call(request), Charsets.UTF_8))
    }

    private fun get(token: String, path: String, accept: String): ByteArray =
        call(Request.Builder().url(BASE + path).get().header("Authorization", "Bearer $token").header("Accept", accept).build())

    /** The member's most recent outings, newest first as Garmin gives them. */
    fun recent(token: String): List<GarminActivity> = try {
        TrackFiles.garminActivities(String(get(token, "/activitylist-service/activities/search/activities?start=0&limit=50", "application/json"), Charsets.UTF_8))
    } catch (e: org.json.JSONException) {
        throw GarminException("Garmin's list of activities could not be read.")
    }

    /** One outing's own file (a FIT for anything a watch recorded), taken out of the ZIP Garmin sends it in. */
    fun file(token: String, id: String): Pair<String, ByteArray> {
        val bytes = get(token, "/download-service/files/activity/${java.net.URLEncoder.encode(id, "UTF-8")}", "application/zip, application/x-zip-compressed, application/octet-stream, */*")
        val head = bytes.copyOf(minOf(bytes.size, 4096))
        if (TrackFiles.isZip(head)) return TrackFiles.unzipTrack(bytes) ?: throw GarminException("Garmin's download for this activity had no route file in it.")
        // Not zipped after all: taken as it is if it is a track file.
        if (TrackFiles.detect(null, null, head) != null) return "$id.fit" to bytes
        throw GarminException("Garmin's download for this activity could not be read.")
    }

    /** Asks Garmin for the latest outings and keeps them. Blocks: call off the main thread. */
    fun check(context: Context) {
        val key = GarminKey(context).read() ?: return
        try {
            Tracks.saveFetched(context, recent(token(key)))
        } catch (e: GarminException) {
            Tracks.saveProblem(context, e.message ?: "Garmin could not be asked.")
            throw e
        } catch (e: TrackFileException) {
            Tracks.saveProblem(context, e.message ?: "Garmin could not be asked.")
            throw GarminException(e.message ?: "Garmin could not be asked.")
        }
    }
}

/** Asks Garmin once a day for the latest outings, whenever there is a connection. */
class GarminWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        try {
            GarminApi.check(applicationContext)
            Result.success()
        } catch (e: GarminException) {
            // A refused key waits for the member, who is told on the list and in Settings; anything else is tried later.
            if (e.status in 400..499 && e.status != 429) Result.success() else Result.retry()
        } catch (e: IOException) {
            Result.retry()
        }
    }

    companion object {
        private const val DAILY = "garmin-daily"

        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** The daily check, started once and kept by Android from then on, across restarts. */
        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<GarminWorker>(1, TimeUnit.DAYS).setConstraints(online).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(DAILY, ExistingPeriodicWorkPolicy.KEEP, request)
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(DAILY)
        }
    }
}

/** Sends a file made ready on the phone to the album's track import (see Activities.kt), and answers with the job. */
fun AlbumApi.importPrepared(track: PreparedTrack, tripId: String): String {
    val headers = mapOf("x-file-name" to Helpers.encodeFileName(track.fileName), "x-trip-id" to tripId, "x-source-hint" to track.hint)
    return try {
        ActivityJson.importStarted(postBody("/api/v1/tracks/import", track.bytes.toRequestBody("application/octet-stream".toMediaTypeOrNull()), headers))
    } catch (e: org.json.JSONException) {
        throw AlbumException("The album took the file, but its answer could not be read.")
    }
}

/** How long the phone keeps asking how an import is going. The import itself carries on at the album regardless. */
private const val SEND_WAIT_MS = 10 * 60_000L

/**
 * Sends one file and waits while the album reads it, telling `progress` how it is going. Answers with how it ended.
 * The album keeps the website's rule: only whoever made the trip, or an admin, may add a route to it.
 */
private suspend fun sendTrack(api: AlbumApi, track: PreparedTrack, tripId: String, progress: (String) -> Unit): ImportOutcome {
    progress("Sending ${track.fileName} to the album…")
    val jobId = withContext(Dispatchers.IO) { api.importPrepared(track, tripId) }
    progress("The album is reading ${track.fileName}. A long activity can take a minute…")
    // Asked every two seconds for up to ten minutes by the clock (as the import from a picked file is, in
    // Activities.kt), however long each answer takes to come; the album gives up on an import well before an hour.
    // The file is at the album by now, so a question that goes unanswered (the connection dropped for a moment) is
    // asked again rather than taken as the import failing. Only the album saying no to the question itself ends it.
    val started = System.currentTimeMillis()
    while (System.currentTimeMillis() - started <= SEND_WAIT_MS) {
        delay(2000)
        val state = try {
            withContext(Dispatchers.IO) { api.importState(jobId) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is AlbumException && e.status in setOf(401, 403, 404)) throw e
            null
        }
        if (state != null) TrackFiles.outcome(state)?.let { return it }
    }
    return ImportOutcome(false, "The album is still reading the file. Open the trip in a while to see it.", read = false)
}

/** Something tried, with what went wrong said plainly. The answer is null when it did not work. */
private suspend fun <T> trying(say: (String?) -> Unit, what: suspend () -> T): T? = try {
    say(null)
    what()
} catch (e: CancellationException) {
    throw e
} catch (e: OutOfMemoryError) {
    say("This file is too large for this phone to make ready.")
    null
} catch (e: Exception) {
    say(
        when (e) {
            is GarminException, is TrackFileException -> e.message
            is AlbumException -> reachProblem(e)
            is java.security.GeneralSecurityException, is java.security.ProviderException -> "This phone could not lock the key away. Try again."
            else -> "Could not reach Garmin or the album. Check the internet connection and try again."
        },
    )
    null
}

/** "Send heart rate, cadence and power", off unless chosen. */
@Composable
private fun KeepHealthSwitch() {
    val context = LocalContext.current
    var on by remember { mutableStateOf(Tracks.keepHealth(context)) }
    // The whole row is the switch, so TalkBack reads its words with it and a tap anywhere on it works.
    Row(
        Modifier.fillMaxWidth().toggleable(value = on, role = Role.Switch, onValueChange = { on = it; Tracks.setKeepHealth(context, it) }),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Send heart rate, cadence and power", fontWeight = FontWeight.Bold)
            Text(
                if (on) "Route files go to the album with everything the watch recorded."
                else "Taken out before a route file is sent: the album gets the route, the times and the heights.",
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Switch(checked = on, onCheckedChange = null)
    }
}

/** The Garmin part of Settings: pasting the key, checking now, and taking the key off this phone. */
@Composable
internal fun GarminSettings() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var again by remember { mutableIntStateOf(0) }
    val connected = remember(again) { GarminKey(context).read() != null }
    val checkedAt = remember(again) { Tracks.checkedAt(context) }
    val stored = remember(again) { Tracks.problem(context) }
    var typed by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf(false) }

    if (removing) {
        AlertDialog(
            onDismissRequest = { removing = false },
            title = { Text("Remove the Garmin key from this phone?") },
            text = { Text("The app will stop asking Garmin for your activities. To connect again you would have to paste the key again, or make a new one in Garmin Connect. Activities already added to trips stay in the album.") },
            confirmButton = {
                Button(onClick = { removing = false; Tracks.forgetGarmin(context); said = "The key is gone from this phone."; problem = null; again++ }) { Text("Remove the key") }
            },
            dismissButton = { OutlinedButton(onClick = { removing = false }) { Text("Keep it") } },
        )
    }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Garmin", fontWeight = FontWeight.Bold)
            if (!connected) {
                Text("If you wear a Garmin, the app can fetch your activities each day for you to add to a trip. Make a Personal API key in Garmin Connect on the web (Settings, Personal API Key) and paste it here.")
                Text("The key stays on this phone, locked. It is never sent to the album: only the activities you choose are.", style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(
                    value = typed,
                    onValueChange = { typed = it },
                    label = { Text("Garmin Personal API key") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(enabled = typed.isNotBlank() && !busy, onClick = {
                    val key = typed.trim()
                    busy = true
                    scope.launch {
                        // Tried before it is kept, so a mistyped key is said at once and not stored.
                        val ok = trying({ problem = it }) { withContext(Dispatchers.IO) { GarminApi.token(key) } }
                        // Locking it away can fail too (the phone's keystore is not always ready), and is said like the rest.
                        if (ok != null && trying({ problem = it }) { withContext(Dispatchers.IO) { GarminKey(context).save(key) } } != null) {
                            typed = ""
                            GarminWorker.schedule(context)
                            trying({ problem = it }) { withContext(Dispatchers.IO) { GarminApi.check(context) } }
                            said = "Garmin is connected. Your activities are under \"Garmin activities to add\" on the front page."
                        }
                        busy = false
                        again++
                    }
                }) { Text(if (busy) "Checking the key…" else "Save the key") }
            } else {
                Text("Connected. The app asks Garmin for your activities once a day.", color = Good)
                if (checkedAt > 0) {
                    val at = Instant.ofEpochMilli(checkedAt).atZone(ZoneId.systemDefault())
                    Text("Last asked ${dayText(at.toLocalDate())} at ${timeText(at.toLocalTime())}.", style = MaterialTheme.typography.bodySmall)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = !busy, onClick = {
                        busy = true
                        scope.launch {
                            if (trying({ problem = it }) { withContext(Dispatchers.IO) { GarminApi.check(context) } } != null) {
                                val n = Tracks.toFile(context).size
                                said = if (n == 0) "No new activities to add." else if (n == 1) "1 activity to add to a trip." else "$n activities to add to a trip."
                            }
                            busy = false
                            again++
                        }
                    }) { Text(if (busy) "Asking Garmin…" else "Ask Garmin now") }
                    OutlinedButton(enabled = !busy, onClick = { removing = true }) { Text("Remove the key") }
                }
            }
            (problem ?: stored.takeIf { connected })?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
            said?.let { Text(it, color = Good, modifier = Modifier.announced()) }
            KeepHealthSwitch()
        }
    }
}

/** The front page's button for the list of Garmin activities, shown when Garmin is connected or something is waiting. */
@Composable
internal fun OutingsButton(onOpen: () -> Unit) {
    val context = LocalContext.current
    val waiting = remember { Tracks.toFile(context).size }
    val connected = remember { GarminKey(context).read() != null }
    if (!connected && waiting == 0) return
    // A key pasted before an update that brought the daily check is given one.
    LaunchedEffect(connected) { if (connected) GarminWorker.schedule(context) }
    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = onOpen) {
        Text(if (waiting == 0) "Garmin activities to add: none waiting" else if (waiting == 1) "Garmin activities to add: 1 waiting" else "Garmin activities to add: $waiting waiting")
    }
}

/** Choosing the trip a route goes to, starting from the one its day falls on. */
@Composable
private fun TripChooser(api: AlbumApi, title: String, day: String?, sending: Boolean, onSend: (Trip) -> Unit, onClose: () -> Unit) {
    var filing by remember { mutableStateOf(Filing()) }
    var choosing by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(day, again) {
        if (day != null) {
            val trips = trying({ problem = it }) { withContext(Dispatchers.IO) { api.trips() } }
            if (trips != null && filing.trip == null) TrackFiles.tripFor(trips, day)?.let { filing = Filing(trip = it) }
        }
    }
    if (choosing) {
        FilingDialog(api, filing, byDate = false, span = null, onChange = { filing = Filing(trip = it.trip) }, onClose = { choosing = false }, tripOnly = true)
        return
    }
    val trip = filing.trip
    // The album would refuse it: said here, before anything is fetched or sent.
    val mayAdd = trip?.canAddRoute != false
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Add $title to a trip") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("It becomes an activity on the trip, with its route on the map. Only whoever made the trip, or an admin, can add one.")
                Line("Trip", trip?.title ?: "Choose a trip") { choosing = true }
                if (!mayAdd) Text("Only whoever made this trip, or an admin, can add a route. Choose another trip.", color = Rust, modifier = Modifier.announced())
                // Only the suggestion failed to load: the trip can still be chosen by hand, or the suggestion asked for again.
                problem?.let { TryAgain(it) { again++ } }
            }
        },
        confirmButton = { Button(enabled = trip != null && mayAdd && !sending, onClick = { if (trip != null && mayAdd) onSend(trip) }) { Text("Add it to this trip") } },
        dismissButton = { OutlinedButton(onClick = onClose) { Text("Cancel") } },
    )
}

/** "Garmin activities to add": each recent Garmin activity, to add to a trip or skip. */
@Composable
internal fun OutingsScreen(api: AlbumApi, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var again by remember { mutableIntStateOf(0) }
    val list = remember(again) { Tracks.toFile(context) }
    val connected = remember(again) { GarminKey(context).read() != null }
    val stored = remember(again) { Tracks.problem(context) }
    var choosing by remember { mutableStateOf<GarminActivity?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var skipping by remember { mutableStateOf<GarminActivity?>(null) }

    skipping?.let { outing ->
        AlertDialog(
            onDismissRequest = { skipping = null },
            title = { Text("Skip \"${outing.name}\"?") },
            text = { Text("It will not be offered here again. It stays in Garmin Connect, and you could still add it to a trip later by sharing its route file to this app.") },
            confirmButton = {
                Button(onClick = { skipping = null; Tracks.handle(context, TrackFiles.garminKey(outing.id)); problem = null; said = "Skipped ${outing.name}."; again++ }) { Text("Skip it") }
            },
            dismissButton = { OutlinedButton(onClick = { skipping = null }) { Text("Keep it here") } },
        )
    }

    choosing?.let { outing ->
        TripChooser(api, outing.name, outing.day, sending = busy != null, onClose = { choosing = null }, onSend = { trip ->
            choosing = null
            scope.launch {
                said = null
                val ended = trying({ problem = it }) {
                    val key = GarminKey(context).read() ?: throw GarminException("The Garmin key is no longer on this phone. Paste it again in Settings, under Advanced.")
                    busy = "Fetching ${outing.name} from Garmin…"
                    val (name, bytes) = withContext(Dispatchers.IO) { GarminApi.file(GarminApi.token(key), outing.id) }
                    val kind = TrackFiles.detect(name, null, bytes.copyOf(minOf(bytes.size, 4096))) ?: throw TrackFileException("Garmin's file for this activity is not one the album can read.")
                    val ready = withContext(Dispatchers.Default) { TrackFiles.prepare(kind, outing.name.ifBlank { name }, bytes, Tracks.keepHealth(context)) }
                    sendTrack(api, ready, trip.id) { busy = it }
                }
                busy = null
                if (ended != null) {
                    // A file the album has read is not offered again, whether it made a new activity or was a copy.
                    if (ended.read) Tracks.handle(context, TrackFiles.garminKey(outing.id))
                    if (ended.added) said = ended.message else problem = ended.message
                    again++
                }
            }
        })
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        // How it is going and how it ended stay above the list, in sight however far down the list has been scrolled.
        if (busy != null || problem != null || said != null) {
            Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                busy?.let { Progress(it) }
                problem?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
                said?.let { Text(it, color = Good, modifier = Modifier.announced()) }
            }
        }
        LazyColumn(Modifier.fillMaxWidth().weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onBack) { Text("‹ Back") }
                    Heading("Garmin activities to add")
                    Text("Your recent Garmin activities. Add each one to the trip it was on, or skip it. Either way it is not offered again.")
                    if (!connected) Text("Garmin is not connected on this phone. Paste your key in Settings, under Advanced.", color = Rust)
                    else if (stored != null && problem == null) Text(stored, color = Rust)
                    if (connected) {
                        OutlinedButton(enabled = busy == null, onClick = {
                            scope.launch {
                                busy = "Asking Garmin…"
                                trying({ problem = it }) { withContext(Dispatchers.IO) { GarminApi.check(context) } }
                                busy = null
                                again++
                            }
                        }) { Text("Ask Garmin now") }
                    }
                    if (list.isEmpty()) Text(if (Tracks.checkedAt(context) == 0L && connected) "Garmin has not been asked yet." else "No activities are waiting to be added.")
                }
            }
            items(list, key = { it.id }) { outing ->
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(outing.name, fontWeight = FontWeight.Bold)
                        Text(TrackFiles.line(outing), style = MaterialTheme.typography.bodySmall)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(enabled = busy == null, onClick = { problem = null; choosing = outing }) { Text("Add to a trip") }
                            OutlinedButton(enabled = busy == null, onClick = { skipping = outing }) { Text("Skip") }
                        }
                    }
                }
            }
        }
    }
}

/** What another app shared: one file, read, with what kind of route file it is (null when it is none the app can send). */
private class SharedTrack(val uri: Uri, val name: String, val bytes: ByteArray?, val kind: TrackKind?, val problem: String?) {
    val key: String? = bytes?.let { TrackFiles.fileKey(it) }
}

/** The most files taken from one share, and the most they may come to together, since each is held in memory. */
private const val MOST_SHARED_FILES = 20
private const val MOST_SHARED_BYTES = 3 * TrackFiles.MOST_BYTES

/**
 * Whether the app will open what another app handed it: only a content:// address (what "Share" and "Open with"
 * give), and never one of this app's own, which another app could name to have the app read its own files.
 */
private fun mayOpen(context: Context, uri: Uri): Boolean {
    if (uri.scheme != "content") return false
    val authority = uri.authority?.substringAfterLast('@') ?: return false
    return authority != context.packageName && !authority.startsWith(context.packageName + ".")
}

private fun readShared(context: Context, uri: Uri): SharedTrack {
    if (!mayOpen(context, uri)) return SharedTrack(uri, uri.lastPathSegment?.substringAfterLast('/') ?: "File", null, null, "The app does not open files handed to it this way.")
    val name = try {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
    } catch (e: Exception) {
        null
    } ?: uri.lastPathSegment?.substringAfterLast('/') ?: "route"
    return try {
        val bytes = context.contentResolver.openInputStream(uri)?.use { TrackFiles.readAll(it) } ?: return SharedTrack(uri, name, null, null, "The phone would not open this file.")
        val kind = TrackFiles.detect(name, context.contentResolver.getType(uri), bytes.copyOf(minOf(bytes.size, 4096)))
        SharedTrack(uri, name, bytes, kind, if (kind == null) "This is not a route file (GPX, FIT or TCX), so it cannot go on a trip's map." else null)
    } catch (e: TrackFileException) {
        SharedTrack(uri, name, null, null, e.message)
    } catch (e: OutOfMemoryError) {
        SharedTrack(uri, name, null, null, "This file is too large for this phone to open.")
    } catch (e: Exception) {
        SharedTrack(uri, name, null, null, "The phone would not open this file.")
    }
}

/** Everything shared, read one after another, stopping at the most the app will hold at once. */
private fun readAllShared(context: Context, uris: List<Uri>): List<SharedTrack> {
    val read = ArrayList<SharedTrack>()
    var total = 0L
    for (uri in uris.take(MOST_SHARED_FILES)) {
        if (total > MOST_SHARED_BYTES) {
            read.add(SharedTrack(uri, uri.lastPathSegment?.substringAfterLast('/') ?: "File", null, null, "Not opened: too much was shared at once. Share this one again on its own."))
            continue
        }
        val file = readShared(context, uri)
        total += file.bytes?.size ?: 0
        read.add(file)
    }
    return read
}

/** Route files another app shared to this one (a GPX, FIT or TCX file): choose the trip, and add them to it. */
@Composable
internal fun SharedTracksScreen(api: AlbumApi, uris: List<Uri>, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var files by remember { mutableStateOf<List<SharedTrack>?>(null) }
    var choosing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val results = remember { mutableStateOf<List<String>>(emptyList()) }
    var handled by remember { mutableStateOf(Tracks.handled(context)) }
    LaunchedEffect(uris) {
        files = withContext(Dispatchers.IO) { readAllShared(context, uris) }
    }
    val sendable = files?.filter { it.kind != null && it.bytes != null } ?: emptyList()

    if (choosing) {
        val title = if (sendable.size == 1) sendable[0].name else "${sendable.size} route files"
        TripChooser(api, title, day = null, sending = busy != null, onClose = { choosing = false }, onSend = { trip ->
            choosing = false
            scope.launch {
                val lines = ArrayList<String>()
                for (file in sendable) {
                    val kind = file.kind ?: continue
                    val bytes = file.bytes ?: continue
                    val ended = trying({ if (it != null) lines.add("${file.name}: $it") }) {
                        val ready = withContext(Dispatchers.Default) { TrackFiles.prepare(kind, file.name, bytes, Tracks.keepHealth(context)) }
                        sendTrack(api, ready, trip.id) { busy = it }
                    }
                    if (ended != null) {
                        if (ended.read) file.key?.let { Tracks.handle(context, it) }
                        lines.add("${file.name}: ${ended.message}")
                    }
                }
                busy = null
                results.value = lines
                handled = Tracks.handled(context)
            }
        })
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedButton(onClick = onBack) { Text("‹ Back") }
        Heading("Add a route to a trip")
        val list = files
        if (list == null) Progress("Reading the file…")
        if (uris.size > MOST_SHARED_FILES) Text("Only the first $MOST_SHARED_FILES files are shown. Share the others again afterwards.", color = Rust)
        for (file in list ?: emptyList()) {
            Column {
                Text(file.name, fontWeight = FontWeight.Bold)
                when {
                    file.problem != null -> Text(file.problem, color = Rust, style = MaterialTheme.typography.bodySmall)
                    file.key != null && file.key in handled -> Text("${file.kind} file, already added from this phone. Adding it again to the same trip changes nothing.", style = MaterialTheme.typography.bodySmall)
                    else -> Text("${file.kind} file" + if (file.kind == TrackKind.TCX) ", added as GPX, which the album reads." else ".", style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        if (!Tracks.keepHealth(context)) Text("Heart rate, cadence and power are taken out before the file goes to the album. You can change this in Settings, under Advanced.", style = MaterialTheme.typography.bodySmall)
        busy?.let { Progress(it) }
        problem?.let { Text(it, color = Rust, modifier = Modifier.announced()) }
        for (line in results.value) Text(line, modifier = Modifier.announced())
        if (list != null) Button(modifier = Modifier.fillMaxWidth(), enabled = sendable.isNotEmpty() && busy == null, onClick = { problem = null; results.value = emptyList(); choosing = true }) {
            Text(if (sendable.isEmpty()) "Nothing here can be added" else if (sendable.size == 1) "Choose the trip to add it to" else "Choose the trip to add these ${sendable.size} to")
        }
    }
}

/**
 * Route files handed to the app by another one ("Share" or "Open with" on a GPX, FIT or TCX file), kept apart from the
 * photos and videos shared to it, which go to the upload as before. Held here until the app, signed in, opens them.
 */
object IncomingTracks {
    val pending = mutableStateOf<List<Uri>>(emptyList())

    /** Route file types a share or an "Open with" can come labelled as (the manifest's), besides the catch-alls. */
    private val ROUTE_TYPES = setOf("application/gpx+xml", "application/gpx", "application/vnd.garmin.tcx+xml", "application/tcx+xml", "application/vnd.ant.fit", "application/fit")

    private val MEDIA_NAMES = setOf(
        "jpg", "jpeg", "png", "heic", "heif", "webp", "gif", "bmp", "avif", "dng", "tif", "tiff",
        "mp4", "mov", "m4v", "3gp", "3gpp", "mkv", "webm", "avi", "mpg", "mpeg",
    )

    private fun isMedia(type: String?): Boolean = type != null && (type.startsWith("image/", ignoreCase = true) || type.startsWith("video/", ignoreCase = true))

    /**
     * Whether one shared item is a photo or a video: by what the app that owns it says its type is, then by its file
     * name, then (with nobody to ask) by its address being one of the phone's own photo library's.
     */
    private fun isMedia(context: Context?, uri: Uri): Boolean {
        if (context != null && uri.scheme == "content") {
            try {
                val resolver = context.contentResolver
                val type = resolver.getType(uri)
                if (isMedia(type)) return true
                if (type != null && type.lowercase(java.util.Locale.ROOT) in ROUTE_TYPES) return false
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
                if (name != null && name.substringAfterLast('.', "").lowercase(java.util.Locale.ROOT) in MEDIA_NAMES) return true
            } catch (e: Exception) {
                // The owner would not say: told by its address below, as far as that goes.
            }
        }
        val path = uri.path ?: ""
        if (path.substringAfterLast('/').substringAfterLast('.', "").lowercase(java.util.Locale.ROOT) in MEDIA_NAMES) return true
        // The phone's photo library and its photo picker name their items this way.
        return uri.scheme == "content" && uri.authority?.substringAfterLast('@') == "media" &&
            (path.contains("/images/") || path.contains("/video/") || path.startsWith("/picker"))
    }

    /**
     * Whether this is a route file (or several) handed over; if so they are kept to be opened, and true is answered.
     * When anything shared is a photo or a video, nothing is kept and false is answered, so that the whole share
     * goes the photos' way (a gallery shares photos and videos together as "any type", which is no route file).
     * Which of the files the app will in fact open (content:// addresses that are not its own) is decided when they
     * are read (readShared), so that one it refuses is said on the screen rather than dropped without a word.
     *
     * `context` lets each item's owner be asked what it is, which is the sure way; without it only the share's own
     * type, the items' file names and the photo library's addresses can tell.
     */
    fun take(intent: android.content.Intent?, context: Context? = null): Boolean {
        intent ?: return false
        // Photos and videos have their own way in (MainActivity.sharedIn).
        if (isMedia(intent.type)) return false
        val uris: List<Uri> = when (intent.action) {
            android.content.Intent.ACTION_SEND -> listOfNotNull(androidx.core.content.IntentCompat.getParcelableExtra(intent, android.content.Intent.EXTRA_STREAM, Uri::class.java))
            android.content.Intent.ACTION_SEND_MULTIPLE -> androidx.core.content.IntentCompat.getParcelableArrayListExtra(intent, android.content.Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
            // A file opened from a file manager. The sign-in link is a VIEW too, but of the app's own scheme, never a file.
            android.content.Intent.ACTION_VIEW -> listOfNotNull(intent.data)
            else -> emptyList()
        }.filter { it.scheme == "content" || it.scheme == "file" }
        if (uris.isEmpty()) return false
        // A share labelled as a route file is one. Anything else ("any type", "a file of some kind") is looked at
        // item by item, and a single photo or video among them leaves the whole share to the photos' way in.
        val labelled = (intent.type ?: "").lowercase(java.util.Locale.ROOT) in ROUTE_TYPES
        if (!labelled && uris.any { isMedia(context, it) }) return false
        pending.value = uris.take(MOST_SHARED_FILES + 1)
        return true
    }
}
