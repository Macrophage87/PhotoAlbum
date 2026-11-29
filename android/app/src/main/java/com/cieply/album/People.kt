package com.cieply.album

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items as listItems
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/*
 * People and pets, as the website's People pages have them: everybody named and every pet, each opening the photos
 * they are in; and, on any photo, who is in it, with tagging somebody (where they are in the picture) or a pet, and
 * taking a tag off, for whoever may change that photo. The album decides who may do what, by the website's rules;
 * the app only asks, and says what the album said.
 */

/** Somebody named in the album, or a pet: what the People page shows of them. `picture` is a small copy of one photo of them. */
data class PersonCard(val id: String, val name: String, val kind: String, val detail: String, val photos: Int, val picture: String?) {
    val pet: Boolean get() = kind == "PET"
}

data class PeopleList(val people: List<PersonCard>, val pets: List<PersonCard>)

/** Somebody to choose from, by name. */
data class PersonName(val id: String, val name: String)

/** Somebody on a photo. `box` is where they are in it (left, top, width, height, as fractions), when that is known. */
data class PhotoTag(val personId: String, val name: String, val kind: String, val box: List<Double>?, val hand: Boolean)

/** Who is on one photo, and, for whoever may change it, who can be added. */
data class PhotoPeople(
    val photoId: String,
    val width: Int?,
    val height: Int?,
    val medium: String,
    val canEdit: Boolean,
    val tags: List<PhotoTag>,
    val people: List<PersonName>,
    val pets: List<PersonName>,
)

/** The album's answers about people, read; kept apart from the network so they are tested on the build machine. */
object PeopleJson {
    /** How much of the picture a new tag covers: a head and shoulders, roughly, as on the website. */
    const val BOX_W = 0.16
    const val BOX_H = 0.22

    /** The most letters a name may have, as the website takes it. */
    const val MOST_LETTERS = 80

    private fun text(o: JSONObject, key: String): String? = if (o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }

    private fun cardOf(o: JSONObject) = PersonCard(
        o.getString("id"), o.getString("name"), o.optString("kind", "HUMAN"), text(o, "detail") ?: "", o.optInt("photos", 0),
        o.optJSONObject("picture")?.let { text(it, "thumb") },
    )

    private fun cards(array: JSONArray?): List<PersonCard> = if (array == null) emptyList() else (0 until array.length()).map { cardOf(array.getJSONObject(it)) }

    fun people(body: String): PeopleList {
        val root = JSONObject(body)
        return PeopleList(cards(root.optJSONArray("people")), cards(root.optJSONArray("pets")))
    }

    private fun names(array: JSONArray?): List<PersonName> =
        if (array == null) emptyList() else (0 until array.length()).map { array.getJSONObject(it).let { o -> PersonName(o.getString("id"), o.getString("name")) } }

    private fun boxOf(o: JSONObject): List<Double>? {
        val a = o.optJSONArray("box") ?: return null
        if (a.length() != 4) return null
        return (0 until 4).map { a.getDouble(it) }
    }

    fun photoPeople(body: String): PhotoPeople {
        val root = JSONObject(body)
        val photo = root.getJSONObject("photo")
        val tags = root.optJSONArray("tags") ?: JSONArray()
        return PhotoPeople(
            photoId = photo.getString("id"),
            width = if (photo.isNull("width")) null else photo.optInt("width").takeIf { it > 0 },
            height = if (photo.isNull("height")) null else photo.optInt("height").takeIf { it > 0 },
            medium = photo.getString("medium"),
            canEdit = root.optBoolean("canEdit", false),
            tags = (0 until tags.length()).map {
                val t = tags.getJSONObject(it)
                PhotoTag(t.getString("personId"), t.getString("name"), t.optString("kind", "HUMAN"), boxOf(t), t.optBoolean("hand", false))
            },
            people = names(root.optJSONArray("people")),
            pets = names(root.optJSONArray("pets")),
        )
    }

    /** The tag's box around where the picture was tapped (as fractions of it), kept wholly on the picture. */
    fun boxAround(x: Double, y: Double): List<Double> =
        listOf((x - BOX_W / 2).coerceIn(0.0, 1 - BOX_W), (y - BOX_H / 2).coerceIn(0.0, 1 - BOX_H), BOX_W, BOX_H)

