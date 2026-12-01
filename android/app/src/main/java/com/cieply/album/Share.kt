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
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.ui.draw.clip

/*
 * Sharing, as the website does it and as a phone does it: who can see a trip, a collection or an activity, and its
 * link for people without an account; and sending photos and videos on to another app (Messages, WhatsApp, email)
 * through Android's share sheet.
 */

/** The most sent on at once: a share sheet handed hundreds of files tends to give up. */
const val MOST_TO_SEND = 50

/** What was got ready: the share sheet to open (null when there is nothing to send), how many are in it, and how many photos could not be prepared. */
class Prepared(val intent: Intent?, val ready: Int, val failed: Int)

/** Gets photos and videos ready to hand to another app, and hands them over. */
object Outgoing {
    private fun root(context: Context): File = File(context.cacheDir, "outgoing")

    /** Deletes everything that was prepared for sending: the copies are only for the app they were handed to. */
    fun clear(context: Context) {
        try {
            root(context).deleteRecursively()
        } catch (e: Exception) {
            // Whatever could not be deleted is in the app's own cache, which the phone clears itself.
        }
    }

    /**
     * Each photo is fetched as the album gives it to anybody outside the family (no location, no camera details) and
     * written as a JPEG, which every app takes; each video is its playable copy; a YouTube video is its link.
     * `progress` is told how many are ready. Every send gets a folder of its own under a name nobody can guess, and
     * the folder is deleted again if the send is cancelled or fails. Call off the main thread.
     */
    suspend fun prepare(context: Context, api: AlbumApi, items: List<AlbumItem>, title: String?, progress: (Int) -> Unit): Prepared {
        // What was sent last time has been handed over; nothing else keeps it.
        clear(context)
        val dir = File(root(context), UUID.randomUUID().toString())
        if (!dir.mkdirs()) throw AlbumException("The phone could not make room to get them ready.")
        val files = ArrayList<Uri>()
        val links = ArrayList<String>()
        var photos = 0
        var clips = 0
        var failed = 0
        try {
            for ((index, item) in items.take(MOST_TO_SEND).withIndex()) {
                // Cancelled between two of them: stop here rather than fetch the rest.
                currentCoroutineContext().ensureActive()
                val clip = item.clip
                when {
                    item.youtubeId != null -> links.add("https://youtu.be/${item.youtubeId}")
                    clip != null -> {
                        val file = File(dir, Helpers.outgoingName(title, index, "mp4"))
                        val got = try {
                            // Interruptible, so that Cancel stops a long download too.
                            runInterruptible { api.download(clip, file) }
                            true
                        } catch (e: AlbumException) {
                            if (!goneOrRefused(e)) throw e
                            false
                        }
                        if (got) {
                            files.add(uriOf(context, file))
                            clips++
                        } else {
                            file.delete()
                            failed++
                        }
                    }
                    else -> {
                        val file = File(dir, Helpers.outgoingName(title, index, "jpg"))
                        // Fetched to a file and read from there, so the download is never held in memory beside the picture.
                        val fetched = File(dir, "fetched-$index.tmp")
                        val written = try {
                            runInterruptible { api.download(item.send ?: item.medium, fetched) }
                            writeJpeg(fetched, file)
                        } catch (e: OutOfMemoryError) {
                            // Too big for this phone to hold: leave this one out and carry on with the rest.
                            false
                        } catch (e: AlbumException) {
                            if (!goneOrRefused(e)) throw e
                            false
                        } finally {
                            fetched.delete()
                        }
                        if (written) {
                            files.add(uriOf(context, file))
                            photos++
                        } else {
                            file.delete()
                            failed++
                        }
                    }
                }
                progress(index + 1)
            }
        } catch (e: Throwable) {
            dir.deleteRecursively()
            // A download stopped by Cancel fails like any other; say it was cancelled, not that the album failed.
            currentCoroutineContext().ensureActive()
            throw e
        }
        if (files.isEmpty() && links.isEmpty()) {
            dir.deleteRecursively()
            return Prepared(null, 0, failed)
        }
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
        val ready = files.size + links.size
        return Prepared(Intent.createChooser(send, if (ready == 1) "Send this to…" else "Send these to…"), ready, failed)
    }

    /**
     * The album said this one is no longer there (404) or may not be had (403), as when it went to the trash while
     * the page was open. It is left out and counted, and the rest are still sent.
     */
    private fun goneOrRefused(e: AlbumException): Boolean = e.status == 404 || e.status == 403

