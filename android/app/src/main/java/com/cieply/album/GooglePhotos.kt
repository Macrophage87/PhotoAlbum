package com.cieply.album

import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/*
 * Adding from Google Photos, also what is kept only in the cloud and no longer on the phone. Google's own ways in
 * for an app (the Library API, and the Picker API) no longer hand over a member's whole library or the place a photo
 * was taken, so this goes through Android's own photo picker: it shows Google Photos (its photos, albums and search)
 * beside the phone's, and since the August 2026 update to Android it can hand over where a photo was taken too, if
 * the member says yes when it asks. What it hands over is read through its own address, which stays readable after
 * the app is closed, so the files can go in the background with the rest.
 */

/** One photo or video chosen in the picker, looked over: what the queue needs, and where it was taken if that came too. */
data class Picked(val item: GridItem, val place: LatLng?)

object CloudPick {
    /**
     * The extra that asks the picker to offer to keep where each photo was taken
     * (MediaStore.EXTRA_REQUEST_LOCATION_METADATA_ACCESS). Read from the phone's own Android where it has it; the
     * phone ignores it where it does not.
     */
    private val locationExtra: String by lazy {
        try {
            MediaStore::class.java.getField("EXTRA_REQUEST_LOCATION_METADATA_ACCESS").get(null) as String
        } catch (e: Exception) {
            "android.provider.extra.REQUEST_LOCATION_METADATA_ACCESS"
        }
    }

    /** Android's photo picker, choosing many, asking to keep where each was taken. */
    class Contract : ActivityResultContracts.PickMultipleVisualMedia() {
        override fun createIntent(context: Context, input: PickVisualMediaRequest): Intent =
            super.createIntent(context, input).putExtra(locationExtra, true)
    }

    /** What the picker is opened with: photos and videos both. */
    val request: PickVisualMediaRequest get() = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)

    /** Keeps the right to read a chosen file after the app is closed, so it can be sent in the background. */
    fun hold(context: Context, uri: Uri) {
        try {
            context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (e: Exception) {
            // Not offered for this one (an older phone's file chooser, say): it can still be read while the app is open.
        }
    }

    /** Lets go of that right once the album has the file: Android allows an app only so many. */
    fun letGo(context: Context, uri: Uri) {
        try {
            context.contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (e: Exception) {
            // Never held, or already let go.
        }
    }

    /**
     * The address to read a chosen file through: the original where Android hands it over (it keeps the place on
     * phones that allow it), otherwise the picker's own copy. Null when it cannot be read at all. Blocking: a photo
     * kept only in the cloud is fetched by the picker when it is opened.
     */
    fun readable(context: Context, uri: Uri): Uri? {
        val resolver = context.contentResolver
        try {
            val original = MediaStore.setRequireOriginal(uri)
            resolver.openInputStream(original)?.close() ?: throw java.io.IOException()
            return original
        } catch (e: Exception) {
            // Refused (as the picker usually does) or not a library address: the copy is read instead.
        }
        return try {
            resolver.openInputStream(uri)?.close() ?: return null
            uri
        } catch (e: Exception) {
            null
        }
    }

    /** Whether a photo, read through this address, still has the place it was taken. Blocking. */
    fun hasPlace(context: Context, uri: Uri): Boolean = try {
        Media.open(context, uri).use { ExifInterface(it).latLong != null }
    } catch (e: Exception) {
        // Not known, so nothing is claimed about it.
        true
    }

    /** Looks over one chosen file: its name, size, when it was taken and where. Null when it cannot be read. Blocking. */
    fun look(context: Context, uri: Uri): Picked? {
        val resolver = context.contentResolver
        var name: String? = null
        var bytes: Long? = null
        var takenMs: Long? = null
        var modifiedSeconds: Long? = null
        var mime: String? = null
        try {
            resolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    fun text(column: String) = cursor.getColumnIndex(column).takeIf { it >= 0 && !cursor.isNull(it) }?.let { cursor.getString(it) }
                    fun number(column: String) = cursor.getColumnIndex(column).takeIf { it >= 0 && !cursor.isNull(it) }?.let { cursor.getLong(it) }
                    name = text(OpenableColumns.DISPLAY_NAME)
                    bytes = number(OpenableColumns.SIZE)?.takeIf { it > 0 }
                    takenMs = number(MediaStore.MediaColumns.DATE_TAKEN)?.takeIf { it > 0 }
                    modifiedSeconds = number(MediaStore.MediaColumns.DATE_MODIFIED)?.takeIf { it > 0 }
                    mime = text(MediaStore.MediaColumns.MIME_TYPE)
                }
            }
        } catch (e: Exception) {
            // Some pickers answer few questions: what is missing is read from the file below, or made up.
        }
        if (mime == null) mime = resolver.getType(uri)
        val video = mime?.startsWith("video/") == true
        if (!video && mime?.startsWith("image/") != true) return null
        val readUri = readable(context, uri) ?: return null

        var place: LatLng? = null
        try {
            if (video) {
                val retriever = MediaMetadataRetriever()
                try {
                    retriever.setDataSource(context, readUri)
                    place = Helpers.parseIso6709(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION))
                } finally {
                    retriever.release()
                }
            } else {
                Media.open(context, readUri).use { input ->
                    val exif = ExifInterface(input)
                    exif.latLong?.takeIf { !(it[0] == 0.0 && it[1] == 0.0) }?.let { place = LatLng(it[0], it[1]) }
                    if (takenMs == null) takenMs = exif.dateTimeOriginal ?: exif.dateTime
                }
            }
        } catch (e: Exception) {
            // Unreadable details: sent without a place found, as the album would find too.
        }
        val taken = takenMs ?: modifiedSeconds?.times(1000) ?: System.currentTimeMillis()
        val fileName = name ?: "google-photos-${taken}.${if (video) "mp4" else "jpg"}"
        // Kept by the picker's address, not the original's: the address the worker is given back is the picker's.
        val item = GridItem(uri = uri, video = video, name = fileName, bytes = bytes, modifiedSeconds = modifiedSeconds ?: (taken / 1000), takenMs = taken)
        return Picked(item, place)
    }
}

