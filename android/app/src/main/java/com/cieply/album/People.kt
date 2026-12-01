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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items as listItems
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription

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

    /**
     * The whole picture, as a box: how somebody is tagged without saying where in the picture they are (the album
     * keeps a pet's tag this way too, and draws no box for it).
     */
    val WHOLE: List<Double> = listOf(0.0, 0.0, 1.0, 1.0)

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

    /**
     * Where the next page starts once `removed` of the photos already fetched have gone to the trash: the album
     * counts pages from the start of the list, so each one gone moves what follows a place earlier. Null when the
     * place is not a number, and the list has to be fetched afresh instead.
     */
    fun nextAfterRemoving(next: String, removed: Int): String? {
        val n = next.toIntOrNull() ?: return null
        return (n - removed.coerceAtLeast(0)).coerceAtLeast(0).toString()
    }

    /** One page of somebody's photos: `from` is the `next` the page before gave, null for the first page. */
    fun personPath(personId: String, from: String?): String {
        val id = java.net.URLEncoder.encode(personId, "UTF-8")
        return "/api/v1/album/people/$id" + if (from == null) "" else "?from=${java.net.URLEncoder.encode(from, "UTF-8")}"
    }

    /**
     * What a screen reader says for a photo in a grid: "Photo 3 of 30, Tue, Aug 12, 2025, Wellfleet, Lunch at the
     * harbor". Where it is in the grid (`at`, counted from 0, of `of`) and its place tell apart the many photos of one
     * day that have no words on them, so one can be found again.
     */
    fun tileWords(item: AlbumItem, at: Int = -1, of: Int = 0): String {
        val what = (if (item.video) "Video" else "Photo") + if (at >= 0 && of > 1) " ${at + 1} of $of" else ""
        return listOfNotNull(what, item.day?.let { Helpers.dayLabel(it, true) }, item.place, item.caption ?: item.title).joinToString(", ")
    }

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

/** One page of the finished items one person or pet is in, oldest first; `from` null asks for the first page. */
fun AlbumApi.personPage(personId: String, from: String?): ItemPage = readPeople("photos") { AlbumJson.items(getJson(PeopleJson.personPath(personId, from))) }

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
    say(reachProblem(e))
    null
}


@Composable
private fun PersonRow(api: AlbumApi, person: PersonCard, onClick: () -> Unit) {
    Card(Modifier.fillMaxWidth().clickable(onClickLabel = "see the photos of ${person.name}", role = Role.Button, onClick = onClick)) {
        Row(Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(72.dp).clip(CircleShape).background(Pale)) {
                // The name beside it says who this is, so the picture itself is not read out.
                person.picture?.let { AlbumPicture(api, it, Modifier.fillMaxSize(), ContentScale.Crop) }
            }
            Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
                Text(person.name, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val count = PeopleJson.photoCount(person.photos)
                Hint(if (person.detail.isEmpty()) count else "${person.detail} · $count")
            }
            Icon(AlbumIcons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(26.dp))
        }
    }
}

/** The album's people and pets, each opening the photos they are in. */
@Composable
internal fun PeopleScreen(api: AlbumApi, baseUrl: String, onBack: () -> Unit) {
    // Kept above the person's page, so coming back from it finds the list where it was left.
    val listState = rememberLazyListState()
    var problem by remember { mutableStateOf<String?>(null) }
    var found by remember { mutableStateOf<PeopleList?>(null) }
    var open by remember { mutableStateOf<PersonCard?>(null) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(api, again) {
        found = askAlbum({ problem = it }) { api.people() } ?: found
    }
    val person = open
    if (person != null) {
        PersonScreen(api, baseUrl, person, onBack = { open = null })
        return
    }
    val list = found
    Page("People and pets", onBack = onBack) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = ScreenEdge), state = listState, contentPadding = PaddingValues(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Hint("Everybody the family has named on photos. To add somebody, open a photo and tap Who's in it.")
                val wrong = problem
                if (wrong != null) TryAgain(wrong) { again++ }
                else if (list == null) Progress("Fetching the album's people…")
                if (list != null && list.people.isEmpty() && list.pets.isEmpty() && wrong == null) Text("Nobody is named yet.")
            }
        }
        if (list != null) {
            for ((heading, ofKind) in listOf("People" to list.people, "Pets" to list.pets)) {
                if (ofKind.isEmpty()) continue
                item(key = "heading-$heading") { SectionTitle(heading) }
                listItems(ofKind, key = { it.id }) { p -> PersonRow(api, p) { open = p } }
            }
        }
    }
    }
}

/**
 * One person's or pet's photos, oldest first, each opened by a tap. The first page is shown as soon as it arrives,
 * and more are fetched as the grid nears its end.
 */
