package com.cieply.album

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/*
 * "Are these on the right trip?", as the website's trip page asks it (src/lib/trips/mismatch.ts on the album): a day
 * that looks like it is from another trip, with a button that moves it there and one that says it belongs here. The
 * album tells only whoever arranges the trip (whoever made it, or an admin); for anybody else the list is empty and
 * nothing is shown.
 */

/** One question. `likelyId` and `likelyTitle` name the trip it looks like, when one fits. */
data class WrongTripNote(val key: String, val text: String, val likelyId: String?, val likelyTitle: String?)

/** What moving did, in words, and the token that takes it back within the hour. */
data class WrongTripMoved(val text: String, val undo: String?)

/** Reading and writing what /api/v1/album/arrange/mismatch says. Plain Kotlin and org.json, so it is tested on the JVM. */
object WrongTripJson {
    private fun str(o: JSONObject, key: String): String? = if (!o.has(key) || o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }

    fun notes(body: String): List<WrongTripNote> {
        val list = JSONObject(body).optJSONArray("notes") ?: return emptyList()
        return (0 until list.length()).map { i ->
            val n = list.getJSONObject(i)
            val likely = n.optJSONObject("likely")
            WrongTripNote(n.getString("key"), n.getString("text"), likely?.let { str(it, "id") }, likely?.let { str(it, "title") })
        }
    }

    fun lines(body: String): List<String> {
        val a = JSONObject(body).optJSONArray("lines") ?: return emptyList()
        return (0 until a.length()).map { a.getString(it) }
    }

    /** "Moved 3 photos to Italy 2025." with whatever stayed behind and why. */
    fun moved(body: String): WrongTripMoved {
        val o = JSONObject(body)
        val n = o.optInt("moved", 0)
        val to = o.optJSONObject("to")?.let { str(it, "title") } ?: "photos without a trip"
        val notes = o.optJSONArray("notes")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
        return WrongTripMoved((listOf("Moved ${if (n == 1) "1 photo" else "$n photos"} to $to.") + notes).joinToString(" "), str(o, "undo"))
    }

    fun back(body: String): Int = JSONObject(body).optInt("back", 0)

    fun request(action: String, slug: String, key: String, tripId: String?): String =
        JSONObject().put("action", action).put("slug", slug).put("key", key).put("tripId", tripId ?: JSONObject.NULL).toString()

    fun keepRequest(slug: String, key: String): String = JSONObject().put("action", "keep").put("slug", slug).put("key", key).toString()

    fun undoRequest(token: String): String = JSONObject().put("action", "undo").put("undo", token).toString()
}

private fun <T> wrongRead(ask: () -> T): T = try {
    ask()
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's answer could not be read.")
}

internal fun AlbumApi.wrongTripNotes(slug: String): List<WrongTripNote> =
    wrongRead { WrongTripJson.notes(getJson("/api/v1/album/arrange/mismatch?slug=${java.net.URLEncoder.encode(slug, "UTF-8")}")) }

internal fun AlbumApi.wrongTripPreview(slug: String, key: String, tripId: String?): List<String> =
    wrongRead { WrongTripJson.lines(postJson("/api/v1/album/arrange/mismatch", WrongTripJson.request("preview", slug, key, tripId))) }

internal fun AlbumApi.wrongTripMove(slug: String, key: String, tripId: String?): WrongTripMoved =
    wrongRead { WrongTripJson.moved(postJson("/api/v1/album/arrange/mismatch", WrongTripJson.request("move", slug, key, tripId))) }

internal fun AlbumApi.wrongTripKeep(slug: String, key: String) {
    postJson("/api/v1/album/arrange/mismatch", WrongTripJson.keepRequest(slug, key))
}

internal fun AlbumApi.wrongTripUndo(token: String): Int = wrongRead { WrongTripJson.back(postJson("/api/v1/album/arrange/mismatch", WrongTripJson.undoRequest(token))) }

/** Where a move is going: a trip, or no trip (`id` null). */
private data class WrongTripTarget(val key: String, val id: String?, val title: String)

/**
 * The questions on a trip's page, each with "Move them to …" and "They belong here", and "Choose another trip" for
 * when no trip fits or the member knows better. Moving asks first, with the album's own words for what goes, what
 * stays and who will see them. `again` changes whenever the trip's photos are fetched again; `onChanged` asks for that.
 */
