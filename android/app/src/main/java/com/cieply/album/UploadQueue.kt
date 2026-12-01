package com.cieply.album

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** How far one queued file has got. */
enum class ItemState {
    WAITING, SENDING, SENT, ALREADY, FAILED,

    /** A video too big or too long for the album to keep: it goes on YouTube, and its link is added instead. */
    TOO_BIG,

    /** Its YouTube link is in the album. */
    LINKED,
}

/** One file to add to the album: chosen by the member, or found by "Add new photos by themselves". */
data class QueueItem(
    val id: String,
    /** The library's address for the file. */
    val uri: String,
    val video: Boolean,
    val name: String,
    /** Which file on this phone it is: see [Helpers.fileKey]. */
    val key: String,
    val bytes: Long?,
    val lastModifiedMs: Long?,
    val state: ItemState = ItemState.WAITING,
    /** The reason it failed, or a note such as who added it first, written to be shown as it is. */
    val message: String? = null,
    /** The album's id for it once the album has it. */
    val photoId: String? = null,
    val attempts: Int = 0,
    /** The trip the member chose for it; null leaves the album to file it by its date. */
    val tripId: String? = null,
    val tripTitle: String? = null,
    /** The activity and the collection the member chose for it, when they chose any. */
    val outingId: String? = null,
    val outingTitle: String? = null,
    val collectionId: String? = null,
    val collectionTitle: String? = null,
    /** When it was taken, as the phone has it: the day a YouTube link for it is filed under. */
    val takenMs: Long? = null,
    /**
     * Queued by "Add new photos by themselves" rather than chosen by the member: it waits for Wi-Fi unless the member
     * has said mobile data may be used for these too.
     */
    val auto: Boolean = false,
    /**
     * How many times sending it has broken off part way while the album could be reached: after a few, the trouble
     * is taken to be the file's own, and it is set aside so that the files behind it can go.
     */
    val stumbles: Int = 0,
)

/** What is kept on disk: the queue, and which of this phone's files the album is known to have. */
data class QueueFile(val items: List<QueueItem>, val sent: Set<String>)

/** The queue's file, written and read. Plain Kotlin, so it is tested on the build machine. */
object QueueJson {
    fun write(file: QueueFile): String {
        val items = JSONArray()
        for (item in file.items) {
            items.put(
                JSONObject()
                    .put("id", item.id)
                    .put("uri", item.uri)
                    .put("video", item.video)
                    .put("name", item.name)
                    .put("key", item.key)
                    .put("bytes", item.bytes ?: JSONObject.NULL)
                    .put("lastModifiedMs", item.lastModifiedMs ?: JSONObject.NULL)
                    .put("state", item.state.name)
                    .put("message", item.message ?: JSONObject.NULL)
                    .put("photoId", item.photoId ?: JSONObject.NULL)
                    .put("attempts", item.attempts)
                    .put("tripId", item.tripId ?: JSONObject.NULL)
                    .put("tripTitle", item.tripTitle ?: JSONObject.NULL)
                    .put("outingId", item.outingId ?: JSONObject.NULL)
                    .put("outingTitle", item.outingTitle ?: JSONObject.NULL)
                    .put("collectionId", item.collectionId ?: JSONObject.NULL)
                    .put("collectionTitle", item.collectionTitle ?: JSONObject.NULL)
                    .put("takenMs", item.takenMs ?: JSONObject.NULL)
                    .put("auto", item.auto)
                    .put("stumbles", item.stumbles),
            )
        }
        return JSONObject().put("items", items).put("sent", JSONArray(file.sent.sorted())).toString()
    }