    private fun uriOf(context: Context, file: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)

    /**
     * Read from the file small enough to hold, made no bigger than [Helpers.SEND_EDGE], and written as a JPEG with
     * nothing else in it. False when the file is not a picture this phone can read.
     */
    private fun writeJpeg(from: File, to: File): Boolean {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(from.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
        val options = BitmapFactory.Options().apply { inSampleSize = Helpers.sampleSize(bounds.outWidth, bounds.outHeight) }
        var bitmap = BitmapFactory.decodeFile(from.path, options) ?: return false
        try {
            val long = maxOf(bitmap.width, bitmap.height)
            if (long > Helpers.SEND_EDGE) {
                val scale = Helpers.SEND_EDGE.toDouble() / long
                val smaller = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt().coerceAtLeast(1), (bitmap.height * scale).toInt().coerceAtLeast(1), true)
                if (smaller !== bitmap) bitmap.recycle()
                bitmap = smaller
            }
            to.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
        } finally {
            bitmap.recycle()
        }
        return true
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
 * share sheet is open, or when the member cancels. When some photos could not be prepared it says how many, and
 * offers to send the others. `onClose` is told whether anything was handed to the share sheet, so that what was
 * chosen is kept when it was not.
 */
@Composable
internal fun SendDialog(api: AlbumApi, items: List<AlbumItem>, title: String?, onClose: (handedOver: Boolean) -> Unit) {
    val context = LocalContext.current
    var ready by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    // Set only when some could not be prepared, so the member is told before anything is sent.
    var partly by remember { mutableStateOf<Prepared?>(null) }
    val count = minOf(items.size, MOST_TO_SEND)
    LaunchedEffect(items, again) {
        problem = null
        ready = 0
        val made = try {
            withContext(Dispatchers.IO) { Outgoing.prepare(context, api, items, title) { n -> ready = n } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
            return@LaunchedEffect
        }
        if (made.failed > 0) {
            partly = made
        } else {
            made.intent?.let { Outgoing.start(context, it) }
            onClose(made.intent != null)
        }
    }
    val left = partly
    AlertDialog(
        // A stray tap outside does not stop it; Cancel and the back button do, and what was chosen is kept.
        onDismissRequest = { onClose(false) },
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("Send to another app") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val failed = problem
                when {
                    left != null -> {
                        Text(
                            (if (left.failed == 1) "Could not get 1 ready. It may be too large for this phone, or no longer in the album." else "Could not get ${left.failed} ready. They may be too large for this phone, or no longer in the album.") +
                                when (left.ready) {
                                    0 -> ""
                                    1 -> " The other one is ready to send."
                                    else -> " The other ${left.ready} are ready to send."
                                },
                            color = Rust,
                            modifier = Modifier.announced(),
                        )
                    }
                    failed != null -> TryAgain(failed) { again++ }
                    else -> {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator()
                            Text(if (count == 1) "Getting it ready…" else "Getting them ready: $ready of $count")
                        }
                        Hint("Photos go without their location or camera details, as the album gives them to anyone outside the family.")
                        if (items.size > MOST_TO_SEND) Hint("Only the first $MOST_TO_SEND are sent. $MOST_TO_SEND at a time is the most another app will take.")
                    }
                }
            }
        },
        confirmButton = {
            val intent = left?.intent
            if (left != null && intent != null) {
                Button(onClick = { Outgoing.start(context, intent); onClose(true) }) { Text(if (left.ready == 1) "Send the other one" else "Send the other ${left.ready}") }
            } else {
                OutlinedButton(onClick = { onClose(false) }) { Text(if (problem == null && left == null) "Cancel" else "Close") }
            }
        },
        dismissButton = {
            if (left?.intent != null) OutlinedButton(onClick = { Outgoing.clear(context); onClose(false) }) { Text("Cancel") }
        },
    )
}

/**
 * Who can see a trip, a collection or one activity, and its link: the website's settings, on the phone. Whoever made
 * it (or an admin) can change who can see it; anyone can send the link once there is one. A trip's own activities
 * are offered too, as each can be shared by link without the rest of the trip. `onSendPhotos`, when given, offers
 * first the thing most people tapping Share want, whoever made the trip: sending some of its photos by message.
 */
