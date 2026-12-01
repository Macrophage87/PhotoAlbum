package com.cieply.album

import org.json.JSONObject

/**
 * The rules of adding photos that need no phone to decide: how long to wait before trying again, what to do when the
 * trip a photo was for has gone, why what is waiting is waiting, and reading what the album says about what it took.
 * Kept apart from Android so they are tested on the build machine.
 */

/** What the album says about one photo it took (`/api/photos/status?ids=`). */
data class AlbumState(
    val id: String,
    val status: String,
    val error: String?,
    /** In the album's trash: taken out since it was added. */
    val trashed: Boolean,
    val tripTitle: String?,
    val tripSlug: String?,
    val tripId: String? = null,
    /**
     * The album found it was a picture it already had, in another file, and folded it into that one: its id, and which
     * details this file added to it ("date", "place", …; empty when it had them all). Null for any other photo.
     */
    val mergedInto: String? = null,
    val mergedDetails: List<String>? = null,
)

/** Why what is waiting has not gone yet, as the screen says it. */
enum class WaitReason {
    /** Nothing is waiting. */
    NONE,

    /** One is being sent now; the others go after it. */
    IN_TURN,

    /** The phone has a connection and nothing has stopped it: the sender is starting, or about to try again. */
    STARTING,
    NO_INTERNET,

    /** "Add on Wi-Fi only" is on and the phone is on mobile data. */
    WIFI_ONLY,

    /** Only photos added by themselves are waiting, and they wait for Wi-Fi. */
    AUTO_WIFI,

    /** The album could not be reached, or was in trouble, at the last try. */
    ALBUM_TROUBLE,

    /** The album says this app is too old. */
    UPDATE_NEEDED,

    /** The album said at the last try that its storage is full: nothing goes until somebody makes room. */
    ALBUM_FULL,
}

object UploadRules {
    /** How many times Android may stop the sender part way through one file before its line says what helps. */
    const val CUTOFFS_BEFORE_NOTE = 3

    const val CUT_OFF_NOTE = "Android keeps stopping this one part way. It will carry on by itself. To help it, connect to Wi-Fi and keep the app open until it is added."

    /** The most photos the album answers about in one `/api/photos/status` question. */
    const val STATUS_BATCH = 200

    /**
     * The album's ids for every line it has taken (sent, or found it already had), in groups it answers about at once,
     * newest group last: none is left out, so none waits for ever for its answer.
     */
    fun statusBatches(items: List<QueueItem>): List<List<String>> =
        items.filter { it.state == ItemState.SENT || it.state == ItemState.ALREADY }
            .mapNotNull { it.photoId }.distinct().chunked(STATUS_BATCH)

    /** The first wait after the album could not be reached, and the longest: never hours, whatever has happened. */
    const val FIRST_RETRY_SECONDS = 30L
    const val LONGEST_RETRY_SECONDS = 5 * 60L

    /** How long to wait before the `round`th try again in a row (1 for the first): 30 s, 1, 2, 4, then 5 minutes. */
    fun retryDelaySeconds(round: Int): Long {
        val doublings = (round - 1).coerceIn(0, 10)
        return (FIRST_RETRY_SECONDS shl doublings).coerceAtMost(LONGEST_RETRY_SECONDS)
    }

    /**
     * The same file without the trip, activity or collection the album says is no longer there (`code`, as the
     * upload route names it), with a note saying so; null when there is nothing to take off, so it is not tried
     * again the same way for ever.
     */
    fun withoutMissing(item: QueueItem, code: String?): QueueItem? = when (code) {
        "trip-missing" -> if (item.tripId == null && item.outingId == null) null else item.copy(
            tripId = null,
            tripTitle = null,
            outingId = null,
            outingTitle = null,
            note = "The trip it was for${item.tripTitle?.let { ", $it," } ?: ""} is no longer in the album, so it is being added by its date instead.",
        )
        "activity-missing" -> if (item.outingId == null) null else item.copy(
            outingId = null,
            outingTitle = null,
            note = "The activity it was for${item.outingTitle?.let { ", $it," } ?: ""} is no longer in the album, so it is being added without it.",
        )
        "collection-missing" -> if (item.collectionId == null) null else item.copy(
            collectionId = null,
            collectionTitle = null,
            note = "The collection it was for${item.collectionTitle?.let { ", $it," } ?: ""} is no longer in the album, so it is being added without it.",
        )
        else -> null
    }

