package com.cieply.album

import android.content.ContentValues
import android.content.Context
import android.os.Environment
import android.provider.MediaStore
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import androidx.compose.foundation.layout.size

/*
 * One photo's details in the app's viewer, as the website's photo page and lightbox panel show them to a member:
 * when and where it was taken, who added it, the camera, the trip, activity and collections it is in, and its size.
 * And what a member can do to it there: mark it as a favorite, change its caption, title, notes and description when it
 * is theirs or they are an admin, keep the full-size file on this phone, and move it to the trash with a reason.
 */

/** One of the website's reasons for moving something to the trash, in its words. */
data class TrashReason(val value: String, val label: String, val hint: String?)

/** Where it was taken: the album's name for the place, its pin, and, when the pin is the helper's guess, what it guessed and why. */
data class PhotoPlace(val name: String?, val lat: Double?, val lng: Double?, val estimated: Boolean, val guess: String?, val note: String?, val setBy: String?)

/** This member's heart, and how many of the family have marked it. */
data class Heart(val mine: Boolean, val count: Int)

/** The full-size file this member may keep, with the name and type to save it under. */
data class SaveFile(val url: String, val fileName: String, val mime: String)

data class PhotoDetails(
    val id: String,
    val kind: String,
    val title: String?,
    val caption: String?,
    val description: String?,
    val taken: String?,
    val takenFrom: String?,
    val place: PhotoPlace?,
    val uploadedBy: String,
    val camera: String?,
    val lens: String?,
    val exposure: String?,
    val size: String,
    val fileName: String,
    val trip: String?,
    val activity: String?,
    val collections: List<String>,
    val heart: Heart,
    val canEdit: Boolean,
    val canEditTitle: Boolean,
    val canTrash: Boolean,
    val trashed: Boolean,
    val save: SaveFile?,
    val page: String,
    /** The helper's title for members, when the photo has none of its own: shown as a hint, never saved as its title. */
    val suggestedTitle: String? = null,
    /** The notes a member wrote (who, where, what was happening), as on the website's form. */
    val notes: String? = null,
    /** The helper's description alone; null until it has written one. */
    val helperDescription: String? = null,
    /** Whether the helper's description may be changed here (it can be once the helper has written one). */
    val canEditDescription: Boolean = false,
)

data class PhotoAnswer(val photo: PhotoDetails, val reasons: List<TrashReason>)

/** Reading and writing what the album's /api/v1/album/photos routes say. Plain Kotlin, so it is tested on the JVM. */
object PhotoJson {
    private fun text(o: JSONObject, key: String): String? = if (!o.has(key) || o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }

    private fun number(o: JSONObject, key: String): Double? = if (!o.has(key) || o.isNull(key)) null else o.optDouble(key).takeIf { !it.isNaN() }

    fun heart(o: JSONObject?): Heart = Heart(o?.optBoolean("mine", false) ?: false, o?.optInt("count", 0) ?: 0)

    fun answer(body: String): PhotoAnswer {
        val root = JSONObject(body)
        val p = root.getJSONObject("photo")
        val place = p.optJSONObject("place")?.let {
            PhotoPlace(text(it, "name"), number(it, "lat"), number(it, "lng"), it.optBoolean("estimated", false), text(it, "guess"), text(it, "note"), text(it, "setBy"))
        }
        val save = p.optJSONObject("save")?.let { s ->
            val url = text(s, "url")
            if (url == null) null else SaveFile(url, text(s, "fileName") ?: "photo.jpg", text(s, "mime") ?: "image/jpeg")
        }
        val collections = p.optJSONArray("collections") ?: JSONArray()
        val reasons = root.optJSONArray("trashReasons") ?: JSONArray()
        return PhotoAnswer(
            PhotoDetails(
                id = p.getString("id"),
                kind = p.optString("kind"),
                title = text(p, "title"),
                caption = text(p, "caption"),
                description = text(p, "description"),
                taken = text(p, "taken"),
                takenFrom = text(p, "takenFrom"),
                place = place,
                uploadedBy = text(p, "uploadedBy") ?: "a family member",
                camera = text(p, "camera"),
                lens = text(p, "lens"),
                exposure = text(p, "exposure"),
                size = p.optString("size"),
                fileName = p.optString("fileName"),
                trip = p.optJSONObject("trip")?.let { text(it, "title") },
                activity = text(p, "activity"),
                collections = (0 until collections.length()).mapNotNull { text(collections.getJSONObject(it), "title") },
                heart = heart(p.optJSONObject("favourite")),
                canEdit = p.optBoolean("canEdit", false),
                canEditTitle = p.optBoolean("canEditTitle", false),
                canTrash = p.optBoolean("canTrash", false),
                trashed = p.optBoolean("trashed", false),
                save = save,
                page = p.optString("page"),
                suggestedTitle = text(p, "suggestedTitle"),
                notes = text(p, "notes"),
                helperDescription = text(p, "helperDescription"),
                canEditDescription = p.optBoolean("canEditDescription", false),
            ),
            (0 until reasons.length()).map {
                val r = reasons.getJSONObject(it)
                TrashReason(r.getString("value"), r.optString("label", r.getString("value")), text(r, "hint"))
            },
        )
    }