@Composable
internal fun ShareDialog(api: AlbumApi, kind: String, slug: String, activityId: String? = null, outings: List<Outing> = emptyList(), onSendPhotos: (() -> Unit)? = null, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var sharing by remember { mutableStateOf<Sharing?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf<ShareChoice?>(null) }
    var replacing by remember { mutableStateOf(false) }
    var outing by remember { mutableStateOf<Outing?>(null) }
    // What went wrong fetching it in the first place, which "Try again" asks for once more.
    var loadProblem by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }

    LaunchedEffect(kind, slug, activityId, again) {
        loadProblem = null
        try {
            sharing = withContext(Dispatchers.IO) { api.sharing(kind, slug, activityId) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            loadProblem = reachProblem(e)
        }
    }

    val picked = outing
    if (picked != null) return ShareDialog(api, "activity", slug, picked.id, onClose = { outing = null })

    fun change(visibility: String?, newLink: Boolean) {
        if (busy) return
        busy = true
        said = null
        problem = null
        scope.launch {
            try {
                sharing = withContext(Dispatchers.IO) { api.changeSharing(kind, slug, activityId, visibility, newLink) }
                said = if (newLink) "Made a new link. The old one no longer opens anything." else "Saved."
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The album may have made the change even though its answer never came: ask how things stand now,
                // so what is shown is who can really see it.
                try {
                    sharing = withContext(Dispatchers.IO) { api.sharing(kind, slug, activityId) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (ignored: Exception) {
                    // Still out of reach: what was shown before stays, and the problem below says so.
                }
                problem = reachProblem(e)
            } finally {
                busy = false
            }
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
            title = {
                Text(
                    when (choice.value) {
                        "PUBLIC" -> "Make this $what public?"
                        "LINK" -> "Let anyone with the link see this $what?"
                        "PRIVATE" -> "Show this $what to the family only?"
                        else -> "Change who can see this $what?"
                    },
                )
            },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(choice.help)
                    for (line in choice.warnings) Problem(line)
                    if (choice.value == "PRIVATE" && now?.visibility == "LINK" && now?.link != null) {
                        Problem("The link people have been sent stops working at once and cannot be brought back. Choosing \"Anyone with the link\" later makes a new link.")
                    }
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
            // What was just done, or what went wrong, stays in view under the list however far the list is scrolled.
            Column(Modifier.heightIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
              Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (onSendPhotos != null) {
                    // Works for everyone in the family, whoever made the trip and whoever may see it.
                    Line("Send some photos", "Choose photos here and send them by Messages, WhatsApp or email, to anyone you like.", icon = AlbumIcons.Send) { onSendPhotos() }
                }
                val failed = loadProblem
                if (now == null && failed == null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator()
                    Text("Asking the album…")
                }
                if (now == null && failed != null) TryAgain(failed) { again++ }
                if (now != null) {
                    Text("Who can see this $what", fontWeight = FontWeight.Bold)
                    if (now.canChange) {
                        for (choice in now.choices) {
                            Line(choice.label, choice.help, chosen = choice.value == now.visibility) {
                                if (!busy && choice.value != now.visibility) {
                                    // Narrowing opens nothing up, so it needs no second look unless it ends a link
                                    // people have been sent, which cannot be brought back; widening always does.
                                    if (choice.value == "PRIVATE" && now.link == null) change(choice.value, false) else confirming = choice
                                }
                            }
                        }
                    } else {
                        Text(Helpers.visibilityLabel(now.visibility))
                        Hint("Only whoever made this $what, or ${AlbumAdmin.called("an admin")}, can change who sees it." + if (onSendPhotos != null && now.link == null) " To show some photos to somebody else, use Send some photos above." else "")
                    }
                    for (line in now.stillExposed) Text(line, color = Rust, style = MaterialTheme.typography.bodySmall)
                    val link = now.link
                    if (link != null) {
                        Text("Link", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
                        Hint(link)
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
                        Hint("Choose \"Anyone with the link\" to get a link for relatives without an account.")
                    }
                    if (kind == "trip" && outings.isNotEmpty()) {
                        Text("Or share one activity", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
                        Hint("Its own link opens its photos and route and nothing else of the trip.")
                        for (o in outings) Line(o.title, o.label) { outing = o }
                    }
                }
              }
              said?.let { Said(it) }
              problem?.let { Problem(it) }
            }
        },
        confirmButton = { Button(onClick = onClose) { Text("Done") } },
    )
}