    /** A file that will not read is an empty queue: nothing in it is worth more than the app starting. */
    fun read(text: String?): QueueFile = try {
        val root = JSONObject(text ?: "")
        val array = root.optJSONArray("items") ?: JSONArray()
        val items = ArrayList<QueueItem>()
        for (i in 0 until array.length()) {
            val o = array.getJSONObject(i)
            val state = try {
                ItemState.valueOf(o.getString("state"))
            } catch (e: IllegalArgumentException) {
                ItemState.WAITING
            }
            items.add(
                QueueItem(
                    id = o.getString("id"),
                    uri = o.getString("uri"),
                    video = o.optBoolean("video", false),
                    name = o.getString("name"),
                    key = o.getString("key"),
                    bytes = if (o.isNull("bytes")) null else o.getLong("bytes"),
                    lastModifiedMs = if (o.isNull("lastModifiedMs")) null else o.getLong("lastModifiedMs"),
                    // One that was mid-flight when the app was stopped starts again; the album recognises a resend.
                    state = if (state == ItemState.SENDING) ItemState.WAITING else state,
                    message = if (o.isNull("message")) null else o.getString("message"),
                    photoId = if (o.isNull("photoId")) null else o.getString("photoId"),
                    attempts = o.optInt("attempts", 0),
                    tripId = if (o.isNull("tripId")) null else o.getString("tripId"),
                    tripTitle = if (o.isNull("tripTitle")) null else o.getString("tripTitle"),
                    // Absent from a queue an older version of the app wrote, which reads as none chosen.
                    outingId = if (o.isNull("outingId")) null else o.getString("outingId"),
                    outingTitle = if (o.isNull("outingTitle")) null else o.getString("outingTitle"),
                    collectionId = if (o.isNull("collectionId")) null else o.getString("collectionId"),
                    collectionTitle = if (o.isNull("collectionTitle")) null else o.getString("collectionTitle"),
                    takenMs = if (o.isNull("takenMs")) null else o.getLong("takenMs"),
                    auto = o.optBoolean("auto", false),
                    stumbles = o.optInt("stumbles", 0),
                ),
            )
        }
        val sentArray = root.optJSONArray("sent") ?: JSONArray()
        val sent = HashSet<String>()
        for (i in 0 until sentArray.length()) sent.add(sentArray.getString(i))
        QueueFile(items, sent)
    } catch (e: Exception) {
        QueueFile(emptyList(), emptySet())
    }
}

/**
 * The files waiting to go to the album, kept on the phone so that they still go after the app is closed or the
 * phone restarted. One for the whole app: the screens watch it, and the background sender works through it.
 */
class UploadQueue private constructor(private val file: File) {
    private val lock = Any()
    private var current: QueueFile = QueueJson.read(if (file.exists()) file.readText() else null)
    private val shown = MutableStateFlow(current)

    /** The queue as it is now, for a screen to watch. */
    val state: StateFlow<QueueFile> get() = shown

    private fun save(next: QueueFile) {
        current = next
        shown.value = next
        // Written beside and renamed over, so a phone that dies mid-write leaves the old queue, not half a one.
        val beside = File(file.parentFile, file.name + ".new")
        beside.writeText(QueueJson.write(next))
        if (!beside.renameTo(file)) {
            file.writeText(QueueJson.write(next))
            beside.delete()
        }
    }

    /**
     * Adds files to send. One already waiting or being sent is not added twice; but one that was waiting only because
     * it was found by itself, and is now chosen by the member, becomes the member's own (with where they chose to put
     * it), so it no longer waits for Wi-Fi. Returns how many were added.
     */
    fun add(items: List<QueueItem>): Int = synchronized(lock) {
        val chosen = items.filter { !it.auto }.map { it.key }.toSet()
        val busy = current.items
            .filter { it.state == ItemState.SENDING || (it.state == ItemState.WAITING && !(it.auto && it.key in chosen)) }
            .map { it.key }.toSet()
        val fresh = items.filter { it.key !in busy }.distinctBy { it.key }
        if (fresh.isNotEmpty()) {
            // A file sent again replaces its old line (a failure tried again, say) rather than sitting beside it.
            val keys = fresh.map { it.key }.toSet()
            save(current.copy(items = current.items.filter { it.key !in keys } + fresh))
        }
        fresh.size
    }

