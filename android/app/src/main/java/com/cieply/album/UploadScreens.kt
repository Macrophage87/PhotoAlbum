package com.cieply.album

import android.content.ActivityNotFoundException
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/*
 * The parts of adding photos that more than one screen shows: what to do when Android has refused the photos, why
 * what is waiting is waiting, where what was added went, and asking the album how the files it took have turned out.
 */

object UploadCheck {
    /**
     * Asks the album how the files it took from this phone are now, and writes it on their lines: where each went,
     * whether the album could read it, and whether it has been taken out since (UploadQueue.noteAlbum). Blocking.
     */
    fun check(context: Context, api: AlbumApi) {
        val queue = UploadQueue.get(context)
        // Every line is asked about, as many at a time as the album answers: one never asked would wait for ever.
        for (ids in UploadRules.statusBatches(queue.state.value.items)) {
            val answers = UploadRules.statuses(api.getJson("/api/photos/status?ids=" + ids.joinToString(",")))
            queue.noteAlbum(answers, ids.toSet())
        }
    }

    /** Whether any line is still waiting for the album to finish reading it, so a screen keeps asking. */
    fun unsettled(queue: QueueFile): Boolean =
        queue.items.any { (it.state == ItemState.SENT || it.state == ItemState.ALREADY) && it.photoId != null && !it.settled }
}

/**
 * Android said no to the photos, or stopped asking (after "Don't allow", tapping "Allow access" again does nothing):
 * the steps to allow it in the phone's settings, with the button that opens them. `onBack` is called on coming back
 * from there, so the screen looks again.
 */
@Composable
internal fun AccessSteps(what: String, onBack: () -> Unit) {
    val context = LocalContext.current
    val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { onBack() }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("If tapping the button above does nothing, Android has stopped asking. To allow it yourself:", style = MaterialTheme.typography.bodyMedium)
        Text("1. Tap \"Open the app's settings\" below.\n2. Tap Permissions, then $what.\n3. Choose \"Allow all\", then come back here.", style = MaterialTheme.typography.bodyMedium)
        OutlinedButton(
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                try {
                    settings.launch(Battery.appPage(context))
                } catch (e: ActivityNotFoundException) {
                    // A phone without that page: the steps above still say where to go.
                }
            },
        ) { Text("Open the app's settings") }
    }
}

/**
 * Why what is waiting has not gone yet, and what to do about it, looked at every couple of seconds: the phone's
 * connection comes and goes while the screen is open. `onTryNow` starts the sender at once.
 */
@Composable
internal fun WaitingNote(queue: QueueFile, onTryNow: () -> Unit) {
    val context = LocalContext.current
    var connection by remember { mutableStateOf(UploadWorker.connection(context)) }
    var trouble by remember { mutableStateOf(UploadWorker.trouble(context)) }
    var full by remember { mutableStateOf(UploadWorker.full(context)) }
    LaunchedEffect(Unit) {
        while (true) {
            connection = withContext(Dispatchers.IO) { UploadWorker.connection(context) }
            trouble = UploadWorker.trouble(context)
            full = UploadWorker.full(context)
            delay(2000)
        }
    }
    val update by AlbumApi.updateNeeded.collectAsState()
    val reason = UploadRules.waitReason(
        waitingChosen = queue.items.count { it.state == ItemState.WAITING && !it.auto },
        waitingAuto = queue.items.count { it.state == ItemState.WAITING && it.auto },
        sending = queue.items.any { it.state == ItemState.SENDING },
        online = connection.first,
        metered = connection.second,
        wifiOnly = Settings.wifiOnly(context),
        autoMobileData = AutoUpload.mobileData(context),
        trouble = trouble,
        updateNeeded = update,
        full = full,
    )
    val words = UploadRules.waitWords(reason, AlbumAdmin.called()) ?: return
    when (reason) {
        WaitReason.IN_TURN, WaitReason.STARTING -> Hint(words)
        else -> Problem(words)
    }
    if (reason == WaitReason.STARTING || reason == WaitReason.ALBUM_TROUBLE) {
        OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = onTryNow) { Text("Try now") }
    }
}

/**
 * Where what was added went, once the album has read it: each trip with how many, and the way to see them in the
 * app. What matched no trip is said too, with the way to put it on one.
 */
@Composable
internal fun WhereTheyWent(queue: QueueFile, onOpenTrip: (Show) -> Unit, onUnassigned: () -> Unit) {
    val placed = queue.items.filter { (it.state == ItemState.SENT || it.state == ItemState.ALREADY) && it.settled }
    if (placed.isEmpty()) return
    val byTrip = placed.filter { it.placedSlug != null }.groupBy { it.placedSlug!! }
    val loose = placed.count { it.placedSlug == null }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        SectionTitle("Where they went")
        for ((slug, ofTrip) in byTrip) {
            val title = ofTrip.first().placedIn ?: "a trip"
            Line(
                "On the trip $title",
                (if (ofTrip.size == 1) "1 photo or video" else "${ofTrip.size} photos and videos") + ". Tap to see them.",
                icon = AlbumIcons.Albums,
            ) { onOpenTrip(Show("trip", slug, title, "", ofTrip.size, id = ofTrip.firstNotNullOfOrNull { it.placedTripId } ?: "")) }
        }
        if (loose > 0) {
            Line(
                "Not on a trip yet",
                (if (loose == 1) "1 photo or video matched" else "$loose photos and videos matched") + " no trip by its date. Tap to see them and put them on a trip.",
                icon = AlbumIcons.Inbox,
                onClick = onUnassigned,
            )
        }
    }
}

/** Asked before anything is taken off the list: `consequence` says what happens, `action` and `keep` are the two answers. */
@Composable
internal fun ConfirmDrop(title: String, consequence: String, action: String, onConfirm: () -> Unit, onDismiss: () -> Unit, keep: String = "Keep them") {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(consequence) },
        confirmButton = { Button(onClick = { onConfirm(); onDismiss() }) { Text(action) } },
        dismissButton = { OutlinedButton(onClick = onDismiss) { Text(keep) } },
    )
}

/**
 * A photo the phone believes is in the album, tapped: if it was taken out of the album since, it can be chosen again.
 * The album still recognises one it has, so saying yes by mistake never makes a second copy.
 */
@Composable
internal fun AddAgainDialog(onAgain: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Already in the album") },
        text = { Text("This one was added from this phone before. If it has been taken out of the album since, you can add it again. If the album still has it, nothing is added twice.") },
        confirmButton = { Button(onClick = { onAgain(); onDismiss() }) { Text("Choose it again") } },
        dismissButton = { OutlinedButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
