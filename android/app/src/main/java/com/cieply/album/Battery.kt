package com.cieply.album

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/*
 * Android's battery saving can pause the app in the background: adding photos then stops until the app is opened again,
 * and a slideshow on the television can stop with the phone's screen. Samsung's Galaxy phones add their own
 * "sleeping apps" on top. The app cannot change any of this itself; it can say so plainly and open the right page.
 * It never asks Android's "stop optimising this app?" question directly, which Google Play allows only to a few
 * kinds of app: it opens the settings pages, where the member decides.
 */

object Battery {
    /** Whether Android has been told to leave the app alone. When it cannot say, the note is shown to be safe. */
    fun unrestricted(context: Context): Boolean = try {
        context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
    } catch (e: Exception) {
        false
    }

    val samsung: Boolean get() = Build.MANUFACTURER.equals("samsung", ignoreCase = true)

    /** The app's own page in Android's settings: on a Galaxy, Battery there is where "Unrestricted" is chosen. */
    fun appPage(context: Context): Intent =
        Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))

    /** Android's list of apps and whether each one's battery is optimised. */
    fun optimisationList(): Intent = Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
}

/** A plain note, while Android may pause the app to save battery, with the way to stop it. */
@Composable
internal fun BatteryNote() {
    val context = LocalContext.current
    // Read again on coming back from the settings page, so the note goes once it is dealt with.
    var back by remember { mutableIntStateOf(0) }
    val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { back++ }
    val unrestricted = remember(back) { Battery.unrestricted(context) }
    val open = { intent: Intent ->
        try {
            settings.launch(intent)
        } catch (e: ActivityNotFoundException) {
            // A phone without that page: the other button is still there.
        }
    }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Battery saving", fontWeight = FontWeight.Bold)
            if (unrestricted) {
                Text("Android is letting this app run in the background, so adding photos and slideshows on the television carry on with the screen off.", color = Good)
            } else {
                Text("To save battery, Android may pause this app in the background. Photos then wait to be added to the album until you open the app, and a slideshow on the television may stop when the phone's screen goes off.")
                Text("To stop that, let the app use the battery without limits.")
            }
            if (Battery.samsung) {
                Text("On a Samsung Galaxy phone:", fontWeight = FontWeight.Bold)
                Text(
                    "1. Tap \"Open this app's settings\" below, then Battery, and choose Unrestricted.\n" +
                        "2. In the phone's Settings, open Battery (on some Galaxy phones, Device care and then Battery), then Background usage limits. Make sure Family Album is not under Sleeping apps or Deep sleeping apps. You can also add it to Never sleeping apps.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (!unrestricted || Battery.samsung) {
                OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { open(Battery.appPage(context)) }) { Text("Open this app's settings") }
            }
            if (!unrestricted) {
                OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { open(Battery.optimisationList()) }) { Text("Open Android's battery list") }
                Text("In that list, choose All apps, find Family Album and choose Don't optimize.", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}