@Composable
private fun PersonScreen(api: AlbumApi, baseUrl: String, person: PersonCard, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    // Kept above the viewer, so closing a photo finds the grid where it was left.
    val grid = rememberLazyGridState()
    var problem by remember { mutableStateOf<String?>(null) }
    var items by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
    var loadingMore by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    var viewing by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(api, person.id, again) {
        val page = askAlbum({ problem = it }) { api.personPage(person.id, null) }
        if (page != null) {
            items = page.items
            next = if (page.items.isEmpty()) null else page.next
        }
    }

    fun loadMore() {
        val from = next ?: return
        if (loadingMore) return
        loadingMore = true
        scope.launch {
            try {
                val page = askAlbum({ problem = it }) { api.personPage(person.id, from) }
                // Asked for before the list was fetched afresh: it belongs to the old list, and is dropped.
                if (page != null && next == from) {
                    val have = (items ?: emptyList()).map { it.id }.toSet()
                    items = (items ?: emptyList()) + page.items.filter { it.id !in have }
                    next = if (page.items.isEmpty()) null else page.next
                }
            } finally {
                loadingMore = false
            }
        }
    }
    val nearEnd by remember {
        derivedStateOf {
            val info = grid.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 12
        }
    }
    // A page that failed is not asked for again by itself: the "Show more" button below asks.
    // Asked again when a fetch ends too: a page dropped as belonging to the old list is then fetched from the right place.
    // Not while a photo is open: a page fetched then would be counted from before anything was trashed there.
    LaunchedEffect(nearEnd, next, loadingMore, viewing) { if (viewing == null && nearEnd && next != null && problem == null) loadMore() }

    val all = items ?: emptyList()
    val at = viewing
    if (at != null && all.isNotEmpty()) {
        Viewer(
            api, baseUrl, all, at, person.name,
            onClose = { viewing = null },
            // Swiping on past the photos fetched so far fetches the next ones, as scrolling the grid does.
            more = next != null,
            onNearEnd = { if (next != null) loadMore() },
            // What was changed while looking (words, the trash) is shown in the grid without fetching it all again.
            onChanged = { changed ->
                val kept = all.filterNot { changed[it.id]?.trashed == true }
                items = kept.map { withDetails(it, changed[it.id]) }
                // The album counts the next page from the start of the list, which is now shorter by what was
                // trashed: without this, that many photos would be skipped.
                val removed = all.size - kept.size
                val from = next
                if (removed > 0 && from != null) {
                    val moved = PeopleJson.nextAfterRemoving(from, removed)
                    if (moved != null) next = moved else { next = null; again++ }
                }
            },
        )
        return
    }
    BackHandler(onBack = onBack)
    Page(person.name, onBack = onBack, wide = true) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = tileSize()),
        state = grid,
        modifier = Modifier.fillMaxSize().padding(horizontal = ScreenEdge),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 6.dp)) {
                if (person.detail.isNotEmpty()) Hint(person.detail)
                val wrong = problem
                if (items == null) {
                    if (wrong != null) TryAgain(wrong) { again++ } else Progress("Fetching the photos…")
                } else if (all.isEmpty()) {
                    Text("No photos of ${person.name} yet.")
                } else {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) { CastButton(api, baseUrl, person.name, Modifier.widthIn(max = ReadingWidth).fillMaxWidth()) { all.map { it.id } } }
                }
            }
        }
        items(all, key = { it.id }) { entry ->
            Box(
                Modifier.photoTile()
                    .clickable(onClickLabel = "open", role = Role.Button) { viewing = all.indexOfFirst { it.id == entry.id }.coerceAtLeast(0) },
            ) {
                val at = remember(all, entry.id) { all.indexOfFirst { it.id == entry.id } }
                AlbumPicture(api, entry.thumb, Modifier.fillMaxSize(), ContentScale.Crop, description = PeopleJson.tileWords(entry, at, all.size))
                if (entry.video) TileMark("Video", Modifier.align(Alignment.BottomStart))
            }
        }
        if (items != null && next != null) {
            item(key = "more", span = { GridItemSpan(maxLineSpan) }) {
                Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val wrong = problem
                    if (loadingMore) Progress("Fetching more…")
                    else if (wrong != null) TryAgain(wrong) { loadMore() }
                    else OutlinedButton(onClick = { loadMore() }) { Text("Show more") }
                }
            }
        }
    }
    }
}