    /** Tagging somebody already in the album (`personId`), or somebody new (`name`), at `box`; a pet needs no box. */
    fun addRequest(photoId: String, personId: String?, name: String?, box: List<Double>?): String {
        val o = JSONObject().put("action", "add").put("photoId", photoId)
        if (personId != null) o.put("personId", personId) else o.put("name", (name ?: "").trim())
        if (box != null) o.put("box", JSONArray(box))
        return o.toString()
    }

    fun removeRequest(photoId: String, personId: String): String =
        JSONObject().put("action", "remove").put("photoId", photoId).put("personId", personId).toString()

    /** What to call how many photos somebody is in. */
    fun photoCount(n: Int): String = if (n == 1) "1 photo" else "$n photos"
}

/** Calls the album and reads its answer; an answer that will not read is said plainly. */
private fun <T> readPeople(what: String, ask: () -> T): T = try {
    ask()
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's $what could not be read.")
}

fun AlbumApi.people(): PeopleList = readPeople("list of people") { PeopleJson.people(getJson("/api/v1/album/people")) }

/** Everything finished that one person or pet is in, oldest first, a page at a time until there is no more. */
fun AlbumApi.personItems(personId: String): List<AlbumItem> = readPeople("photos") {
    val all = ArrayList<AlbumItem>()
    var next: String? = "0"
    val id = java.net.URLEncoder.encode(personId, "UTF-8")
    while (next != null && all.size < 5000) {
        val page = AlbumJson.items(getJson("/api/v1/album/people/$id?from=${java.net.URLEncoder.encode(next, "UTF-8")}"))
        all.addAll(page.items)
        next = if (page.items.isEmpty()) null else page.next
    }
    all
}

fun AlbumApi.photoPeople(photoId: String): PhotoPeople =
    readPeople("list of who is in it") { PeopleJson.photoPeople(getJson("/api/v1/album/people/tags?photo=${java.net.URLEncoder.encode(photoId, "UTF-8")}")) }

fun AlbumApi.tagOnPhoto(photoId: String, personId: String?, name: String?, box: List<Double>?): PhotoPeople =
    readPeople("answer") { PeopleJson.photoPeople(postJson("/api/v1/album/people/tags", PeopleJson.addRequest(photoId, personId, name, box))) }

fun AlbumApi.untagOnPhoto(photoId: String, personId: String): PhotoPeople =
    readPeople("answer") { PeopleJson.photoPeople(postJson("/api/v1/album/people/tags", PeopleJson.removeRequest(photoId, personId))) }

/** Asks the album something off the main thread. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> askAlbum(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(if (e is AlbumException) e.message else "Could not reach the album: ${e.message ?: e.javaClass.simpleName}")
    null
}

private val PeoplePale = Color(0xFFE6E9EE)

@Composable
private fun PersonRow(api: AlbumApi, person: PersonCard, onClick: () -> Unit) {
    Card(Modifier.fillMaxWidth().clickable(onClick = onClick)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(84.dp).background(PeoplePale)) {
                person.picture?.let { AlbumPicture(api, it, Modifier.fillMaxSize(), ContentScale.Crop) }
            }
            Column(Modifier.padding(12.dp)) {
                Text(person.name, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val count = PeopleJson.photoCount(person.photos)
                Text(if (person.detail.isEmpty()) count else "${person.detail} · $count", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** The album's people and pets, each opening the photos they are in. */
@Composable
internal fun PeopleScreen(api: AlbumApi, baseUrl: String, onBack: () -> Unit) {
    var problem by remember { mutableStateOf<String?>(null) }
    var found by remember { mutableStateOf<PeopleList?>(null) }
    var open by remember { mutableStateOf<PersonCard?>(null) }
    LaunchedEffect(api) {
        found = askAlbum({ problem = it }) { api.people() } ?: found ?: PeopleList(emptyList(), emptyList())
    }
    val person = open
    if (person != null) {
        PersonScreen(api, baseUrl, person, onBack = { open = null })
        return
    }
    val list = found
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onBack) { Text("‹ Back") }
                Heading("People and pets")
                Text("Everybody the family has named on photos. To add somebody, open a photo and tap Who's in it.", style = MaterialTheme.typography.bodySmall)
                problem?.let { Text(it, color = Rust) }
                if (list == null) Progress("Fetching the album's people…")
                if (list != null && list.people.isEmpty() && list.pets.isEmpty() && problem == null) Text("Nobody is named yet.")
            }
        }
        if (list != null) {
            for ((heading, ofKind) in listOf("People" to list.people, "Pets" to list.pets)) {
                if (ofKind.isEmpty()) continue
                item(key = "heading-$heading") { Text(heading, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp)) }
                listItems(ofKind, key = { it.id }) { p -> PersonRow(api, p) { open = p } }
            }
        }
    }
}

