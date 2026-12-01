package com.cieply.album

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.provider.MediaStore
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/*
 * "Fill in missing dates and places" (More, then this line): the album's photographs that lack a date or a place,
 * filled in from this phone's own copies. The phone only suggests; the album decides, picture by picture, and a file
 * that is not exactly the same picture is thrown away there with nothing added (FillInRules.kt, and the album's
 * src/lib/media/fill-in.ts). Nothing is sent until the member has seen how many and said yes.
 */

/** Where the screen has got to. */
internal sealed interface FillStage {
    data object Intro : FillStage
    data class Looking(val words: String) : FillStage
    /** `candidates`: this phone's pictures to send; `missing`: how many of the album's photographs lack a date or place. */
    data class Found(val candidates: List<FillInCandidate>, val missing: Int) : FillStage
    data class Sending(val done: Int, val of: Int, val tally: FillInTally) : FillStage
    data class Done(val words: String) : FillStage
    data class Failed(val words: String) : FillStage
}

/** The album's list, and this phone's pictures, read off the main thread. */
internal object FillInPhone {
    /** The most pages of the album's list read in one go. */
    private const val MOST_PAGES = 40

    fun missing(api: AlbumApi): Pair<List<MissingDetails>, Int> {
        val all = ArrayList<MissingDetails>()
        var cursor: String? = null
        var total: Int? = null
        for (n in 0 until MOST_PAGES) {
            val page = FillInRules.page(api.getJson("/api/v1/album/missing-details" + (cursor?.let { "?cursor=" + Uri.encode(it) } ?: "")))
            if (total == null) total = page.total
            all.addAll(page.items)
            cursor = page.next ?: break
        }
        return all to (total ?: all.size)
    }

    /** This phone's photographs (not videos), with the size the library records for each. */
    fun shots(context: Context): List<PhoneShot> {
        val out = ArrayList<PhoneShot>()
        val columns = arrayOf(
            MediaStore.Images.Media._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.WIDTH,
            MediaStore.MediaColumns.HEIGHT,
            MediaStore.MediaColumns.SIZE,
            MediaStore.Images.Media.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_ADDED,
        )
        try {
            context.contentResolver.query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, columns, Media.NOT_THROWN_AWAY, null, null)?.use { c ->
                while (c.moveToNext()) {
                    val id = c.getLong(0)
                    val added = if (c.isNull(6)) null else c.getLong(6) * 1000
                    out.add(
                        PhoneShot(
                            uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id).toString(),
                            name = if (c.isNull(1)) "" else c.getString(1),
                            width = if (c.isNull(2)) 0 else c.getInt(2),
                            height = if (c.isNull(3)) 0 else c.getInt(3),
                            bytes = if (c.isNull(4)) null else c.getLong(4),
                            takenMs = if (c.isNull(5) || c.getLong(5) <= 0) added else c.getLong(5),
                        ),
                    )
                }
            }
        } catch (e: SecurityException) {
            // Not allowed to see the library: nothing to suggest, and the screen says why.
        }
        return out
    }

    /**
     * Sends one picture to be compared, as it is kept on the phone (with its place, where Android allows that), and
     * reads the album's answer. Null when it could not be sent.
     */
    fun send(context: Context, api: AlbumApi, candidate: FillInCandidate): FillInAnswer? {
        val uri = Uri.parse(candidate.shot.uri)
        val source = if (Media.mediaLocationGranted(context)) MediaStore.setRequireOriginal(uri) else uri
        val mime = context.contentResolver.getType(uri) ?: "image/jpeg"
        val body = object : RequestBody() {
            override fun contentType() = mime.toMediaTypeOrNull()
            override fun contentLength() = -1L
            override fun writeTo(sink: BufferedSink) {
                Media.open(context, source).use { input -> sink.writeAll(input.source()) }
            }
        }
        val name = candidate.shot.name.ifBlank { "photo.jpg" }
        return try {
            FillInRules.answer(api.postBody("/api/v1/album/photos/${Uri.encode(candidate.missing.id)}/fill-in", body, mapOf("x-file-name" to Helpers.encodeFileName(name))))
        } catch (e: AlbumException) {
            FillInRules.refused(e.status)
        } catch (e: IOException) {
            null
        } catch (e: SecurityException) {
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Anything else the phone throws while reading the file (Android refusing the original, say): counted as
            // not sent, rather than closing the app.
            null
        }
    }
}