    fun favourite(body: String): Heart = heart(JSONObject(body).optJSONObject("favourite"))

    /**
     * The caption, and the title, notes and description only where they are sent: left out, the album keeps each as it
     * is. The description goes only where the helper has written one to change.
     */
    fun wordsRequest(caption: String, title: String?, notes: String? = null, description: String? = null): String {
        val o = JSONObject().put("caption", caption.trim())
        if (title != null) o.put("title", title.trim())
        if (notes != null) o.put("notes", notes.trim())
        if (description != null) o.put("description", description.trim())
        return o.toString()
    }

    fun trashRequest(reason: String, note: String): String = JSONObject().put("reason", reason).put("note", note.trim()).toString()

    /** The place in words: its name, else its pin. */
    fun placeLine(place: PhotoPlace): String? =
        place.name ?: if (place.lat != null && place.lng != null) String.format(java.util.Locale.US, "%.5f, %.5f", place.lat, place.lng) else null

    /** The button that opens the words to change. */
    fun wordsButton(canEditTitle: Boolean): String =
        if (canEditTitle) "Change the caption, title or description" else "Change the caption or description"

    /** What is said under the Notes box: what notes are for, and where the description comes from until there is one. */
    fun notesHint(describedYet: Boolean): String =
        "Notes help search and are shown wherever the photo is." +
            if (describedYet) "" else " The album's helper writes the description from the photo and these notes, a little while after they are saved."

    /** What is said under the Title box: what a title is for, and the helper's suggestion when the photo has no title. */
    fun titleHint(suggested: String?): String =
        "Shown when the item is listed or shared." +
            if (suggested.isNullOrBlank()) "" else " It has no title yet. The album's helper suggests “$suggested” for the family; type a title here only if you want one saved."

    /** "Marked by 3 of the family", counting this member among them. */
    fun heartLine(heart: Heart): String = when {
        heart.count <= 0 -> "Nobody has marked it yet."
        heart.mine && heart.count == 1 -> "Marked by you."
        heart.mine -> "Marked by you and ${heart.count - 1} more of the family."
        heart.count == 1 -> "Marked by 1 of the family."
        else -> "Marked by ${heart.count} of the family."
    }
}

private fun <T> readPhoto(ask: () -> T): T = try {
    ask()
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's answer about this photo could not be read.")
}

private fun photoPath(id: String) = "/api/v1/album/photos/${java.net.URLEncoder.encode(id, "UTF-8")}"

fun AlbumApi.photoDetails(id: String): PhotoAnswer = readPhoto { PhotoJson.answer(getJson(photoPath(id))) }

fun AlbumApi.saveWords(id: String, caption: String, title: String?, notes: String?, description: String?): PhotoAnswer =
    readPhoto { PhotoJson.answer(postJson(photoPath(id), PhotoJson.wordsRequest(caption, title, notes, description))) }

// A heart or the trash changes the album-wide pages: their kept lists go (Kept.forgetPhotos).
fun AlbumApi.setFavourite(id: String, on: Boolean): Heart = readPhoto { PhotoJson.favourite(postJson("${photoPath(id)}/favourite", JSONObject().put("on", on).toString())) }.also { Kept.forgetPhotos() }

fun AlbumApi.moveToTrash(id: String, reason: String, note: String): PhotoAnswer = readPhoto { PhotoJson.answer(postJson("${photoPath(id)}/trash", PhotoJson.trashRequest(reason, note))) }.also { Kept.forgetPhotos() }

