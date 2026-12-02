package com.cieply.album

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import androidx.compose.foundation.layout.size

/*
 * Family comments on a photo, as the website has them: who is in it, or a memory of it. Only signed-in members read
 * or write them (the album never shows them to visitors or on share links). Anyone in the family can add one; only
 * whoever wrote a comment, or an admin, can change or delete it.
 */

/** One comment, as the album gives it: who wrote it is their name in the album, or "A former member". */
data class Comment(
    val id: String,
    val body: String,
    val author: String,
    val mine: Boolean,
    val canChange: Boolean,
    val createdAt: String,
    val editedAt: String?,
)

/** A photo's comments, oldest first, and whether a new one can be added (not while the photo is in the trash). */
data class CommentThread(val photoId: String, val comments: List<Comment>, val canAdd: Boolean)

/** Reading the album's answers about comments, and writing what is sent. Pure Kotlin, tested on the JVM. */
object CommentJson {
    /** The longest comment the album keeps. */
    const val MAX = 2000

    fun thread(body: String): CommentThread {
        val o = JSONObject(body)
        val list = o.optJSONArray("comments")
        val comments = if (list == null) emptyList() else (0 until list.length()).map { i ->
            val c = list.getJSONObject(i)
            Comment(
                id = c.getString("id"),
                body = c.optString("body"),
                author = c.optString("author").ifBlank { "A family member" },
                mine = c.optBoolean("mine", false),
                canChange = c.optBoolean("canChange", false),
                createdAt = c.optString("createdAt"),
                editedAt = if (c.isNull("editedAt")) null else c.optString("editedAt").takeIf { it.isNotBlank() },
            )
        }
        return CommentThread(o.optString("photoId"), comments, o.optBoolean("canAdd", false))
    }

    fun textRequest(text: String): String = JSONObject().put("body", text.trim()).toString()

    fun deleteRequest(): String = JSONObject().put("delete", true).toString()

    /** "Tue, Aug 12, 2025", the day it was written on this phone's calendar; empty when the album sent no date. */
    fun dayLabel(iso: String, zone: ZoneId = ZoneId.systemDefault()): String = try {
        dayText(Instant.parse(iso).atZone(zone).toLocalDate())
    } catch (e: Exception) {
        ""
    }

    /**
     * Whether a comment this member just sent is in the thread after all: one of theirs with those words that was
     * not there before. Asked when the album's answer to adding it never arrived, so it is not added twice.
     */
    fun landed(before: CommentThread?, after: CommentThread, text: String): Boolean {
        val had = before?.comments?.map { it.id }?.toSet() ?: emptySet()
        val words = cleaned(text)
        return words.isNotEmpty() && after.comments.any { it.mine && it.id !in had && cleaned(it.body) == words }
    }

    /**
     * A comment's words as the album keeps them (its cleanComment): Windows and old Mac line ends made plain, other control
     * characters dropped, three or more line breaks made two, and the ends trimmed.
     */
    fun cleaned(text: String): String =
        text.replace(Regex("\r\n?"), "\n")
            .filterNot { it.code == 0x7f || (it.code < 0x20 && it != '\n' && it != '\t') }
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()

    /** "Pat · Tue, Aug 12, 2025 · edited": who, when, and whether it was changed since. */
    fun byline(c: Comment, zone: ZoneId = ZoneId.systemDefault()): String =
        listOf(c.author, dayLabel(c.createdAt, zone)).filter { it.isNotEmpty() }.joinToString(" · ") + if (c.editedAt != null) " · edited" else ""

    fun path(photoId: String): String = "/api/v1/album/photos/${URLEncoder.encode(photoId, "UTF-8")}/comments"

    fun path(photoId: String, commentId: String): String = "${path(photoId)}/${URLEncoder.encode(commentId, "UTF-8")}"
}

/** Calls the album about comments and reads its answer; an answer that will not read is said plainly. */
private fun <T> readingComments(ask: () -> T): T = try {
    ask()
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's comments could not be read.")
}

fun AlbumApi.comments(photoId: String): CommentThread = readingComments { CommentJson.thread(getJson(CommentJson.path(photoId))) }

fun AlbumApi.addComment(photoId: String, text: String): CommentThread =
    readingComments { CommentJson.thread(postJson(CommentJson.path(photoId), CommentJson.textRequest(text))) }