/** One person's or pet's photos, oldest first, each opened by a tap. */
@Composable
private fun PersonScreen(api: AlbumApi, baseUrl: String, person: PersonCard, onBack: () -> Unit) {
    var problem by remember { mutableStateOf<String?>(null) }
    var items by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var viewing by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(api, person.id) {
        items = askAlbum({ problem = it }) { api.personItems(person.id) } ?: items ?: emptyList()
    }
    val all = items ?: emptyList()
    val at = viewing
    if (at != null && all.isNotEmpty()) {
        Viewer(api, baseUrl, all, at, person.name, onClose = { viewing = null })
        return
    }
    BackHandler(onBack = onBack)
    LazyVerticalGrid(
        columns = GridCells.Fixed(3),
        modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 6.dp)) {
                OutlinedButton(onClick = onBack) { Text("‹ Back") }
                Heading(person.name)
                if (person.detail.isNotEmpty()) Text(person.detail)
                problem?.let { Text(it, color = Rust) }
                if (items == null) Progress("Fetching the photos…")
                if (items != null && all.isEmpty() && problem == null) Text("No photos of ${person.name} yet.")
            }
        }
        items(all, key = { it.id }) { entry ->
            Box(Modifier.aspectRatio(1f).background(PeoplePale).clickable { viewing = all.indexOfFirst { it.id == entry.id }.coerceAtLeast(0) }) {
                AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop)
                if (entry.video) Text("Video", color = Color.White, style = MaterialTheme.typography.bodySmall, modifier = Modifier.align(Alignment.BottomStart).background(Color(0x99000000)).padding(4.dp))
            }
        }
    }
}

/** The viewer's "Who's in it" button, for the photo showing. */
@Composable
internal fun WhoIsInItButton(api: AlbumApi, item: AlbumItem) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(border = BorderStroke(1.dp, Color.White), onClick = { open = true }) { Text("Who's in it", color = Color.White) }
    if (open) WhoIsInItDialog(api, item.id, onClose = { open = false })
}

/** The picture, with where each person is, and a tap on it placing a new tag when `onTap` is given. */
@Composable
private fun TagPicture(api: AlbumApi, found: PhotoPeople, placed: List<Double>?, onTap: ((Double, Double) -> Unit)?) {
    val w = found.width
    val h = found.height
    val ratio = if (w != null && h != null) (w.toFloat() / h.toFloat()).coerceIn(0.3f, 3f) else 4f / 3f
    val tapping = if (onTap != null) Modifier.pointerInput(found.photoId) {
        detectTapGestures { at -> onTap((at.x / size.width).toDouble().coerceIn(0.0, 1.0), (at.y / size.height).toDouble().coerceIn(0.0, 1.0)) }
    } else Modifier
    BoxWithConstraints(Modifier.fillMaxWidth().aspectRatio(ratio).background(PeoplePale).then(tapping)) {
        // Stretched to the frame, so that a place in the frame is the same place in the picture.
        AlbumPicture(api, found.medium, Modifier.fillMaxSize(), ContentScale.FillBounds)
        val frameW = maxWidth
        val frameH = maxHeight
        for (tag in found.tags) {
            val b = tag.box ?: continue
            Box(
                Modifier.offset(x = frameW * b[0].toFloat(), y = frameH * b[1].toFloat()).size(frameW * b[2].toFloat(), frameH * b[3].toFloat())
                    .border(2.dp, Color.White),
            ) {
                Text(tag.name, color = Color.White, style = MaterialTheme.typography.bodySmall, maxLines = 1, modifier = Modifier.background(Color(0x99000000)).padding(horizontal = 2.dp))
            }
        }
        if (placed != null) {
            Box(
                Modifier.offset(x = frameW * placed[0].toFloat(), y = frameH * placed[1].toFloat()).size(frameW * placed[2].toFloat(), frameH * placed[3].toFloat())
                    .border(3.dp, Rust),
            )
        }
    }
}

private enum class Tagging { LOOKING, PERSON, PET }

/**
 * Who is tagged on a photo. Whoever uploaded it, or an admin, can take somebody off, tag somebody (tapping where
 * they are, then choosing them or typing a new name) or tag a pet; anybody else in the family sees the names.
 */