/**
 * The viewer's copy of an item, with the words the album now holds for it. With no title of its own, the helper's
 * is the one shown, as the album's lists send it.
 */
internal fun withDetails(item: AlbumItem, details: PhotoDetails?): AlbumItem =
    if (details == null || details.id != item.id) item else item.copy(title = details.title ?: details.suggestedTitle, caption = details.caption)

/** Keeps a full-size picture in the phone's own Pictures, in a "Family Album" folder the gallery app shows. */
object Keep {
    const val FOLDER = "Family Album"

    /** Blocks: call off the main thread. Nothing half-written is left behind if it fails. */
    fun save(context: Context, api: AlbumApi, file: SaveFile) {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, file.fileName)
            put(MediaStore.MediaColumns.MIME_TYPE, file.mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/$FOLDER")
            // Hidden from other apps until it is all there.
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
            ?: throw AlbumException("The phone would not make room for the picture.")
        val temp = File(context.cacheDir, "keeping-${System.currentTimeMillis()}")
        try {
            api.download(file.url, temp)
            val out = resolver.openOutputStream(uri) ?: throw AlbumException("The phone would not take the picture.")
            out.use { o -> temp.inputStream().use { it.copyTo(o) } }
            resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            try {
                resolver.delete(uri, null, null)
            } catch (ignored: Exception) {
                // Nothing more can be tidied.
            }
            throw e
        } finally {
            temp.delete()
        }
    }
}

private enum class DetailsMode { LOOK, WORDS, TRASH }

@Composable
private fun Fact(label: String, value: String?, more: String? = null) {
    if (value.isNullOrBlank()) return
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium, color = Navy)
        Text(value)
        if (!more.isNullOrBlank()) Hint(more)
    }
}

/**
 * The Details sheet for one item. `onChanged` is told the album's new account of it after each change (a caption,
 * the favorite heart, the trash), so the viewer behind can show it without being left.
 */