    /**
     * Takes the next waiting file and marks it as being sent. With `includeAuto` false, the files found by "Add new
     * photos by themselves" are passed over: they are waiting for Wi-Fi.
     */
    fun claimNext(includeAuto: Boolean = true): QueueItem? = synchronized(lock) {
        val next = current.items.firstOrNull { it.state == ItemState.WAITING && (includeAuto || !it.auto) } ?: return null
        val claimed = next.copy(state = ItemState.SENDING, attempts = next.attempts + 1, message = null)
        save(current.copy(items = current.items.map { if (it.id == next.id) claimed else it }))
        claimed
    }

    /** Records how one file ended. A file the album has is remembered, so the library can tick it. */
    fun finish(id: String, state: ItemState, message: String? = null, photoId: String? = null) = synchronized(lock) {
        val item = current.items.firstOrNull { it.id == id } ?: return@synchronized
        val done = item.copy(state = state, message = message, photoId = photoId ?: item.photoId)
        val inAlbum = state == ItemState.SENT || state == ItemState.ALREADY || state == ItemState.LINKED
        save(QueueFile(current.items.map { if (it.id == id) done else it }, if (inAlbum) current.sent + item.key else current.sent))
    }

    /**
     * Says, on each waiting file found by "Add new photos by themselves", why it is still waiting. Returns how many
     * there are.
     */
    fun noteHeld(message: String): Int = synchronized(lock) {
        val held = current.items.count { it.state == ItemState.WAITING && it.auto }
        if (current.items.any { it.state == ItemState.WAITING && it.auto && it.message != message }) {
            save(current.copy(items = current.items.map { if (it.state == ItemState.WAITING && it.auto) it.copy(message = message) else it }))
        }
        held
    }

    /**
     * Notes that sending one file broke off part way though the album could be reached, and puts it back to wait.
     * Returns how many times that has now happened to it.
     */
    fun stumbled(id: String): Int = synchronized(lock) {
        val item = current.items.firstOrNull { it.id == id } ?: return@synchronized 0
        val again = item.copy(state = ItemState.WAITING, stumbles = item.stumbles + 1)
        save(current.copy(items = current.items.map { if (it.id == id) again else it }))
        again.stumbles
    }

    /** Puts back whatever was being sent when the sender stopped. */
    fun releaseSending() = synchronized(lock) {
        if (current.items.any { it.state == ItemState.SENDING }) {
            save(current.copy(items = current.items.map { if (it.state == ItemState.SENDING) it.copy(state = ItemState.WAITING) else it }))
        }
    }

    /** Failed files go back to waiting. Returns how many. */
    fun retryFailed(): Int = synchronized(lock) {
        val failed = current.items.count { it.state == ItemState.FAILED }
        if (failed > 0) {
            save(current.copy(items = current.items.map { if (it.state == ItemState.FAILED) it.copy(state = ItemState.WAITING, message = null, stumbles = 0) else it }))
        }
        failed
    }

    /** Drops the lines that are over with (sent, already there, linked). What the album has stays remembered. */
    fun clearFinished() = synchronized(lock) {
        save(current.copy(items = current.items.filter { it.state != ItemState.SENT && it.state != ItemState.ALREADY && it.state != ItemState.LINKED }))
    }

    /** Drops one line: a video the member has decided not to put on YouTube after all. */
    fun remove(id: String) = synchronized(lock) {
        if (current.items.any { it.id == id }) save(current.copy(items = current.items.filter { it.id != id }))
    }

    /** Forgets everything: for signing out, since the next member's album may be another one. */
    fun clear() = synchronized(lock) { save(QueueFile(emptyList(), emptySet())) }

    companion object {
        @Volatile
        private var instance: UploadQueue? = null

        fun get(context: Context): UploadQueue =
            instance ?: synchronized(this) {
                instance ?: UploadQueue(File(context.applicationContext.filesDir, "upload-queue.json")).also { instance = it }
            }

        /** For tests: a queue on a file of the test's choosing. */
        fun on(file: File): UploadQueue = UploadQueue(file)
    }
}
