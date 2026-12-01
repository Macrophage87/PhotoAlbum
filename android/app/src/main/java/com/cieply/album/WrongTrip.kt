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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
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

    /**
     * "Moved 3 photos to Italy 2025." with whatever stayed behind and why. Activities and routes that went are named
     * too ("Moved 3 photos and 1 activity to …"), so a move of only those does not read as "Moved 0 photos".
     */
    fun moved(body: String): WrongTripMoved {
        val o = JSONObject(body)
        val n = o.optInt("moved", 0)
        val activities = o.optInt("activities", 0)
        val routes = o.optInt("routes", 0)
        val to = o.optJSONObject("to")?.let { str(it, "title") } ?: "photos without a trip"
        val notes = o.optJSONArray("notes")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
        val what = listOfNotNull(
            if (n > 0) (if (n == 1) "1 photo" else "$n photos") else null,
            if (activities > 0) (if (activities == 1) "1 activity" else "$activities activities") else null,
            if (routes > 0) (if (routes == 1) "1 route" else "$routes routes") else null,
        )
        val head = when (what.size) {
            0 -> "Nothing was moved."
            1 -> "Moved ${what[0]} to $to."
            else -> "Moved ${what.dropLast(1).joinToString(", ")} and ${what.last()} to $to."
        }
        return WrongTripMoved((listOf(head) + notes).joinToString(" "), str(o, "undo"))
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
internal data class WrongTripTarget(val key: String, val id: String?, val title: String)

/**
 * What the questions have said, and what can be taken back, kept by the trip page above its grid: the card is drawn
 * inside the grid, which forgets what it draws once that scrolls away or a photo is opened, and "Undo" must not go
 * with it.
 */
internal class WrongTripState {
    var notes by mutableStateOf<List<WrongTripNote>>(emptyList())

    /** The trip and round of fetching the notes were last asked for, so scrolling back does not ask again. */
    var askedFor by mutableStateOf<Pair<String, Int>?>(null)
    var busy by mutableStateOf(false)
    var said by mutableStateOf<String?>(null)
    var undo by mutableStateOf<String?>(null)
    var problem by mutableStateOf<String?>(null)
    var asking by mutableStateOf<Pair<WrongTripTarget, List<String>>?>(null)
    var choosingFor by mutableStateOf<String?>(null)
    var trips by mutableStateOf<List<Trip>?>(null)
}

/**
 * The questions on a trip's page, each with "Move them to …" and "They belong here", and "Choose another trip" for
 * when no trip fits or the member knows better. Moving asks first, with the album's own words for what goes, what
 * stays and who will see them. `again` changes whenever the trip's photos are fetched again; `onChanged` asks for that.
 * `state` and `scope` are the trip page's (see [WrongTripState]), so a move under way, its words and its Undo outlast
 * the card scrolling out of view.
 */
@Composable
internal fun WrongTripNotes(api: AlbumApi, tripId: String, slug: String, again: Int, state: WrongTripState, scope: CoroutineScope, onChanged: () -> Unit) {
    // Asked quietly: a trip whose questions cannot be fetched just shows none.
    LaunchedEffect(slug, again) {
        if (state.askedFor == (slug to again)) return@LaunchedEffect
        state.notes = try {
            withContext(Dispatchers.IO) { api.wrongTripNotes(slug) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emptyList()
        }
        state.askedFor = slug to again
    }
    fun work(what: suspend () -> Unit) {
        if (state.busy) return
        state.busy = true
        state.problem = null
        scope.launch {
            try {
                what()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                state.problem = reachProblem(e)
                // Too late to take back (the hour is up, or it was taken back already): the button goes.
                if (e is AlbumException && e.status == 410) state.undo = null
            } finally {
                state.busy = false
            }
        }
    }
    fun ask(target: WrongTripTarget) = work {
        state.asking = target to withContext(Dispatchers.IO) { api.wrongTripPreview(slug, target.key, target.id) }
    }

    if (state.notes.isEmpty() && state.said == null && state.problem == null) return
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (state.notes.isNotEmpty()) SectionTitle("Are these on the right trip?")
            state.said?.let { Said(it) }
            state.undo?.let { token ->
                OutlinedButton(enabled = !state.busy, onClick = {
                    work {
                        val n = withContext(Dispatchers.IO) { api.wrongTripUndo(token) }
                        state.undo = null
                        state.said = if (n == 1) "Moved 1 photo back to this trip." else "Moved $n photos back to this trip."
                        onChanged()
                    }
                }) { Text("Undo") }
            }
            state.problem?.let { Problem(it) }
            for (n in state.notes) {
                Text(n.text)
                val likelyId = n.likelyId
                if (likelyId != null) {
                    Button(enabled = !state.busy, onClick = { ask(WrongTripTarget(n.key, likelyId, n.likelyTitle ?: "that trip")) }) { Text("Move them to ${n.likelyTitle ?: "that trip"}") }
                }
                ButtonRow(
                    Modifier,
                    share(1f) { m ->
                        OutlinedButton(modifier = m, enabled = !state.busy, onClick = {
                            work {
                                withContext(Dispatchers.IO) { api.wrongTripKeep(slug, n.key) }
                                state.said = "Kept on this trip. You will not be asked about them again."
                                state.undo = null
                                onChanged()
                            }
                        }) { Text("They belong here") }
                    },
                    share(1f) { m ->
                        OutlinedButton(modifier = m, enabled = !state.busy, onClick = {
                            state.choosingFor = n.key
                            if (state.trips == null) work { state.trips = withContext(Dispatchers.IO) { api.trips() } }
                        }) { Text(if (likelyId != null) "Choose another trip" else "Choose where they go") }
                    },
                )
            }
        }
    }

    state.choosingFor?.let { key ->
        AlertDialog(
            onDismissRequest = { state.choosingFor = null },
            title = { Text("Where do they go?") },
            text = {
                Column(Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    val list = state.trips
                    val wrong = state.problem
                    if (list == null && wrong != null) {
                        Problem(wrong)
                    } else if (list == null) {
                        Progress("Asking the album…")
                    } else {
                        Line("No trip", "They stay in the album, with photos without a trip.") { state.choosingFor = null; ask(WrongTripTarget(key, null, "no trip")) }
                        for (t in list.filter { it.id != tripId && it.title.isNotBlank() }) Line(t.title, Helpers.tripDays(t.startDate, t.endDate)) { state.choosingFor = null; ask(WrongTripTarget(key, t.id, t.title)) }
                    }
                }
            },
            confirmButton = { OutlinedButton(onClick = { state.choosingFor = null }) { Text("Cancel") } },
        )
    }

    state.asking?.let { (target, lines) ->
        AlertDialog(
            onDismissRequest = { state.asking = null },
            title = { Text("Move them?") },
            text = {
                Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (line in lines) Text(line)
                }
            },
            confirmButton = {
                Button(onClick = {
                    state.asking = null
                    work {
                        val r = withContext(Dispatchers.IO) { api.wrongTripMove(slug, target.key, target.id) }
                        state.said = r.text
                        state.undo = r.undo
                        onChanged()
                    }
                }) { Text("Move them") }
            },
            dismissButton = { OutlinedButton(onClick = { state.asking = null }) { Text("Cancel") } },
        )
    }
}