@Composable
internal fun WrongTripNotes(api: AlbumApi, tripId: String, slug: String, again: Int, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope()
    var notes by remember { mutableStateOf<List<WrongTripNote>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf<String?>(null) }
    var undo by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var asking by remember { mutableStateOf<Pair<WrongTripTarget, List<String>>?>(null) }
    var choosingFor by remember { mutableStateOf<String?>(null) }
    var trips by remember { mutableStateOf<List<Trip>?>(null) }
    // Asked quietly: a trip whose questions cannot be fetched just shows none.
    LaunchedEffect(slug, again) {
        notes = try {
            withContext(Dispatchers.IO) { api.wrongTripNotes(slug) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emptyList()
        }
    }
    fun work(what: suspend () -> Unit) {
        if (busy) return
        busy = true
        problem = null
        scope.launch {
            try {
                what()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                problem = reachProblem(e)
            } finally {
                busy = false
            }
        }
    }
    fun ask(target: WrongTripTarget) = work {
        asking = target to withContext(Dispatchers.IO) { api.wrongTripPreview(slug, target.key, target.id) }
    }

    if (notes.isEmpty() && said == null && problem == null) return
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (notes.isNotEmpty()) SectionTitle("Are these on the right trip?")
            said?.let { Said(it) }
            undo?.let { token ->
                OutlinedButton(enabled = !busy, onClick = {
                    work {
                        val n = withContext(Dispatchers.IO) { api.wrongTripUndo(token) }
                        undo = null
                        said = if (n == 1) "Moved 1 photo back to this trip." else "Moved $n photos back to this trip."
                        onChanged()
                    }
                }) { Text("Undo") }
            }
            problem?.let { Problem(it) }
            for (n in notes) {
                Text(n.text)
                val likelyId = n.likelyId
                if (likelyId != null) {
                    Button(enabled = !busy, onClick = { ask(WrongTripTarget(n.key, likelyId, n.likelyTitle ?: "that trip")) }) { Text("Move them to ${n.likelyTitle ?: "that trip"}") }
                }
                ButtonRow(
                    Modifier,
                    share(1f) { m ->
                        OutlinedButton(modifier = m, enabled = !busy, onClick = {
                            work {
                                withContext(Dispatchers.IO) { api.wrongTripKeep(slug, n.key) }
                                said = "Kept on this trip. You will not be asked about them again."
                                undo = null
                                onChanged()
                            }
                        }) { Text("They belong here") }
                    },
                    share(1f) { m ->
                        OutlinedButton(modifier = m, enabled = !busy, onClick = {
                            choosingFor = n.key
                            if (trips == null) work { trips = withContext(Dispatchers.IO) { api.trips() } }
                        }) { Text(if (likelyId != null) "Choose another trip" else "Choose where they go") }
                    },
                )
            }
        }
    }

    choosingFor?.let { key ->
        AlertDialog(
            onDismissRequest = { choosingFor = null },
            title = { Text("Where do they go?") },
            text = {
                Column(Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    val list = trips
                    val wrong = problem
                    if (list == null && wrong != null) {
                        Problem(wrong)
                    } else if (list == null) {
                        Progress("Asking the album…")
                    } else {
                        Line("No trip", "They stay in the album, with photos without a trip.") { choosingFor = null; ask(WrongTripTarget(key, null, "no trip")) }
                        for (t in list.filter { it.id != tripId && it.title.isNotBlank() }) Line(t.title, listOf(t.startDate, t.endDate).filter { it.isNotBlank() }.joinToString(" to ")) { choosingFor = null; ask(WrongTripTarget(key, t.id, t.title)) }
                    }
                }
            },
            confirmButton = { OutlinedButton(onClick = { choosingFor = null }) { Text("Cancel") } },
        )
    }

    asking?.let { (target, lines) ->
        AlertDialog(
            onDismissRequest = { asking = null },
            title = { Text("Move them?") },
            text = {
                Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (line in lines) Text(line)
                }
            },
            confirmButton = {
                Button(onClick = {
                    asking = null
                    work {
                        val r = withContext(Dispatchers.IO) { api.wrongTripMove(slug, target.key, target.id) }
                        said = r.text
                        undo = r.undo
                        onChanged()
                    }
                }) { Text("Move them") }
            },
            dismissButton = { OutlinedButton(onClick = { asking = null }) { Text("Cancel") } },
        )
    }
}