@Composable
internal fun PhotoDetailsDialog(api: AlbumApi, item: AlbumItem, onChanged: (PhotoDetails) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var answer by remember(item.id) { mutableStateOf<PhotoAnswer?>(null) }
    var problem by remember(item.id) { mutableStateOf<String?>(null) }
    var said by remember(item.id) { mutableStateOf<String?>(null) }
    var busy by remember(item.id) { mutableStateOf(false) }
    var again by remember(item.id) { mutableIntStateOf(0) }
    // Kept when the screen is made again (the phone turned, the app left for a moment), so typed words are not lost.
    var mode by rememberSaveable(item.id) { mutableStateOf(DetailsMode.LOOK) }
    var caption by rememberSaveable(item.id) { mutableStateOf("") }
    var title by rememberSaveable(item.id) { mutableStateOf("") }
    var notes by rememberSaveable(item.id) { mutableStateOf("") }
    var describedAs by rememberSaveable(item.id) { mutableStateOf("") }
    var reason by rememberSaveable(item.id) { mutableStateOf<String?>(null) }
    var note by rememberSaveable(item.id) { mutableStateOf("") }

    /** Runs one call to the album off the main thread, then `done` with its answer back on it; says plainly what went wrong. */
    fun <T> act(work: () -> T, done: (T) -> Unit) {
        if (busy) return
        busy = true
        problem = null
        said = null
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { work() }
                done(result)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                problem = reachProblem(e)
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(api, item.id, again) {
        try {
            problem = null
            answer = withContext(Dispatchers.IO) { api.photoDetails(item.id) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
        }
    }

    val shown = answer
    AlertDialog(
        // While something is being saved, or words are being typed, a stray tap or Back does not throw them away.
        onDismissRequest = {
            when {
                busy -> {}
                mode != DetailsMode.LOOK && shown != null -> mode = DetailsMode.LOOK
                else -> onClose()
            }
        },
        properties = DialogProperties(dismissOnClickOutside = mode == DetailsMode.LOOK && !busy),
        title = { Text(if (mode == DetailsMode.WORDS) "Change the words" else if (mode == DetailsMode.TRASH) "Move to trash" else "Details") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (shown == null) {
                    val wrong = problem
                    if (wrong == null) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator()
                            Text("Asking the album…")
                        }
                    } else {
                        TryAgain(wrong) { again++ }
                    }
                } else {
                    val photo = shown.photo
                    when (mode) {
                        DetailsMode.LOOK -> {
                            if (photo.trashed) Problem("In the trash. It is out of every gallery and share link, and ${AlbumAdmin.called("an admin")} can put it back from the trash on the website.")
                            // First, as on the website, so a heart is one tap away.
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                // The heart filled or empty, and the word, say whether it is marked; a screen reader is also
                                // told what a tap will do, as on the viewer's own heart.
                                val mine = photo.heart.mine
                                OutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth().semantics { contentDescription = if (mine) "One of my favorites. Tap to take it out." else "Mark as a favorite" }, onClick = {
                                    val on = !photo.heart.mine
                                    act({ api.setFavourite(photo.id, on) }) { heart ->
                                        // Told to the viewer behind as well, so its own heart stays in step.
                                        val next = (answer ?: shown).let { it.copy(photo = it.photo.copy(heart = heart)) }
                                        answer = next
                                        onChanged(next.photo)
                                    }
                                }) {
                                    Icon(if (mine) AlbumIcons.Heart else AlbumIcons.HeartOutline, contentDescription = null, tint = if (mine) LocalAlbumColors.current.heart else LocalContentColor.current, modifier = Modifier.size(22.dp))
                                    Spacer(Modifier.width(8.dp))
                                    Text(if (mine) "Favorited" else "Mark as a favorite")
                                }
                                Hint(PhotoJson.heartLine(photo.heart))
                            }
                            // With no title of its own, the helper's is shown to read; it is never saved as the photo's title.
                            (photo.title ?: photo.suggestedTitle)?.let { Text(it, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium) }
                            photo.caption?.let { Text(it) }
                            Fact("Taken", photo.taken ?: "Unknown", photo.takenFrom)
                            photo.place?.let { place ->
                                val more = listOfNotNull(
                                    if (place.estimated) "Estimated from the photo" + (place.guess?.let { ": $it" } ?: "") else null,
                                    place.note,
                                    if (!place.estimated && place.setBy != null) "Pinned by ${place.setBy}" else null,
                                ).joinToString(". ")
                                Fact("Place", PhotoJson.placeLine(place), more)
                            }
                            Fact("Trip", listOfNotNull(photo.trip, photo.activity).joinToString(" · ").ifEmpty { null })
                            Fact(if (photo.collections.size == 1) "Collection" else "Collections", photo.collections.joinToString(", ").ifEmpty { null })
                            Fact("Added by", photo.uploadedBy)
                            Fact("Camera", listOfNotNull(photo.camera, photo.lens).joinToString(" · ").ifEmpty { null }, photo.exposure)
                            Fact("Size", photo.size, photo.fileName)
                            // The helper's description and the family's notes, each under its own name as on the website;
                            // an album too old to say which is which sends only the one line.
                            if (photo.helperDescription != null || photo.notes != null) {
                                Fact("Description", photo.helperDescription)
                                Fact("Notes", photo.notes)
                            } else {
                                Fact("Description", photo.description)
                            }
                            if (photo.canEdit && !photo.trashed) {
                                OutlinedButton(enabled = !busy, onClick = {
                                    caption = photo.caption ?: ""
                                    // Only the photo's own title goes in the box: what is in the box is what is saved.
                                    title = photo.title ?: ""
                                    notes = photo.notes ?: ""
                                    describedAs = photo.helperDescription ?: ""
                                    mode = DetailsMode.WORDS
                                }) { Text(PhotoJson.wordsButton(photo.canEditTitle)) }
                            } else if (!photo.canEdit) {
                                Hint("Only the family member who added this, or ${AlbumAdmin.called("an admin")}, can change its words.")
                            }
                            photo.save?.let { file ->
                                OutlinedButton(enabled = !busy, onClick = {
                                    act({ Keep.save(context, api, file) }) { said = "Saved to this phone, in Pictures › ${Keep.FOLDER}." }
                                }) { Text("Save to this phone") }
                            }
                            if (item.page.isNotEmpty()) {
                                OutlinedButton(onClick = {
                                    try {
                                        context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(api.baseUrl + item.page)))
                                    } catch (e: Exception) {
                                        // No browser to open it with: nothing to do.
                                    }
                                }) { Text("Open on the website") }
                            }
                            if (photo.canTrash) {
                                OutlinedButton(enabled = !busy, onClick = {
                                    reason = null
                                    note = ""
                                    mode = DetailsMode.TRASH
                                }) {
                                    // A plain button in the warning colour: the box that says something went wrong is not a label.
                                    Icon(AlbumIcons.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(22.dp))
                                    Spacer(Modifier.width(8.dp))
                                    Text("Move to trash", color = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                        DetailsMode.WORDS -> {
                            if (photo.canEditTitle) {
                                val suggested = photo.suggestedTitle
                                OutlinedTextField(
                                    value = title,
                                    onValueChange = { title = it.take(120) },
                                    label = { Text("Title") },
                                    placeholder = if (suggested != null) ({ Text(suggested) }) else null,
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Hint(PhotoJson.titleHint(suggested))
                            }
                            OutlinedTextField(value = caption, onValueChange = { caption = it.take(1000) }, label = { Text("Caption") }, minLines = 2, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(
                                value = notes,
                                onValueChange = { notes = it.take(4000) },
                                label = { Text("Notes (who, where, what was happening)") },
                                placeholder = { Text("Grandma Jo's 80th at the lake house") },
                                minLines = 3,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Hint(PhotoJson.notesHint(photo.canEditDescription))
                            if (photo.canEditDescription) {
                                OutlinedTextField(value = describedAs, onValueChange = { describedAs = it.take(2000) }, label = { Text("Description") }, minLines = 3, modifier = Modifier.fillMaxWidth())
                                Hint("Written by the album's helper. Change it to put it right; the helper will not write over your words.")
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(modifier = Modifier.weight(1f), enabled = !busy, onClick = {
                                    val newTitle = if (photo.canEditTitle) title else null
                                    // Sent only when it was there to change, and changed, so an untouched box is never an edit.
                                    val newDescription = if (photo.canEditDescription && describedAs.trim() != (photo.helperDescription ?: "")) describedAs else null
                                    val newNotes = notes
                                    act({ api.saveWords(photo.id, caption, newTitle, newNotes, newDescription) }) { next ->
                                        answer = next
                                        onChanged(next.photo)
                                        mode = DetailsMode.LOOK
                                        said = "Saved."
                                    }
                                }) { Text("Save") }
                                OutlinedButton(modifier = Modifier.weight(1f), enabled = !busy, onClick = { mode = DetailsMode.LOOK }) { Text("Cancel") }
                            }
                        }
                        DetailsMode.TRASH -> {
                            SectionTitle("Why is it going to the trash?")
                            for (r in shown.reasons) Line(r.label, if (reason == r.value) r.hint ?: "" else "", chosen = reason == r.value) { reason = r.value }
                            val other = reason == "OTHER"
                            OutlinedTextField(value = note, onValueChange = { note = it.take(200) }, label = { Text(if (other) "A few words for whoever looks at the trash" else "Anything to add? (optional)") }, modifier = Modifier.fillMaxWidth())
                            Hint("It leaves every gallery, the timeline, the map and any share link straight away. Nothing is deleted: ${AlbumAdmin.called("an admin")} can restore it, or delete it for good.")
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                val chosen = reason
                                Button(modifier = Modifier.weight(1f), enabled = !busy && chosen != null && (!other || note.isNotBlank()), onClick = {
                                    val words = note
                                    if (chosen != null) act({ api.moveToTrash(photo.id, chosen, words) }) { next ->
                                        answer = next
                                        onChanged(next.photo)
                                        mode = DetailsMode.LOOK
                                        said = "Moved to the trash. ${AlbumAdmin.called("An admin")} can put it back from the trash on the website."
                                    }
                                }) { Text("Move to trash") }
                                OutlinedButton(modifier = Modifier.weight(1f), enabled = !busy, onClick = { mode = DetailsMode.LOOK }) { Text("Cancel") }
                            }
                        }
                    }
                }
                if (busy) CircularProgressIndicator()
                said?.let { Said(it) }
                // A failed first fetch has its own line above, with Try again.
                if (shown != null) problem?.let { Problem(it) }
            }
        },
        confirmButton = { OutlinedButton(enabled = !busy, onClick = onClose) { Text("Close") } },
    )
}
