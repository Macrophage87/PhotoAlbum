package com.cieply.album

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/*
 * The weekly "what's new" email, as the account page on the website offers it: the same choice, kept on the album
 * (not the phone), so turning it on here turns it on everywhere.
 */

object DigestJson {
    fun weeklyDigest(body: String): Boolean = JSONObject(body).optBoolean("weeklyDigest", false)

    fun request(on: Boolean): String = JSONObject().put("weeklyDigest", on).toString()
}

/** Whether the album sends this member its weekly email. */
fun AlbumApi.weeklyDigest(): Boolean = try {
    DigestJson.weeklyDigest(getJson("/api/v1/me/digest"))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's answer could not be read.")
}

/** Turns it on or off, and answers with how it is now. */
fun AlbumApi.setWeeklyDigest(on: Boolean): Boolean = try {
    DigestJson.weeklyDigest(postJson("/api/v1/me/digest", DigestJson.request(on)))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's answer could not be read.")
}

@Composable
internal fun WeeklyEmailSwitch(api: AlbumApi) {
    // Null until the album has said which it is.
    var on by remember { mutableStateOf<Boolean?>(null) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    // Bumped by "Try again" after the album could not be asked.
    var again by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(api, again) {
        problem = null
        try {
            on = withContext(Dispatchers.IO) { api.weeklyDigest() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
        }
    }

    val current = on
    val change: (Boolean) -> Unit = { wanted ->
        busy = true
        problem = null
        scope.launch {
            try {
                on = withContext(Dispatchers.IO) { api.setWeeklyDigest(wanted) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                problem = reachProblem(e)
            } finally {
                busy = false
            }
        }
    }
    // The whole row is the switch: TalkBack reads its name and what it does with "on" or "off", and a tap anywhere
    // on it changes it.
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Row(
        Modifier.fillMaxWidth().toggleable(value = current == true, enabled = current != null && !busy, role = Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Weekly email of what's new", style = MaterialTheme.typography.titleSmall)
            Text(
                when (on) {
                    null -> if (problem == null) "Asking the album…" else "The album has not said yet whether this is on."
                    true -> "Once a week the album emails you what the family added, with a link to it."
                    false -> "Off. Turn it on for a short email each week with what the family added."
                },
                style = MaterialTheme.typography.bodySmall,
            )
            val said = problem
            if (on != null && said != null) Text(said, style = MaterialTheme.typography.bodySmall, color = Rust, modifier = Modifier.announced())
        }
        Switch(checked = current == true, enabled = current != null && !busy, onCheckedChange = null)
    }
    // Outside the row, which is one big switch: a button of its own to ask the album again.
    val failed = problem
    if (on == null && failed != null) TryAgain(failed) { again++ }
    }
}
