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
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/*
 * "Phones signed in": the phones signed in to the app as this member, as the website's account page lists them,
 * and signing one out, for a phone that is lost or has been passed on. Signing out this phone signs it out here too.
 */

/** One phone signed in as this member. `id` names it to sign it out; it is not its sign-in. */
data class PhoneSignedIn(val id: String, val name: String, val createdAt: String, val lastUsedAt: String, val thisPhone: Boolean)

/** What the album answers after a sign-out: whether it was this phone, and the phones still signed in. */
data class PhonesAfter(val signedOut: Boolean, val phones: List<PhoneSignedIn>)

object PhonesJson {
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

    /** A day as the list shows it, "Tue, Nov 3, 2026"; an answer that will not read is shown as nothing. */
    fun day(iso: String, zone: ZoneId): String = try {
        dayText(Instant.parse(iso).atZone(zone).toLocalDate())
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

/**
 * Signs out the phone that asks, on the album: its sign-in stops working at once, there and everywhere. The album
 * names a phone by the SHA-256 of its sign-in, which is how this phone says which one it is without asking for the list.
 */
fun AlbumApi.signOutThisPhone(): Boolean {
    val token = authorization()["Authorization"]?.removePrefix("Bearer ") ?: return false
    val id = Helpers.hex(java.security.MessageDigest.getInstance("SHA-256").digest(token.toByteArray(Charsets.UTF_8)))
    return signOutPhone(id).signedOut
}

/** What signing out of this phone takes with it, said before it is done. */
internal const val SIGN_OUT_CLEARS =
    "Photos and videos still waiting to be added from this phone will not be added. \"Add new photos by themselves\" is turned off. " +
        "The Garmin key, the Garmin activities waiting here, and any route being recorded are removed from this phone. " +
        "Nothing already in the album is changed, and you can sign in again at any time."

/** Asks the album off the main thread; what goes wrong is put in words, and the answer is then null. */
private suspend fun <T> askingAbout(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(reachProblem(e))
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

    // Why the list could not be fetched, with a button to ask again; apart from `problem`, which is a failed sign-out.
    var notFetched by remember { mutableStateOf<String?>(null) }
    var asked by remember { mutableIntStateOf(0) }

    LaunchedEffect(api, asked) {
        phones = null
        phones = askingAbout({ notFetched = it }) { api.phones() } ?: emptyList()
    }

    confirming?.let { phone ->
        AlertDialog(
            onDismissRequest = { if (!busy) confirming = null },
            title = { Text(if (phone.thisPhone) "Sign this phone out?" else "Sign ${phone.name} out?") },
            text = {
                Text(
                    if (phone.thisPhone) "This phone will no longer be signed in to the album. $SIGN_OUT_CLEARS"
                    else "${phone.name} will no longer be able to see the album or add photos to it, until someone signs in on it again. Your other phones carry on.",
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

    Page("Phones signed in", onBack = onBack) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Each phone signed in to the album's app as you. Sign one out if it is lost or no longer yours; the others carry on. The album's website lists the same phones under Your account.")
        problem?.let { Problem(it) }
        val list = phones
        val failed = notFetched
        when {
            list == null -> Progress("Asking the album…")
            failed != null -> TryAgain(failed) { asked++ }
            list.isEmpty() -> Text("No phones are signed in.")
            else -> list.forEach { phone ->
                Card(Modifier.fillMaxWidth()) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(if (phone.thisPhone) "${phone.name} (this phone)" else phone.name, style = MaterialTheme.typography.titleSmall)
                            val detail = PhonesJson.detail(phone, zone)
                            if (detail.isNotEmpty()) Hint(detail)
                        }
                        OutlinedButton(modifier = Modifier, onClick = { confirming = phone }) { Text("Sign out") }
                    }
                }
            }
        }
    }
    }
}

/**
 * The name this phone gives itself when it signs in, as the member will see it in the list of phones: the maker and
 * the name it is sold under ("Samsung Galaxy A54 5G") rather than the bare model number ("SM-A546B") a phone calls
 * itself, and the name the member gave the phone in its own settings when they changed it ("Nana's phone (Samsung
 * SM-A546B)").
 */
object PhoneName {
    /** Long names are cut where the album would cut them. */
    private const val MOST = 60

    /** Makers whose phones' own names start with the line they are sold under, not with the maker's name. */
    private val LINES = mapOf("samsung" to listOf("galaxy"), "google" to listOf("pixel"), "motorola" to listOf("moto"), "xiaomi" to listOf("redmi", "poco", "mi "))

    fun of(maker: String?, model: String?, deviceName: String?): String {
        val rawMaker = maker?.trim().orEmpty()
        // "samsung" is how Samsung spells itself to Android; a maker that capitalises its own name is left as it is.
        val brand = if (rawMaker == rawMaker.lowercase()) rawMaker.replaceFirstChar { it.titlecase() } else rawMaker
        val number = model?.trim().orEmpty()
        val plain = when {
            number.isEmpty() -> brand
            brand.isEmpty() || number.startsWith(brand, ignoreCase = true) -> number
            else -> "$brand $number"
        }.ifEmpty { "Phone" }
        val own = deviceName?.trim().orEmpty()
        val name = when {
            own.isEmpty() || own.equals(number, ignoreCase = true) || own.equals(plain, ignoreCase = true) -> plain
            brand.isNotEmpty() && own.startsWith(brand, ignoreCase = true) -> own
            // The phone's own name as it came from the shop ("Galaxy A54 5G"): only the maker is missing.
            brand.isNotEmpty() && (number.isNotEmpty() && own.contains(number, ignoreCase = true) ||
                LINES[brand.lowercase()].orEmpty().any { own.lowercase().startsWith(it) }) -> "$brand $own"
            else -> "$own ($plain)"
        }
        return name.take(MOST)
    }

    /** This phone's name. The name in the phone's settings is read where Android lets an app read it. */
    fun ofThisPhone(context: android.content.Context): String {
        val own = try {
            android.provider.Settings.Global.getString(context.contentResolver, android.provider.Settings.Global.DEVICE_NAME)
        } catch (e: Exception) {
            null
        }
        return of(android.os.Build.MANUFACTURER, android.os.Build.MODEL, own)
    }
}
