package com.cieply.album

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
 * "Phones signed in": the phones signed in to the app as this member, as the website's account page lists them,
 * and signing one out, for a phone that is lost or has been passed on. Signing out this phone signs it out here too.
 */

/** One phone signed in as this member. `id` names it to sign it out; it is not its sign-in. */
data class PhoneSignedIn(val id: String, val name: String, val createdAt: String, val lastUsedAt: String, val thisPhone: Boolean)

/** What the album answers after a sign-out: whether it was this phone, and the phones still signed in. */
data class PhonesAfter(val signedOut: Boolean, val phones: List<PhoneSignedIn>)

object PhonesJson {
    private val dayFormat: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)

    fun phones(body: String): List<PhoneSignedIn> = list(JSONObject(body))

    fun after(body: String): PhonesAfter = JSONObject(body).let { PhonesAfter(it.optBoolean("signedOut", false), list(it)) }

    private fun list(o: JSONObject): List<PhoneSignedIn> {
        val array = o.optJSONArray("phones") ?: return emptyList()
        return (0 until array.length()).map { i ->
            val p = array.getJSONObject(i)
            PhoneSignedIn(p.getString("id"), p.optString("name", "Phone"), p.optString("createdAt"), p.optString("lastUsedAt"), p.optBoolean("thisPhone", false))
        }
    }

    fun request(id: String): String = JSONObject().put("id", id).toString()

    /** A day as the list shows it, "3 Nov 2026"; an answer that will not read is shown as nothing. */
    fun day(iso: String, zone: ZoneId): String = try {
        Instant.parse(iso).atZone(zone).toLocalDate().format(dayFormat)
    } catch (e: Exception) {
        ""
    }

    fun detail(phone: PhoneSignedIn, zone: ZoneId): String {
        val since = day(phone.createdAt, zone)
        val used = day(phone.lastUsedAt, zone)
        return listOfNotNull(since.takeIf { it.isNotEmpty() }?.let { "Signed in $it" }, used.takeIf { it.isNotEmpty() }?.let { "last used $it" })
            .joinToString(" · ")
    }
}

fun AlbumApi.phones(): List<PhoneSignedIn> = try {
    PhonesJson.phones(getJson("/api/v1/me/phones"))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's list of phones could not be read.")
}

fun AlbumApi.signOutPhone(id: String): PhonesAfter = try {
    PhonesJson.after(postJson("/api/v1/me/phones", PhonesJson.request(id)))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album answered, but not in a way the app could read.")
}

/** Asks the album off the main thread; what goes wrong is put in words, and the answer is then null. */
private suspend fun <T> askingAbout(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(if (e is AlbumException) e.message else "Could not reach the album: ${e.message ?: e.javaClass.simpleName}")
    null
}

/** The member's phones, each with a button to sign it out. `onSignedOut` is for when it is this phone. */
@Composable
internal fun PhonesScreen(api: AlbumApi, onBack: () -> Unit, onSignedOut: () -> Unit) {
    val scope = rememberCoroutineScope()
    var phones by remember { mutableStateOf<List<PhoneSignedIn>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var confirming by remember { mutableStateOf<PhoneSignedIn?>(null) }
    var busy by remember { mutableStateOf(false) }
    val zone = remember { ZoneId.systemDefault() }

    LaunchedEffect(api) {
        phones = askingAbout({ problem = it }) { api.phones() } ?: emptyList()
    }

    confirming?.let { phone ->
        AlertDialog(
            onDismissRequest = { if (!busy) confirming = null },
            title = { Text(if (phone.thisPhone) "Sign this phone out?" else "Sign ${phone.name} out?") },
            text = {
                Text(
                    if (phone.thisPhone) "This phone will no longer be signed in to the album. Anything still waiting to be sent from it will not be sent. You can sign in again at any time."
                    else "${phone.name} will no longer be able to see the album or send photos to it, until someone signs in on it again. Your other phones carry on.",
                )
            },
            confirmButton = {
                Button(
                    enabled = !busy,
                    onClick = {
                        scope.launch {
                            busy = true
                            val after = askingAbout({ problem = it }) { api.signOutPhone(phone.id) }
                            busy = false
                            confirming = null
                            if (after != null) {
                                if (after.signedOut) onSignedOut() else phones = after.phones
                            }
                        }
                    },
                ) { Text(if (busy) "Signing out…" else "Sign out") }
            },
            dismissButton = { OutlinedButton(enabled = !busy, onClick = { confirming = null }) { Text("Cancel") } },
        )
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        OutlinedButton(onClick = onBack) { Text("‹ Back") }
        Heading("Phones signed in")
        Text("Each phone signed in to the album's app as you. Sign one out if it is lost or no longer yours; the others carry on. The album's website lists the same phones under Your account.")
        problem?.let { Text(it, color = Rust) }
        val list = phones
        when {
            list == null -> Progress("Asking the album…")
            list.isEmpty() && problem == null -> Text("No phones are signed in.")
            else -> list.forEach { phone ->
                Card(Modifier.fillMaxWidth()) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(if (phone.thisPhone) "${phone.name} (this phone)" else phone.name, fontWeight = FontWeight.Bold)
                            val detail = PhonesJson.detail(phone, zone)
                            if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall)
                        }
                        OutlinedButton(onClick = { confirming = phone }) { Text("Sign out") }
                    }
                }
            }
        }
    }
}
