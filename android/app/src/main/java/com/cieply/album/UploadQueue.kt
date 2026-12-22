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
    /**
     * Something the member should know about this file that outlasts one try: that its trip no longer exists so it
     * was added by its date, or that Android keeps cutting a big video off. Written to be shown as it is.
     */
    val note: String? = null,
    /** How many times Android stopped the sender part way through this file. Not the file's fault, so never a failure. */
    val cutoffs: Int = 0,
    /** Once the album has it: how its reading went ("READY", or still "PENDING"/"PROCESSING"), as the album last said. */
    val albumStatus: String? = null,
    /** Once the album has read it: the trip it is on (title and address), or null for none yet. */
    val placedIn: String? = null,
    val placedSlug: String? = null,
    val placedTripId: String? = null,
    /**
     * Set when the album found this was a picture it already had, in another file, and added this file's details to
     * that one instead of keeping a second copy: what it added, as shown. Still in the album, so still sent.
     */
    val merged: String? = null,
    /**
     * Chosen with Android's photo picker ("From Google Photos"): read through the picker's own address, which may be
     * a photo kept only in the cloud. Its place is what the member let the picker hand over, so it is sent as it is.
     */
    val picked: Boolean = false,
)

/** Whether the album has finished reading this one, so its line can say where it went. */
val QueueItem.settled: Boolean get() = albumStatus == "READY"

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
                    .put("stumbles", item.stumbles)
                    .put("note", item.note ?: JSONObject.NULL)
                    .put("cutoffs", item.cutoffs)
                    .put("albumStatus", item.albumStatus ?: JSONObject.NULL)
                    .put("placedIn", item.placedIn ?: JSONObject.NULL)
                    .put("placedSlug", item.placedSlug ?: JSONObject.NULL)
                    .put("placedTripId", item.placedTripId ?: JSONObject.NULL)
                    .put("merged", item.merged ?: JSONObject.NULL)
                    .put("picked", item.picked),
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
                    note = if (o.isNull("note")) null else o.getString("note"),
                    cutoffs = o.optInt("cutoffs", 0),
                    albumStatus = if (o.isNull("albumStatus")) null else o.getString("albumStatus"),
                    placedIn = if (o.isNull("placedIn")) null else o.getString("placedIn"),
                    placedSlug = if (o.isNull("placedSlug")) null else o.getString("placedSlug"),
                    placedTripId = if (o.isNull("placedTripId")) null else o.getString("placedTripId"),
                    merged = if (o.isNull("merged")) null else o.getString("merged"),
                    picked = o.optBoolean("picked", false),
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
    fun finish(id: String, state: ItemState, message: String? = null, photoId: String? = null, albumStatus: String? = null) = synchronized(lock) {
        val item = current.items.firstOrNull { it.id == id } ?: return@synchronized
        // Sent again, it is read again: what the album said about it before no longer stands. Once the album has it,
        // the note that Android kept stopping it is over with too.
        val inAlbumNow = state == ItemState.SENT || state == ItemState.ALREADY
        // (Also its earlier wording, which a queue saved by an older version of the app may still hold.)
        val cutOffNote = item.note == UploadRules.CUT_OFF_NOTE || item.note?.startsWith("This is a big file, and Android keeps stopping it") == true
        val note = if (inAlbumNow && cutOffNote) null else item.note
        val done = item.copy(state = state, message = message, photoId = photoId ?: item.photoId, albumStatus = albumStatus, placedIn = null, placedSlug = null, placedTripId = null, note = note)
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
        // To the back, so the files behind it go first rather than waiting on its luck.
        save(current.copy(items = current.items.filter { it.id != id } + again))
        again.stumbles
    }

    /**
     * Notes that Android stopped the sender part way through this file (its time was up, or the phone needed the
     * room), and puts it at the back of the queue to wait: the files behind it go next instead of waiting on it.
     * After a few times a note says what helps. Returns how many times it has happened.
     */
    fun cutOff(id: String): Int = synchronized(lock) {
        val item = current.items.firstOrNull { it.id == id } ?: return@synchronized 0
        val times = item.cutoffs + 1
        val note = if (times >= UploadRules.CUTOFFS_BEFORE_NOTE) UploadRules.CUT_OFF_NOTE else item.note
        val again = item.copy(state = ItemState.WAITING, cutoffs = times, note = note)
        save(current.copy(items = current.items.filter { it.id != id } + again))
        times
    }

    /**
     * The trip, activity or collection chosen for this file is no longer in the album (`code` says which, as the
     * album named it). It waits to be sent again without it, so the album files it by its date, and its line says so.
     */
    fun refile(id: String, code: String?): Boolean = synchronized(lock) {
        val item = current.items.firstOrNull { it.id == id } ?: return@synchronized false
        val again = UploadRules.withoutMissing(item, code) ?: return@synchronized false
        save(current.copy(items = current.items.map { if (it.id == id) again.copy(state = ItemState.WAITING) else it }))
        true
    }

    /**
     * What the album says now about files it took (`/api/photos/status`): read, where it put it, could not read it,
     * or taken out of the album since. One it could not read is "not added", and one taken out is forgotten, so in
     * both cases the phone's tick goes and it can be chosen again. Ids it did not answer for were deleted for good.
     */
    fun noteAlbum(answers: Map<String, AlbumState>, asked: Set<String>) = synchronized(lock) {
        var sent = current.sent
        val items = ArrayList<QueueItem>()
        var changed = false
        for (item in current.items) {
            val photoId = item.photoId
            if (photoId == null || photoId !in asked || !(item.state == ItemState.SENT || item.state == ItemState.ALREADY)) {
                items.add(item)
                continue
            }
            val said = answers[photoId]
            when {
                said == null || said.trashed -> {
                    sent = sent - item.key
                    changed = true
                }
                said.status == "FAILED" -> {
                    sent = sent - item.key
                    items.add(item.copy(state = ItemState.FAILED, albumStatus = "FAILED", message = UploadRules.unreadable(said.error)))
                    changed = true
                }
                else -> {
                    // Folded into the same picture the album already had: in the album all the same (its key stays sent),
                    // now under that photo's id, and its line says so in its own words.
                    val next = item.copy(
                        albumStatus = said.status, placedIn = said.tripTitle, placedSlug = said.tripSlug, placedTripId = said.tripId,
                        photoId = said.mergedInto ?: item.photoId,
                        merged = said.mergedDetails?.let { UploadRules.mergedLine(it) } ?: item.merged,
                    )
                    if (next != item) changed = true
                    items.add(next)
                }
            }
        }
        if (changed) save(QueueFile(items, sent))
    }

    /** Lets the phone choose this file again: the member says the album no longer has it. */
    fun forgetSent(key: String) = synchronized(lock) {
        if (key in current.sent) save(current.copy(sent = current.sent - key))
    }

    /** Drops these lines, if they are not being sent at this moment. Returns how many went. */
    fun drop(ids: Set<String>): Int = synchronized(lock) {
        val going = current.items.filter { it.id in ids && it.state != ItemState.SENDING }.map { it.id }.toSet()
        if (going.isNotEmpty()) save(current.copy(items = current.items.filter { it.id !in going }))
        going.size
    }

    /** Stops everything still waiting: those lines go, and nothing of them reaches the album. Returns how many. */
    fun dropWaiting(): Int = synchronized(lock) { drop(current.items.filter { it.state == ItemState.WAITING }.map { it.id }.toSet()) }

    /** Drops the lines that ended without being added. Returns how many. */
    fun dropFailed(): Int = synchronized(lock) { drop(current.items.filter { it.state == ItemState.FAILED }.map { it.id }.toSet()) }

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
            save(current.copy(items = current.items.map { if (it.state == ItemState.FAILED) it.copy(state = ItemState.WAITING, message = null, stumbles = 0, cutoffs = 0, albumStatus = null) else it }))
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