@Composable
internal fun FillInScreen(api: AlbumApi, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var stage by remember { mutableStateOf<FillStage>(FillStage.Intro) }
    var notice by remember { mutableStateOf<String?>(null) }
    val stop = remember { AtomicBoolean(false) }

    /** Whether sending may start now, by the member's Wi-Fi setting; the reason when not. */
    fun blocked(): String? {
        val (online, metered) = UploadWorker.connection(context)
        if (!online) return "This phone is not connected to the internet. Try again when it is."
        if (metered && Settings.wifiOnly(context)) return "This phone is set to add photos on Wi-Fi only. Connect to Wi-Fi, then try again."
        return null
    }

    val look: () -> Unit = {
        notice = null
        if (Media.libraryAccess(context) == LibraryAccess.NONE) {
            stage = FillStage.Failed("The app is not allowed to see the photos on this phone. Allow it in Settings, then try again.")
        } else {
            stage = FillStage.Looking("Looking for photos in the album without a date or place…")
            scope.launch {
                stage = try {
                    val (missing, total) = withContext(Dispatchers.IO) { FillInPhone.missing(api) }
                    stage = FillStage.Looking("Looking through the photos on this phone…")
                    val candidates = withContext(Dispatchers.Default) { FillInRules.candidates(missing, withContext(Dispatchers.IO) { FillInPhone.shots(context) }) }
                    FillStage.Found(candidates, total)
                } catch (e: IOException) {
                    FillStage.Failed(e.message ?: "The album could not be reached. Try again later.")
                } catch (e: org.json.JSONException) {
                    FillStage.Failed("The album's list could not be read. The album may need updating.")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // Anything else the phone throws while reading its own library: said, rather than closing the app.
                    FillStage.Failed("Something went wrong on this phone while looking. Try again.")
                }
            }
        }
    }

    val send: (List<FillInCandidate>) -> Unit = { candidates ->
        val why = blocked()
        if (why != null) {
            notice = why
        } else {
            notice = null
            stop.set(false)
            stage = FillStage.Sending(0, candidates.size, FillInTally())
            scope.launch {
                var tally = FillInTally()
                var stopped = false
                // A photograph already answered for (filled, or found to have it all) is not tried again with another picture.
                val settled = HashSet<String>()
                for ((i, c) in candidates.withIndex()) {
                    if (stop.get()) { stopped = true; break }
                    val left = blocked()
                    if (left != null) { stopped = true; notice = left; break }
                    if (c.missing.id !in settled) {
                        val answer = withContext(Dispatchers.IO) { FillInPhone.send(context, api, c) }
                        tally = FillInRules.count(tally, answer)
                        if (answer != null && answer.result != FillInResult.NOT_SAME) settled.add(c.missing.id)
                    }
                    stage = FillStage.Sending(i + 1, candidates.size, tally)
                }
                stage = FillStage.Done(FillInRules.report(tally, stopped))
            }
        }
    }

    FillInContent(
        stage = stage,
        notice = notice,
        wifiOnly = Settings.wifiOnly(context),
        placesAllowed = Media.mediaLocationGranted(context),
        onBack = onBack,
        onLook = look,
        onSend = send,
        onStop = { stop.set(true) },
    )
}

/** The screen as drawn, from its stage alone (so it can be pictured in tests). */
@Composable
internal fun FillInContent(
    stage: FillStage,
    notice: String?,
    wifiOnly: Boolean,
    placesAllowed: Boolean,
    onBack: () -> Unit,
    onLook: () -> Unit,
    onSend: (List<FillInCandidate>) -> Unit,
    onStop: () -> Unit,
) {
    // Leaving while files are going stops them; what was filled in stays.
    Page("Fill in missing dates and places", onBack) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(start = ScreenEdge, end = ScreenEdge, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (stage) {
                FillStage.Intro -> {
                    Text("Some photos in the album have no date or no place. Often that is because they were added through the website, which can leave those details out. This phone may still have the photos with their details.")
                    Text("The app looks for photos on this phone that could be the same ones, and asks you before sending anything.")
                    Text("The album checks each one exactly. If it is the very same picture, the album adds its date and place. If it is not, the album throws it away. No new photos are added.")
                    Button(onClick = onLook) { Text("Look for them") }
                    OutlinedButton(onClick = onBack) { Text("Not now") }
                }
                is FillStage.Looking -> Progress(stage.words)
                is FillStage.Found -> {
                    val photos = FillInRules.photosCovered(stage.candidates)
                    val files = stage.candidates.size
                    Said(
                        if (stage.missing == 0) "Every photo in the album has a date and a place." else "The album has ${count(stage.missing, "photo")} without a date or place.",
                        Modifier.announced(),
                    )
                    if (stage.missing > 0) {
                        Text(
                            if (files == 0) "None of the photos on this phone look like them."
                            else "This phone has ${count(files, "photo")} that may be the same as ${count(photos, "photo")} in the album.",
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                    if (files > 0) {
                        Text("Each one is sent to the album to be checked. Only the date and place are kept, and only from the very same picture. Nothing else is added.")
                        if (wifiOnly) Hint("They are sent on Wi-Fi only, as set in Settings.")
                        if (!placesAllowed) Problem("Android is not letting the app read where photos were taken, so only dates can be filled in. Allow it in Settings to fill in places too.")
                        notice?.let { Problem(it, Modifier.announced()) }
                        Button(onClick = { onSend(stage.candidates) }) { Text(if (files == 1) "Send it to be checked" else "Send these $files to be checked") }
                        OutlinedButton(onClick = onBack) { Text("Not now") }
                    } else {
                        Button(onClick = onBack) { Text("Done") }
                    }
                }
                is FillStage.Sending -> {
                    val words = "Checked ${stage.done} of ${stage.of}"
                    Progress("$words…")
                    LinearProgressIndicator(
                        progress = { if (stage.of == 0) 0f else stage.done.toFloat() / stage.of },
                        modifier = Modifier.fillMaxWidth().semantics { contentDescription = words },
                    )
                    if (stage.tally.filled > 0) Said("Filled in so far: ${count(stage.tally.filled, "photo")}.")
                    Text("You can keep the app open while this runs. Stop whenever you like; what was filled in stays.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedButton(onClick = onStop) { Text("Stop") }
                }
                is FillStage.Done -> {
                    Said(stage.words, Modifier.announced())
                    notice?.let { Problem(it) }
                    Button(onClick = onBack) { Text("Done") }
                }
                is FillStage.Failed -> {
                    TryAgain(stage.words, onLook)
                    OutlinedButton(onClick = onBack) { Text("Back") }
                }
            }
        }
    }
}

private fun count(n: Int, what: String) = if (n == 1) "1 $what" else "$n ${what}s"