fun AlbumApi.editComment(photoId: String, commentId: String, text: String): CommentThread =
    readingComments { CommentJson.thread(postJson(CommentJson.path(photoId, commentId), CommentJson.textRequest(text))) }

fun AlbumApi.deleteComment(photoId: String, commentId: String): CommentThread =
    readingComments { CommentJson.thread(postJson(CommentJson.path(photoId, commentId), CommentJson.deleteRequest())) }

/** Asks the album something off the main thread. What goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> talking(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(reachProblem(e))
    null
}

/**
 * Comments typed on a photo but not yet added, kept for as long as the app is open: closing the comments, or a stray
 * Back, does not throw a half-written memory away, and it is there again when the photo's comments are opened.
 */
internal object CommentDrafts {
    private val drafts = java.util.concurrent.ConcurrentHashMap<String, String>()

    fun of(photoId: String): String = drafts[photoId] ?: ""

    fun keep(photoId: String, text: String) {
        if (text.isBlank()) drafts.remove(photoId) else drafts[photoId] = text
    }
}

/** What the Comments button says: "Comments" alone, or with how many there are, so a photo with stories shows it. */
internal fun commentsLabel(count: Int?): String = if (count == null || count == 0) "Comments" else "Comments ($count)"

/**
 * The viewer's Comments button, for the photo on screen: opens its comments. Once the photo has been stopped on, the
 * album is asked how many it has, and the button says so; a photo with none says only "Comments".
 */
@Composable
internal fun CommentsButton(api: AlbumApi, item: AlbumItem, modifier: Modifier = Modifier) {
    var open by remember(item.id) { mutableStateOf(false) }
    var count by remember(item.id) { mutableStateOf<Int?>(null) }
    LaunchedEffect(item.id, open) {
        if (open) return@LaunchedEffect
        // A short wait, so photos swiped past are not asked about.
        kotlinx.coroutines.delay(400)
        count = talking({ }) { api.comments(item.id).comments.size } ?: count
    }
    val label = commentsLabel(count)
    val says = when (count) {
        null -> "Comments"
        0 -> "Comments. None yet"
        1 -> "Comments. 1 comment"
        else -> "Comments. $count comments"
    }
    ViewerAction(AlbumIcons.Comment, label, says = says, modifier = modifier) { open = true }
    if (open) CommentsDialog(api, item, onClose = { open = false })
}

