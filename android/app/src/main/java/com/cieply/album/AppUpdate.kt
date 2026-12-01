package com.cieply.album

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

/*
 * The album has said this app is too old for it (HTTP 426, see AlbumApi.updateNeeded): the album has changed in a way
 * this version cannot follow. Rather than errors on every screen, the app says so once, plainly, with the button that
 * opens the app's page on Google Play. Nothing on the phone is lost: what was waiting to be added goes once it is updated.
 */

/** The app's page on Google Play. A test build (".debug") is the same app there. */
private fun playPage(packageName: String, web: Boolean): Uri {
    val id = packageName.removeSuffix(".debug")
    return Uri.parse(if (web) "https://play.google.com/store/apps/details?id=$id" else "market://details?id=$id")
}

@Composable
internal fun UpdateScreen() {
    val context = LocalContext.current
    var noStore by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Heading("Update the app")
        Text("The family album has changed, and this version of the app no longer works with it.")
        Text("Update Family Album from the Play Store, then open it again. Your photos and anything waiting to be added stay on this phone.")
        Button(
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                noStore = false
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, playPage(context.packageName, web = false)))
                } catch (e: Exception) {
                    // No Play Store app: its website does the same.
                    try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, playPage(context.packageName, web = true)))
                    } catch (e: Exception) {
                        noStore = true
                    }
                }
            },
        ) { Text("Update the app") }
        if (noStore) Problem("This phone could not open the Play Store. Open the Play Store app yourself, search for Family Album, and tap Update.")
        Hint("If the Play Store says there is no update yet, wait a little and try again: it can take a day to reach every phone.")
    }
}