/** The viewer's "Who's in it" button, for the photo showing. */
@Composable
internal fun WhoIsInItButton(api: AlbumApi, item: AlbumItem, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    ViewerAction(AlbumIcons.People, "Who's in it", modifier = modifier) { open = true }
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
    BoxWithConstraints(Modifier.fillMaxWidth().aspectRatio(ratio).background(Pale).then(tapping)) {
        // Stretched to the frame, so that a place in the frame is the same place in the picture.
        AlbumPicture(api, found.medium, Modifier.fillMaxSize(), ContentScale.FillBounds, description = "The photo being tagged")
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
 * Who is tagged on a photo. Whoever added it, or an admin, can take somebody off, tag somebody (tapping where they
 * are, or without marking where, then choosing them or typing a new name) or tag a pet; anybody else in the family
 * sees the names.
 */
@Composable
private fun WhoIsInItDialog(api: AlbumApi, photoId: String, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var problem by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    var found by remember { mutableStateOf<PhotoPeople?>(null) }
    var again by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var mode by remember { mutableStateOf(Tagging.LOOKING) }
    var placed by remember { mutableStateOf<List<Double>?>(null) }
    // Tagging somebody without saying where in the picture they are: for whoever cannot tap the right spot.
    var unplaced by remember { mutableStateOf(false) }
    var choice by remember { mutableStateOf<PersonName?>(null) }
    var fresh by rememberSaveable(photoId) { mutableStateOf("") }
    // Whose tag is about to be taken off (their id, their name), asked about first.
    var removing by remember { mutableStateOf<Pair<String, String>?>(null) }
    LaunchedEffect(photoId, again) {
        found = askAlbum({ problem = it }) { api.photoPeople(photoId) } ?: found
    }

    fun looking() {
        mode = Tagging.LOOKING
        placed = null
        unplaced = false
        choice = null
        fresh = ""
    }

    fun change(done: String, ask: () -> PhotoPeople) {
        // Marked busy before the work starts, so a second tap cannot ask twice.
        if (busy) return
        busy = true
        said = null
        scope.launch {
            try {
                val after = askAlbum({ problem = it }, ask)
                if (after != null) {
                    found = after
                    said = done
                    looking()
                }
            } finally {
                busy = false
            }
        }
    }

    val now = found
    AlertDialog(
        // Nothing is closed while the album is being asked; and Back from tagging goes back to the names.
        onDismissRequest = {
            when {
                busy -> {}
                mode != Tagging.LOOKING -> looking()
                else -> onClose()
            }
        },
        properties = DialogProperties(dismissOnClickOutside = mode == Tagging.LOOKING && !busy),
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
            val wrong = problem
            Column(Modifier.heightIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (now == null && wrong != null) TryAgain(wrong) { again++ }
                    if (now == null) {
                        if (wrong == null) Progress("Asking the album who is in it…")
                    } else when (mode) {
                        Tagging.LOOKING -> {
                            if (now.tags.isEmpty()) Text("Nobody is tagged on this photo yet.")
                            for (tag in now.tags) {
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                    Text(if (tag.kind == "PET") "${tag.name} (pet)" else tag.name, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                                    if (now.canEdit) {
                                        OutlinedButton(modifier = Modifier, enabled = !busy, onClick = { removing = tag.personId to tag.name }) { Text("Take off") }
                                    }
                                }
                            }
                            if (now.canEdit) {
                                Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { said = null; mode = Tagging.PERSON }) { ButtonIcon(AlbumIcons.Add); Text("Tag somebody") }
                                OutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { said = null; mode = Tagging.PET }) { ButtonIcon(AlbumIcons.Add); Text("Tag a pet") }
                            } else {
                                Hint("Only the family member who added this photo, or ${AlbumAdmin.called("an admin")}, can change who is tagged on it.")
                            }
                        }
                        Tagging.PERSON -> {
                            Text(
                                when {
                                    placed != null -> "Tap again to move the box, then say who it is."
                                    unplaced -> "They will be tagged without a box. Say who it is below."
                                    else -> "Tap the picture where they are. If that is hard to do, choose “Tag without marking where”."
                                },
                                style = MaterialTheme.typography.bodySmall,
                            )
                            TagPicture(api, now, placed) { x, y -> placed = PeopleJson.boxAround(x, y); unplaced = false }
                            if (placed == null && !unplaced) {
                                OutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { unplaced = true }) { Text("Tag without marking where") }
                            }
                            if (placed != null || unplaced) {
                                // The people the album already knows come first: most tags are of one of them.
                                for (p in now.people) Line(p.name, "", choice?.id == p.id) { choice = p }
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
                            }
                        }
                        Tagging.PET -> {
                            if (now.pets.isEmpty()) Text("No pets yet. Add one on the People page of the album's website.")
                            for (p in now.pets) Line(p.name, "", choice?.id == p.id) { choice = p }
                        }
                    }
                }
                // Kept out of the part that scrolls, so what went wrong, or what was done, is seen beside the buttons.
                if (now != null && wrong != null) Problem(wrong)
                said?.let { Said(it) }
            }
        },
        confirmButton = {
            when (mode) {
                Tagging.LOOKING -> Button(enabled = !busy, onClick = onClose) { Text("Done") }
                Tagging.PERSON -> {
                    // Somebody tagged without a place is put on the whole picture, as a pet is.
                    val box = placed ?: if (unplaced) PeopleJson.WHOLE else null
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
            if (mode != Tagging.LOOKING) OutlinedButton(enabled = !busy, onClick = { looking() }) { Text("Back") }
        },
    )
    val off = removing
    if (off != null && now != null) {
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text("Take ${off.second} off this photo?") },
            text = { Text("${off.second} will no longer be named on this photo. Nothing else changes, and they can be tagged again.") },
            confirmButton = {
                Button(onClick = {
                    removing = null
                    change("Took ${off.second} off this photo.") { api.untagOnPhoto(now.photoId, off.first) }
                }) { Text("Take off") }
            },
            dismissButton = { OutlinedButton(onClick = { removing = null }) { Text("Keep the tag") } },
        )
    }
}