/** A photo's comments to read, with a box to add one, and Edit and Delete on those this member may change. */
@Composable
internal fun CommentsDialog(api: AlbumApi, item: AlbumItem, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var thread by remember { mutableStateOf<CommentThread?>(null) }
    var asked by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    // What is being typed is kept when the screen is made again (the phone turned, the app left for a moment), and
    // when the comments are closed before it is added (see CommentDrafts).
    var draft by rememberSaveable(item.id) { mutableStateOf(CommentDrafts.of(item.id)) }
    LaunchedEffect(item.id, draft) { CommentDrafts.keep(item.id, draft) }
    // Asked before closing with words typed but not added: add them, or keep them for later.
    var leaving by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<Comment?>(null) }
    var editText by rememberSaveable(item.id) { mutableStateOf("") }
    var deleting by remember { mutableStateOf<Comment?>(null) }
    var busy by remember { mutableStateOf(false) }
    // Said once a comment has gone in, so a screen reader hears it worked; gone again once more is typed.
    var added by remember { mutableStateOf(false) }

    LaunchedEffect(item.id, again) {
        asked = false
        thread = talking({ problem = it }) { api.comments(item.id) } ?: thread
        asked = true
    }

    fun act(what: () -> CommentThread, after: () -> Unit = {}) {
        // Marked busy before the work starts, so a second tap cannot start it twice.
        if (busy) return
        busy = true
        scope.launch {
            try {
                val answer = talking({ problem = it }) { what() }
                if (answer != null) {
                    thread = answer
                    after()
                }
            } finally {
                busy = false
            }
        }
    }

    fun add() {
        if (busy || draft.isBlank()) return
        busy = true
        val text = draft
        val before = thread
        scope.launch {
            try {
                var wrong: String? = null
                problem = null
                val answer = talking({ wrong = it }) { api.addComment(item.id, text) }
                if (answer != null) {
                    thread = answer
                    draft = ""
                    added = true
                    list.animateScrollToItem(answer.comments.size)
                } else {
                    // The album may have taken the comment although its answer never arrived. The comments are read
                    // again, and if it is there the box is emptied, so that trying again does not add it twice.
                    val now = talking({ }) { api.comments(item.id) }
                    if (now != null) thread = now
                    if (now != null && CommentJson.landed(before, now, text)) {
                        draft = ""
                        added = true
                        list.animateScrollToItem(now.comments.size)
                    } else {
                        problem = wrong
                    }
                }
            } finally {
                busy = false
            }
        }
    }

    deleting?.let { c ->
        return AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete this comment?") },
            text = { Text("It is deleted for everyone in the family, and cannot be brought back.") },
            confirmButton = { Button(onClick = { deleting = null; act({ api.deleteComment(item.id, c.id) }) }) { Text("Delete it") } },
            dismissButton = { OutlinedButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
    editing?.let { c ->
        return AlertDialog(
            // A tap beside the box, or Back while it is being saved, does not throw the words away.
            onDismissRequest = { if (!busy) editing = null },
            properties = DialogProperties(dismissOnClickOutside = false),
            title = { Text(if (c.mine) "Change your comment" else "Change this comment") },
            text = {
                Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    problem?.let { Problem(it) }
                    OutlinedTextField(
                        value = editText,
                        onValueChange = { editText = it.take(CommentJson.MAX) },
                        label = { Text(if (c.mine) "Your comment" else "The comment") },
                        enabled = !busy,
                        minLines = 3,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(enabled = !busy && editText.isNotBlank(), onClick = { act({ api.editComment(item.id, c.id, editText) }) { editing = null } }) { Text(if (busy) "Saving…" else "Save comment") }
            },
            dismissButton = { OutlinedButton(enabled = !busy, onClick = { editing = null; problem = null }) { Text("Cancel") } },
        )
    }

    if (leaving) {
        return AlertDialog(
            onDismissRequest = { leaving = false },
            title = { Text("Your comment is not added yet") },
            text = { Text("Add it now for the family to see, or keep the words here to finish later. They are kept until you add them or rub them out.") },
            confirmButton = {
                Button(enabled = thread?.canAdd == true, onClick = { leaving = false; add() }) { Text("Add it now") }
            },
            dismissButton = { OutlinedButton(onClick = { leaving = false; onClose() }) { Text("Keep it for later") } },
        )
    }

    // Closing with words typed and not added asks first, whether by Done, Back or a tap beside the box.
    val close: () -> Unit = {
        if (!busy) {
            if (draft.isNotBlank() && thread?.canAdd == true) {
                leaving = true
            } else {
                onClose()
            }
        }
    }
    val now = thread
    AlertDialog(
        onDismissRequest = close,
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text("Comments") },
        text = {
            // A lazy list, so a photo with a great many comments opens as quickly as one with a few.
            LazyColumn(Modifier.heightIn(max = 520.dp), state = list, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "intro") {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Hint("Say who is in it, or share a memory. Only signed-in family members see comments.")
                        if (now == null && !asked) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator()
                            Text("Asking the album…")
                        }
                        if (now == null && asked) TryAgain(problem ?: "The comments could not be fetched.") { again++ }
                        if (now != null && now.comments.isEmpty()) Text("No comments yet.")
                    }
                }
                if (now != null) {
                    items(now.comments, key = { "comment-${it.id}" }) { c ->
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(CommentJson.byline(c), style = MaterialTheme.typography.labelMedium)
                            Text(c.body)
                            if (c.canChange) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(enabled = !busy, onClick = { problem = null; editText = c.body; editing = c }) { Text("Change") }
                                    TextButton(enabled = !busy, onClick = { deleting = c }) { Text("Delete") }
                                }
                            }
                        }
                    }
                    item(key = "add") {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (now.canAdd) {
                                OutlinedTextField(
                                    value = draft,
                                    onValueChange = { draft = it.take(CommentJson.MAX); added = false },
                                    label = { Text("Your comment") },
                                    enabled = !busy,
                                    minLines = 2,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Button(modifier = Modifier.fillMaxWidth(), enabled = !busy && draft.isNotBlank(), onClick = { add() }) { Text(if (busy) "Adding…" else "Add comment") }
                            } else {
                                Hint("This photo is in the trash, so it cannot take new comments until it is restored.")
                            }
                            problem?.let { Problem(it) }
                            if (added && problem == null) Said("Comment added.")
                        }
                    }
                }

            }
        },
        confirmButton = { OutlinedButton(enabled = !busy, onClick = close) { Text("Done") } },
    )
}
