package com.cieply.album

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/*
 * Sharing, as the website does it and as a phone does it: who can see a trip, a collection or an activity, and its
 * link for people without an account; and sending photos and clips on to another app (Messages, WhatsApp, email)
 * through Android's share sheet.
 */

/** The most sent on at once: a share sheet handed hundreds of files tends to give up. */
const val MOST_TO_SEND = 50

/** Gets photos and clips ready to hand to another app, and hands them over. */
object Outgoing {
    private fun folder(context: Context): File = File(context.cacheDir, "outgoing").apply { mkdirs() }

    /**
     * Each photo is fetched as the album gives it to anybody outside the family (no location, no camera details) and
     * written as a JPEG, which every app takes; each clip is its playable copy; a YouTube video is its link.
     * `progress` is told how many are ready. Blocks: call off the main thread.
     */
    fun prepare(context: Context, api: AlbumApi, items: List<AlbumItem>, title: String?, progress: (Int) -> Unit): Intent? {
        val dir = folder(context)
        // What was sent last time has been handed over; nothing else keeps it.
        dir.listFiles()?.forEach { it.delete() }
        val files = ArrayList<Uri>()
        val links = ArrayList<String>()
        var photos = 0
        var clips = 0
        items.take(MOST_TO_SEND).forEachIndexed { index, item ->
            when {
                item.youtubeId != null -> links.add("https://youtu.be/${item.youtubeId}")
                item.clip != null -> {
                    val file = File(dir, Helpers.outgoingName(title, index, "mp4"))
                    api.download(item.clip, file)
                    files.add(uriOf(context, file))
                    clips++
                }
                else -> {
                    val file = File(dir, Helpers.outgoingName(title, index, "jpg"))
                    writeJpeg(api.bytes(item.send ?: item.medium), file)
                    files.add(uriOf(context, file))
                    photos++
                }
            }
            progress(index + 1)
        }
        if (files.isEmpty() && links.isEmpty()) return null
        val type = when {
            files.isEmpty() -> "text/plain"
            clips == 0 -> "image/jpeg"
            photos == 0 -> "video/mp4"
            else -> "*/*"
        }
        val send = Intent(if (files.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).setType(type)
        when (files.size) {
            0 -> {}
            1 -> send.putExtra(Intent.EXTRA_STREAM, files[0])
            else -> send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, files)
        }
        if (links.isNotEmpty()) send.putExtra(Intent.EXTRA_TEXT, links.joinToString("\n"))
        if (files.isNotEmpty()) {
            // The app it goes to may read these files, and nothing else of this one.
            val clip = ClipData.newRawUri(null, files[0])
            for (uri in files.drop(1)) clip.addItem(ClipData.Item(uri))
            send.clipData = clip
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return Intent.createChooser(send, if (items.size == 1) "Send this to…" else "Send these to…")
    }

    private fun uriOf(context: Context, file: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)

    /** Read small enough to hold, made no bigger than [Helpers.SEND_EDGE], and written as a JPEG with nothing else in it. */
    private fun writeJpeg(bytes: ByteArray, file: File) {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val options = BitmapFactory.Options().apply { inSampleSize = Helpers.sampleSize(bounds.outWidth, bounds.outHeight) }
        var bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: throw AlbumException("That picture could not be read.")
        val long = maxOf(bitmap.width, bitmap.height)
        if (long > Helpers.SEND_EDGE) {
            val scale = Helpers.SEND_EDGE.toDouble() / long
            val smaller = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt(), (bitmap.height * scale).toInt(), true)
            bitmap.recycle()
            bitmap = smaller
        }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
        bitmap.recycle()
    }

    /** Hands a link to another app: the title, then the link. */
    fun link(context: Context, title: String, link: String) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, Helpers.linkMessage(title, link))
            .putExtra(Intent.EXTRA_SUBJECT, title)
        start(context, Intent.createChooser(send, "Send the link to…"))
    }

    fun copy(context: Context, link: String) {
        (context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager)?.setPrimaryClip(ClipData.newPlainText("Album link", link))
    }

    fun start(context: Context, intent: Intent) {
        try {
            context.startActivity(intent)
        } catch (e: Exception) {
            // Nothing on the phone can take it: there is nothing more to do.
        }
    }
}

/**
 * Gets what was chosen ready and opens the share sheet with it, saying how far it has got. Closes itself once the
 * share sheet is open, or when the member cancels.
 */
@Composable
internal fun SendDialog(api: AlbumApi, items: List<AlbumItem>, title: String?, onClose: () -> Unit) {
    val context = LocalContext.current
    var ready by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    val count = minOf(items.size, MOST_TO_SEND)
    LaunchedEffect(items) {
        val intent = try {
            withContext(Dispatchers.IO) { Outgoing.prepare(context, api, items, title) { n -> ready = n } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = if (e is AlbumException) e.message else "Could not get them from the album: ${e.message ?: e.javaClass.simpleName}"
            return@LaunchedEffect
        }
        if (intent != null) Outgoing.start(context, intent)
        onClose()
    }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(if (count == 1) "Sending one" else "Sending $count") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (problem == null) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        CircularProgressIndicator()
                        Text(if (count == 1) "Getting it ready…" else "Getting them ready: $ready of $count")
                    }
                    Text("Photos go without their location or camera details, as the album gives them to anyone outside the family.", style = MaterialTheme.typography.bodySmall)
                    if (items.size > MOST_TO_SEND) Text("Only the first $MOST_TO_SEND are sent at once.", style = MaterialTheme.typography.bodySmall)
                }
                problem?.let { Text(it, color = Rust) }
            }
        },
        confirmButton = { OutlinedButton(onClick = onClose) { Text(if (problem == null) "Cancel" else "Close") } },
    )
}