@Composable
private fun WhoIsInItDialog(api: AlbumApi, photoId: String, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var found by remember { mutableStateOf<PhotoPeople?>(null) }
    var busy by remember { mutableStateOf(false) }
    var mode by remember { mutableStateOf(Tagging.LOOKING) }
    var placed by remember { mutableStateOf<List<Double>?>(null) }
    var choice by remember { mutableStateOf<PersonName?>(null) }
    var fresh by remember { mutableStateOf("") }
    LaunchedEffect(photoId) {
        found = askAlbum({ problem = it }) { api.photoPeople(photoId) }
    }

    fun change(done: String, ask: () -> PhotoPeople) {
        scope.launch {
            busy = true
            said = null
            val after = askAlbum({ problem = it }, ask)
            busy = false
            if (after != null) {
                found = after
                said = done
                mode = Tagging.LOOKING
                placed = null
                choice = null
                fresh = ""
            }
        }
    }

    val now = found
    AlertDialog(
        onDismissRequest = onClose,
        title = {
            Text(
                when (mode) {
                    Tagging.PERSON -> "Tag somebody"
                    Tagging.PET -> "Tag a pet"
                    else -> "Who's in it"
                },
            )
        },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                problem?.let { Text(it, color = Rust) }
                said?.let { Text(it, color = Good) }
                if (now == null) {
                    if (problem == null) Progress("Asking the album who is in it…")
                } else when (mode) {
                    Tagging.LOOKING -> {
                        if (now.tags.isEmpty()) Text("Nobody is tagged on this photo yet.")
                        for (tag in now.tags) {
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Text(if (tag.kind == "PET") "${tag.name} (pet)" else tag.name, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                                if (now.canEdit) {
                                    OutlinedButton(enabled = !busy, onClick = { change("Took ${tag.name} off this photo.") { api.untagOnPhoto(now.photoId, tag.personId) } }) { Text("Take off") }
                                }
                            }
                        }
                        if (now.canEdit) {
                            Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { said = null; mode = Tagging.PERSON }) { Text("＋ Tag somebody") }
                            OutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { said = null; mode = Tagging.PET }) { Text("＋ Tag a pet") }
                        } else {
                            Text("Only the family member who uploaded this photo, or an admin, can change who is tagged on it.", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    Tagging.PERSON -> {
                        Text(if (placed == null) "Tap the picture where they are." else "Tap again to move the box, then say who it is.", style = MaterialTheme.typography.bodySmall)
                        TagPicture(api, now, placed) { x, y -> placed = PeopleJson.boxAround(x, y) }
                        if (placed != null) {
                            Line("Somebody new", "Type their name below.", choice == null) { choice = null }
                            if (choice == null) {
                                OutlinedTextField(
                                    value = fresh,
                                    onValueChange = { fresh = it.take(PeopleJson.MOST_LETTERS) },
                                    label = { Text("Their name") },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                            for (p in now.people) Line(p.name, "", choice?.id == p.id) { choice = p }
                        }
                    }
                    Tagging.PET -> {
                        if (now.pets.isEmpty()) Text("No pets yet. Add one on the People page of the album's website.")
                        for (p in now.pets) Line(p.name, "", choice?.id == p.id) { choice = p }
                    }
                }
            }
        },
        confirmButton = {
            when (mode) {
                Tagging.LOOKING -> Button(onClick = onClose) { Text("Done") }
                Tagging.PERSON -> {
                    val box = placed
                    val who = choice
                    Button(
                        enabled = !busy && now != null && box != null && (who != null || fresh.isNotBlank()),
                        onClick = {
                            if (now != null && box != null) {
                                val name = who?.name ?: fresh.trim()
                                change("Tagged $name.") { api.tagOnPhoto(now.photoId, who?.id, if (who == null) name else null, box) }
                            }
                        },
                    ) { Text(if (busy) "Tagging…" else "Tag them") }
                }
                Tagging.PET -> {
                    val who = choice
                    Button(
                        enabled = !busy && now != null && who != null,
                        onClick = { if (now != null && who != null) change("Tagged ${who.name}.") { api.tagOnPhoto(now.photoId, who.id, null, null) } },
                    ) { Text(if (busy) "Tagging…" else "Tag the pet") }
                }
            }
        },
        dismissButton = {
            if (mode != Tagging.LOOKING) OutlinedButton(onClick = { mode = Tagging.LOOKING; placed = null; choice = null; fresh = "" }) { Text("Back") }
        },
    )
}
