package com.cieply.album

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/*
 * "Help", at the top of More: a few plain answers to what members ask most, who looks after the album and how to
 * reach them, and the album's written guide (the website's /guide) for everything else.
 */

/** Someone to ask: a name when the album knows one, and an address to write to. */
data class Contact(val name: String?, val email: String)

/**
 * Who looks after the album, as the album said when the app last asked who it is signed in as (AlbumApi.me). Kept
 * here so any screen can say "Stephen can put it back" rather than "an admin can".
 */
object AlbumAdmin {
    val who = mutableStateOf<Contact?>(null)

    /** The admin's first name, or the words for them when the album has not said. */
    fun called(otherwise: String = "the person who looks after the album"): String = Helpers.adminCalled(who.value, otherwise)
}

/** The guide on the album's website, and a draft email to whoever looks after the album. */
object HelpLinks {
    fun guide(baseUrl: String): String = "${baseUrl.trimEnd('/')}/guide"

    fun email(admin: Contact, subject: String = "The Family Album app"): Uri =
        Uri.parse("mailto:${Uri.encode(admin.email)}?subject=${Uri.encode(subject)}")
}

/** `me` is the signed-in member's email, so the member who looks after the album is not told to email themselves. */
@Composable
internal fun HelpScreen(api: AlbumApi, baseUrl: String, onBack: () -> Unit, me: String? = null) {
    val context = LocalContext.current
    var problem by remember { mutableStateOf<String?>(null) }
    val admin = AlbumAdmin.who.value
    // Opened before the front page had asked who looks after the album: asked here.
    LaunchedEffect(api) {
        if (AlbumAdmin.who.value == null) {
            try {
                AlbumAdmin.who.value = withContext(Dispatchers.IO) { api.me() }.admin
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The answers below still help; only the name is missing.
            }
        }
    }
    val open: (Intent) -> Unit = { intent ->
        try {
            context.startActivity(intent)
            problem = null
        } catch (e: Exception) {
            problem = "This phone has no app to open that with."
        }
    }
    val who = AlbumAdmin.called()

    Page("Help", onBack) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(start = ScreenEdge, end = ScreenEdge, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            problem?.let { Problem(it) }

            SectionTitle("Who to ask")
            if (admin != null && me != null && admin.email.equals(me, ignoreCase = true)) {
                Text("You look after the album. The others are told to ask you about anything the app will not let them do, or a photo moved to the trash by mistake.")
            } else if (admin != null) {
                Text("${Helpers.adminCalled(admin, "The person who looks after the album")} looks after the album. Ask them about anything the app will not let you do, or a photo moved to the trash by mistake.")
                Button(modifier = Modifier.fillMaxWidth(), onClick = { open(Intent(Intent.ACTION_SENDTO, HelpLinks.email(admin))) }) {
                    Text("Email ${Helpers.adminCalled(admin, "them")}")
                }
                Hint(admin.email)
            } else {
                Text("Ask $who about anything the app will not let you do, or a photo moved to the trash by mistake.")
            }

            SectionTitle("Find a photo")
            Text("On Home, type in \"Find a photo\": a place, a year, or somebody's name, then tap Find. Or tap Photos, at the bottom of the screen or down its left side, to go through every photo by date, newest first.")

            SectionTitle("Add photos and videos")
            Text("Tap Add, at the bottom of the screen or down its left side. Choose the photos and videos, say which trip they are from, and tap to add them. They go one by one, also with the app closed.")
            Text("A photo kept only in Google Photos, and no longer on the phone, is added with \"Choose from Google Photos\" at the top of that page. If the picker asks about location, say yes, so the album knows where each was taken.")
            Text("To put photos that are already in the album on a trip, an activity or a collection, open it and tap Add photos, then \"Choose from the album\". On an activity that button is \"Choose from this trip or the album\": it starts with the photos already on the trip, and \"From the whole album\" looks further.")

            SectionTitle("Show photos on the TV")
            Text("Under More, choose \"Show on TV\", then the trip. The TV and this phone must be on the same Wi-Fi. This phone becomes the remote control.")

            SectionTitle("Everything else")
            Text("The album's guide explains every part of the album in more detail. It opens in this phone's browser.")
            OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { open(Intent(Intent.ACTION_VIEW, Uri.parse(HelpLinks.guide(baseUrl)))) }) {
                Text("Open the album's guide")
            }
        }
    }
}