/**
 * Who can see a trip, a collection or one activity, and its link: the website's settings, on the phone. Whoever made
 * it (or an admin) can change who can see it; anyone can send the link once there is one. A trip's own activities
 * are offered too, as each can be shared by link without the rest of the trip.
 */
@Composable
internal fun ShareDialog(api: AlbumApi, kind: String, slug: String, activityId: String? = null, outings: List<Outing> = emptyList(), onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var sharing by remember { mutableStateOf<Sharing?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf<ShareChoice?>(null) }
    var replacing by remember { mutableStateOf(false) }
    var outing by remember { mutableStateOf<Outing?>(null) }

    LaunchedEffect(kind, slug, activityId) {
        sharing = try {
            withContext(Dispatchers.IO) { api.sharing(kind, slug, activityId) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = if (e is AlbumException) e.message else "Could not reach the album: ${e.message ?: e.javaClass.simpleName}"
            null
        }
    }

    val picked = outing
    if (picked != null) return ShareDialog(api, "activity", slug, picked.id, onClose = { outing = null })

    fun change(visibility: String?, newLink: Boolean) {
        scope.launch {
            busy = true
            try {
                sharing = withContext(Dispatchers.IO) { api.changeSharing(kind, slug, activityId, visibility, newLink) }
                said = if (newLink) "Made a new link. The old one no longer opens anything." else "Saved."
                problem = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                problem = if (e is AlbumException) e.message else "Could not reach the album: ${e.message ?: e.javaClass.simpleName}"
            }
            busy = false
        }
    }

    val what = when (kind) {
        "trip" -> "trip"
        "collection" -> "collection"
        else -> "activity"
    }
    val now = sharing
    confirming?.let { choice ->
        return AlertDialog(
            onDismissRequest = { confirming = null },
            title = { Text("Make this ${choice.label.lowercase()}?") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(choice.help)
                    for (line in choice.warnings) Text(line, color = Rust)
                }
            },
            confirmButton = { Button(onClick = { confirming = null; change(choice.value, false) }) { Text("Yes, change it") } },
            dismissButton = { OutlinedButton(onClick = { confirming = null }) { Text("Cancel") } },
        )
    }
    if (replacing) {
        return AlertDialog(
            onDismissRequest = { replacing = false },
            title = { Text("Make a new link?") },
            text = { Text("The link people have been sent stops working at once. Only those you send the new one to can open the $what.") },
            confirmButton = { Button(onClick = { replacing = false; change(null, true) }) { Text("Make a new link") } },
            dismissButton = { OutlinedButton(onClick = { replacing = false }) { Text("Cancel") } },
        )
    }

    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(now?.title?.let { "Share $it" } ?: "Share") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (now == null && problem == null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator()
                    Text("Asking the album…")
                }
                if (now != null) {
                    Text("Who can see this $what", fontWeight = FontWeight.Bold)
                    if (now.canChange) {
                        for (choice in now.choices) {
                            Line(choice.label, choice.help, chosen = choice.value == now.visibility) {
                                if (!busy && choice.value != now.visibility) {
                                    // Narrowing opens nothing up, so it needs no second look; widening does.
                                    if (choice.value == "PRIVATE") change(choice.value, false) else confirming = choice
                                }
                            }
                        }
                    } else {
                        Text(Helpers.visibilityLabel(now.visibility))
                        Text("Only whoever made this $what, or an admin, can change who sees it.", style = MaterialTheme.typography.bodySmall)
                    }
                    for (line in now.stillExposed) Text(line, color = Rust, style = MaterialTheme.typography.bodySmall)
                    val link = now.link
                    if (link != null) {
                        Text("Link", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
                        Text(link, style = MaterialTheme.typography.bodySmall)
                        Button(modifier = Modifier.fillMaxWidth(), onClick = { Outgoing.link(context, now.title, link) }) { Text("Send the link") }
                        OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { Outgoing.copy(context, link); said = "Copied the link." }) { Text("Copy the link") }
                        if (now.canChange && now.visibility == "LINK") {
                            OutlinedButton(modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = { replacing = true }) { Text("Make a new link") }
                        }
                        Text(
                            "Wherever the link is posted, it shows the title and cover photo, and anyone who sees it can open the $what. A private group or a message is best.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    } else if (now.canChange) {
                        Text("Choose \"Anyone with the link\" to get a link for relatives without an account.", style = MaterialTheme.typography.bodySmall)
                    }
                    if (kind == "trip" && outings.isNotEmpty()) {
                        Text("Or share one activity", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
                        Text("Its own link opens its photos and track and nothing else of the trip.", style = MaterialTheme.typography.bodySmall)
                        for (o in outings) Line(o.title, o.label) { outing = o }
                    }
                }
                said?.let { Text(it, color = Good) }
                problem?.let { Text(it, color = Rust) }
            }
        },
        confirmButton = { Button(onClick = onClose) { Text("Done") } },
    )
}
