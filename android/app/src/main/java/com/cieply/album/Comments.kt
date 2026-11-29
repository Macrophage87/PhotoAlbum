package com.cieply.album

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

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

    /** "12 Aug 2025", the day it was written on this phone's calendar; empty when the album sent no date. */
    fun dayLabel(iso: String, zone: ZoneId = ZoneId.systemDefault()): String = try {
        Instant.parse(iso).atZone(zone).format(DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH))
    } catch (e: Exception) {
        ""
    }

    /** "Pat · 12 Aug 2025 · edited": who, when, and whether it was changed since. */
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
    say(if (e is AlbumException) e.message else "Could not reach the album: ${e.message ?: e.javaClass.simpleName}")
    null
}

/** The viewer's Comments button, for the photo on screen: opens its comments. */
@Composable
internal fun CommentsButton(api: AlbumApi, item: AlbumItem) {
    var open by remember(item.id) { mutableStateOf(false) }
    OutlinedButton(border = BorderStroke(1.dp, Color.White), onClick = { open = true }) { Text("Comments", color = Color.White) }
    if (open) CommentsDialog(api, item, onClose = { open = false })
}

/** A photo's comments to read, with a box to add one, and Edit and Delete on those this member may change. */
@Composable
internal fun CommentsDialog(api: AlbumApi, item: AlbumItem, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var thread by remember { mutableStateOf<CommentThread?>(null) }
    var asked by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var draft by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf<Comment?>(null) }
    var editText by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf<Comment?>(null) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(item.id) {
        thread = talking({ problem = it }) { api.comments(item.id) }
        asked = true
    }

    fun act(what: () -> CommentThread, after: () -> Unit = {}) {
        scope.launch {
            busy = true
            val answer = talking({ problem = it }) { what() }
            if (answer != null) {
                thread = answer
                after()
            }
            busy = false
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
            onDismissRequest = { editing = null },
            title = { Text(if (c.mine) "Change your comment" else "Change this comment") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = editText, onValueChange = { editText = it.take(CommentJson.MAX) }, minLines = 3, modifier = Modifier.fillMaxWidth())
                    problem?.let { Text(it, color = Rust) }
                }
            },
            confirmButton = {
                Button(enabled = !busy && editText.isNotBlank(), onClick = { act({ api.editComment(item.id, c.id, editText) }) { editing = null } }) { Text("Save comment") }
            },
            dismissButton = { OutlinedButton(onClick = { editing = null; problem = null }) { Text("Cancel") } },
        )
    }

    val now = thread
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Comments") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Say who is in it, or share a memory. Only signed-in family members see comments.", style = MaterialTheme.typography.bodySmall)
                if (now == null && !asked) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator()
                    Text("Asking the album…")
                }
                if (now != null) {
                    if (now.comments.isEmpty()) Text("No comments yet.")
                    for (c in now.comments) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(CommentJson.byline(c), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodySmall)
                            Text(c.body)
                            if (c.canChange) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(enabled = !busy, onClick = { problem = null; editText = c.body; editing = c }) { Text("Edit") }
                                    TextButton(enabled = !busy, onClick = { deleting = c }) { Text("Delete") }
                                }
                            }
                        }
                    }
                    if (now.canAdd) {
                        OutlinedTextField(value = draft, onValueChange = { draft = it.take(CommentJson.MAX) }, label = { Text("Your comment") }, minLines = 2, modifier = Modifier.fillMaxWidth())
                        Button(modifier = Modifier.fillMaxWidth(), enabled = !busy && draft.isNotBlank(), onClick = { act({ api.addComment(item.id, draft) }) { draft = "" } }) { Text("Add comment") }
                    } else {
                        Text("This photo is in the trash, so it cannot take new comments until it is restored.", style = MaterialTheme.typography.bodySmall)
                    }
                }
                problem?.let { Text(it, color = Rust) }
            }
        },
        confirmButton = { OutlinedButton(onClick = onClose) { Text("Done") } },
    )
}