/**
 * What was chosen in the picker, looked over before it goes: each with whether its place came too, where they will
 * go, and the button that adds them. `onQueued` is called once they are on the list to send.
 */
@Composable
internal fun FromGooglePhotosPage(api: AlbumApi, uris: List<Uri>, filing: Filing, onFiling: (Filing) -> Unit, onBack: () -> Unit, onQueued: (Filing) -> Unit) {
    val context = LocalContext.current
    val queue by UploadQueue.get(context).state.collectAsState()
    // Leaving without adding lets go of what was chosen, except what an earlier choice still has waiting to go.
    val leave: () -> Unit = {
        val kept = queue.items.map { it.uri }.toSet()
        uris.filter { it.toString() !in kept }.forEach { CloudPick.letGo(context, it) }
        onBack()
    }
    BackHandler(onBack = leave)
    var looked by remember { mutableIntStateOf(0) }
    val found by produceState<List<Picked>?>(initialValue = null, uris) {
        value = withContext(Dispatchers.IO) {
            uris.mapNotNull { uri ->
                CloudPick.hold(context, uri)
                CloudPick.look(context, uri).also { looked++ }
            }.distinctBy { it.item.uri }
        }
    }
    var choosingWhere by remember { mutableStateOf(false) }
    var again by remember { mutableStateOf<GridItem?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    val shown = found ?: emptyList()
    val fresh = shown.filter { it.item.key !in queue.sent }
    if (choosingWhere) {
        FilingDialog(api, filing, byDate = true, span = Helpers.span(shown.map { it.item.takenMs }), onChange = onFiling, onClose = { choosingWhere = false })
    }
    again?.let { item -> AddAgainDialog(onAgain = { UploadQueue.get(context).forgetSent(item.key) }, onDismiss = { again = null }) }

    Page("From Google Photos", leave) {
        Column(Modifier.padding(horizontal = ScreenEdge), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val list = found
            if (list == null) {
                Progress("Getting them from Google Photos: $looked of ${uris.size}…")
            } else {
                val unreadable = uris.size - list.size
                if (unreadable > 0) {
                    Problem(
                        (if (unreadable == 1) "One of the ones you chose" else "$unreadable of the ones you chose") +
                            " could not be read, so it is left out. Check the phone is online and try choosing it again.",
                    )
                }
                val placeless = list.count { it.place == null }
                if (placeless > 0) {
                    Hint(
                        (if (placeless == list.size) {
                            if (placeless == 1) "This one came without the place it was taken." else "These came without the place they were taken."
                        } else {
                            (if (placeless == 1) "1 of these came" else "$placeless of these came") + " without a place, marked \"No place\"."
                        }) +
                            (if (placeless == 1) " It will still be added, and the album files it by its date." else " They will still be added, and the album files them by their dates.") +
                            " To keep places, choose again and say yes when the picker asks about location.",
                    )
                }
                if (list.isNotEmpty() && fresh.isEmpty()) Said("The album already has all of these. If one was taken out of the album since, tap it to add it again.")
            }
        }
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = tileSize()),
            modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            itemsIndexed(shown, key = { _, p -> p.item.uri.toString() }) { index, picked ->
                val entry = picked.item
                val sent = entry.key in queue.sent
                val tap = if (sent) Modifier.clickable(onClickLabel = "add it again", role = Role.Button) { again = entry } else Modifier
                Box(Modifier.photoTile().then(tap)) {
                    val says = "${if (entry.video) "Video" else "Photo"} ${index + 1} of ${shown.size}, ${dayText(dayOf(entry.takenMs))}, ${timeOf(entry.takenMs)}" +
                        (if (picked.place == null) ", no place" else "") + (if (sent) ", already in the album" else "")
                    Thumbnail(entry.uri, Modifier.fillMaxSize(), description = says)
                    if (sent) DimOverlay()
                    val mark = when {
                        sent -> "✓ In the album"
                        picked.place == null -> "No place"
                        entry.video -> "Video"
                        else -> null
                    }
                    if (mark != null) TileMark(mark, Modifier.align(Alignment.BottomStart), good = sent)
                }
            }
        }
        BottomPanel {
            WhereRow(Helpers.filingLine(filing, byDate = true)) { choosingWhere = true }
            notice?.let { Problem(it) }
            Button(
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    when {
                        found == null -> notice = "Still getting them from Google Photos. Wait a moment, then tap this again."
                        shown.isEmpty() -> notice = "None of these could be read. Go back and choose them again."
                        fresh.isEmpty() -> notice = "There is nothing new to add: the album already has these."
                        else -> {
                            UploadQueue.get(context).add(fresh.map { queueItem(it.item, filing).copy(picked = true, note = if (it.place == null) GOOGLE_PHOTOS_NO_PLACE else null) })
                            UploadWorker.kick(context)
                            onQueued(filing)
                        }
                    }
                },
            ) { Text(if (fresh.size == 1) "Add it to the album" else if (fresh.size > 1) "Add ${fresh.size} to the album" else "Add to the album") }
        }
    }
}

/** Said on the list of what is being sent, beside a photo from Google Photos that came without its place. */
internal const val GOOGLE_PHOTOS_NO_PLACE = "From Google Photos without the place it was taken."