    /** What a line says when the album took the file but could not make a picture of it. */
    fun unreadable(error: String?): String {
        val why = error?.trim()?.trimEnd('.')?.takeIf { it.isNotEmpty() }
        return "Not added: the album could not read this file" + (if (why != null) " ($why)." else ".") +
            " Tap \"Try again\" to send it once more. If it still fails, the file may be damaged."
    }

    /**
     * What a line says once the album has folded the photo into the same picture it already had, in the website's words:
     * which of the details it was missing this file gave it.
     */
    fun mergedLine(details: List<String>): String {
        val date = "date" in details
        val place = "place" in details
        return when {
            date && place -> "Added its date and place."
            date -> "Added its date."
            place -> "Added its place."
            details.isNotEmpty() -> "Added its details."
            else -> "It already had its date and place."
        }
    }

    /** The album's answer to `/api/photos/status?ids=`, by photo id. */
    fun statuses(body: String): Map<String, AlbumState> {
        val photos = JSONObject(body).getJSONArray("photos")
        val out = HashMap<String, AlbumState>()
        for (i in 0 until photos.length()) {
            val p = photos.getJSONObject(i)
            val trip = p.optJSONObject("trip")
            val id = p.getString("id")
            out[id] = AlbumState(
                id = id,
                status = p.getString("status"),
                error = if (p.isNull("error")) null else p.optString("error").takeIf { it.isNotBlank() },
                trashed = p.optBoolean("trashed", false),
                tripTitle = trip?.optString("title")?.takeIf { it.isNotBlank() },
                tripSlug = trip?.optString("slug")?.takeIf { it.isNotBlank() },
                tripId = trip?.optString("id")?.takeIf { it.isNotBlank() },
                mergedInto = p.optJSONObject("merged")?.optString("into")?.takeIf { it.isNotBlank() },
                mergedDetails = p.optJSONObject("merged")?.let { m ->
                    val d = m.optJSONArray("details")
                    (0 until (d?.length() ?: 0)).map { d!!.getString(it) }
                },
            )
        }
        return out
    }

    /**
     * Why what is waiting is waiting. `waitingAuto` and `waitingChosen` count the lines found by themselves and chosen
     * by the member; `online` is whether the phone has a working connection, `metered` whether it costs by the amount
     * (mobile data); `trouble` whether the last try could not reach the album; `full` whether it said it is full.
     */
    fun waitReason(
        waitingChosen: Int,
        waitingAuto: Int,
        sending: Boolean,
        online: Boolean,
        metered: Boolean,
        wifiOnly: Boolean,
        autoMobileData: Boolean,
        trouble: Boolean,
        updateNeeded: Boolean,
        full: Boolean = false,
    ): WaitReason = when {
        waitingChosen + waitingAuto == 0 && !sending -> WaitReason.NONE
        updateNeeded -> WaitReason.UPDATE_NEEDED
        sending -> WaitReason.IN_TURN
        full -> WaitReason.ALBUM_FULL
        !online -> WaitReason.NO_INTERNET
        metered && wifiOnly -> WaitReason.WIFI_ONLY
        metered && waitingChosen == 0 && !autoMobileData -> WaitReason.AUTO_WIFI
        trouble -> WaitReason.ALBUM_TROUBLE
        else -> WaitReason.STARTING
    }

    /**
     * The reason in words, with what to do about it; null when there is nothing to say. `admin` is who looks after
     * the album, as the screen calls them.
     */
    fun waitWords(reason: WaitReason, admin: String = "the person who looks after the album"): String? = when (reason) {
        WaitReason.NONE -> null
        WaitReason.IN_TURN -> "They are added one at a time. The rest wait their turn."
        WaitReason.STARTING -> "Starting to add them. If nothing changes in a minute, tap \"Try now\"."
        WaitReason.NO_INTERNET -> "This phone has no internet just now, so nothing can be added. They go by themselves once it has: check that Wi-Fi or mobile data is on."
        WaitReason.WIFI_ONLY -> "Waiting for Wi-Fi, because \"Add on Wi-Fi only\" is on and this phone is using mobile data. Connect to Wi-Fi, or switch that off below."
        WaitReason.AUTO_WIFI -> "The photos added by themselves wait for Wi-Fi. They go once this phone is on Wi-Fi, or allow mobile data for them in Settings."
        WaitReason.ALBUM_TROUBLE -> "The album could not be reached at the last try. The app tries again by itself every few minutes. Tap \"Try now\" to try straight away."
        WaitReason.UPDATE_NEEDED -> "The app needs updating before anything more can be added. Nothing waiting is lost."
        WaitReason.ALBUM_FULL -> "The album is full. Nothing more can be added until $admin makes room. Nothing waiting is lost: once there is room, open the app and they will be added."
    }
}
