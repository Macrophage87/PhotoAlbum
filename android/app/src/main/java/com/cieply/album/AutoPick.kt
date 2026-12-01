package com.cieply.album

import org.json.JSONObject

/**
 * The rules of sending new photos and videos by themselves, kept apart from Android so they are tested on the build
 * machine. AutoUpload.kt does the looking and the queueing; this decides what to queue.
 */

/**
 * One item found in the library: which file it is, and when the library gained it (seconds, as MediaStore keeps it).
 * `key` is the file as the queue knows it (its name, size and when it was last changed), which changes when the file
 * is edited or finished late. `id` is the library's own entry for it, which does not: it is what "already dealt with"
 * is remembered by, so a photo edited after it was added to the album is not added a second time.
 */
data class Found(val key: String, val addedSeconds: Long, val id: String = key)

/**
 * What automatic sending remembers between looks.
 * `since` is when the member switched it on: nothing the phone had before then is sent.
 * `seen` is the newest "added" time looked at so far, and `handled` the files already dealt with near it, each with
 * its "added" time, so that one is never queued twice even after its line has left the queue. A file is remembered
 * by its library entry ([Found.id]); what an older version of the app remembered by [Found.key] still counts.
 */
data class AutoState(val since: Long, val seen: Long, val handled: Map<String, Long>) {
    /** The oldest "added" time worth looking at again. */
    val lookFrom: Long get() = maxOf(since, seen - AutoPick.SETTLE_SECONDS)
}

object AutoPick {
    /**
     * How far back each look reaches past the newest item already seen. A video is in the library from when it was
     * started, not finished, and a phone may finish saving one long after a photo taken later; a day covers both.
     */
    const val SETTLE_SECONDS = 24L * 60 * 60

    /** How long a file is left alone after it last changed: the camera, or an editor, may still be writing it. */
    const val QUIET_SECONDS = 60L

    fun start(nowSeconds: Long) = AutoState(since = nowSeconds, seen = nowSeconds, handled = emptyMap())

    /** What the library calls one of its entries, for remembering it by: its number there and when it was added. */
    fun entryId(mediaId: Long, addedSeconds: Long): String = "#$mediaId@$addedSeconds"

    /**
     * Whether a file has been left alone long enough to be whole. One with no "changed" time, or one that says it
     * was changed in the future (a camera with the wrong clock), is taken as it is rather than never sent.
     */
    fun settled(modifiedSeconds: Long?, nowSeconds: Long): Boolean =
        modifiedSeconds == null || modifiedSeconds > nowSeconds || nowSeconds - modifiedSeconds >= QUIET_SECONDS

    /**
     * What to queue from what was found, and what to remember afterwards. A file the album is known to have (`sent`),
     * one already on a line of the queue (`queued`), and one queued by an earlier look are left alone; so is anything
     * added before automatic sending was switched on.
     */
    fun plan(state: AutoState, found: List<Found>, sent: Set<String>, queued: Set<String>): Pair<List<Found>, AutoState> {
        val inReach = found.filter { it.addedSeconds >= state.since && it.addedSeconds >= state.lookFrom }
        val fresh = inReach
            .filter { it.key !in sent && it.key !in queued && it.key !in state.handled && it.id !in state.handled }
            .distinctBy { it.id }
            .distinctBy { it.key }
            .sortedBy { it.addedSeconds }
        val seen = maxOf(state.seen, found.maxOfOrNull { it.addedSeconds } ?: state.seen)
        val keepFrom = maxOf(state.since, seen - SETTLE_SECONDS)
        // Only what a later look could find again is worth remembering: the rest is older than any look reaches.
        // One the member chose by hand (in the album, or on the queue) is remembered too: edited afterwards it is a
        // different file to the queue, but the same photo, and is not to be added a second time by itself.
        val known = inReach.filter { it.key in sent || it.key in queued }
        val handled = (state.handled + (fresh + known).associate { it.id to it.addedSeconds }).filterValues { it >= keepFrom }
        return fresh to AutoState(state.since, seen, handled)
    }

    fun write(state: AutoState): String {
        val handled = JSONObject()
        for ((key, added) in state.handled) handled.put(key, added)
        return JSONObject().put("since", state.since).put("seen", state.seen).put("handled", handled).toString()
    }

    /** Null when nothing is kept, or what is kept will not read: automatic sending then starts again from now. */
    fun read(text: String?): AutoState? = try {
        val o = JSONObject(text ?: "")
        val handled = HashMap<String, Long>()
        val h = o.optJSONObject("handled")
        // One entry that will not read is left out, not the whole of what is remembered.
        if (h != null) for (key in h.keys()) h.optLong(key, Long.MIN_VALUE).takeIf { it != Long.MIN_VALUE }?.let { handled[key] = it }
        AutoState(o.getLong("since"), o.getLong("seen"), handled)
    } catch (e: Exception) {
        null
    }

    /**
     * Whether a file in this folder of the library (MediaStore's relative path, such as "DCIM/Camera/") is one the
     * member took with the phone's camera. Only the camera's own folders count: "DCIM/Camera" (and what the camera keeps
     * inside it), and the numbered folders of the cameras that follow the old standard ("DCIM/100ANDRO", "DCIM/100MEDIA").
     * Every other folder under DCIM, and DCIM itself, belongs to another app
     * (Facebook, Snapchat, Google Photos' "Restored", an editor's or a scanner's), and so do screenshots, screen
     * recordings, downloads and pictures that came in by WhatsApp or Messages: not what anybody means by "my new photos".
     */
    fun isCameraFolder(relativePath: String?): Boolean {
        val path = relativePath?.trim()?.trimStart('/') ?: return false
        if (!path.startsWith("DCIM/", ignoreCase = true)) return false
        val parts = path.split('/').filter { it.isNotEmpty() }
        // Hidden folders hold what a gallery has thrown away (Samsung's ".Trash") or hidden on purpose.
        if (parts.any { it.startsWith(".") }) return false
        if (parts.any { part ->
                val p = part.lowercase()
                p.contains("screenshot") || p.contains("screen recording") || p.contains("screenrecord") || p.contains("screen_record")
            }
        ) return false
        if (parts.size < 2) return false
        val folder = parts[1]
        return folder.equals("Camera", ignoreCase = true) || CAMERA_NUMBERED.matches(folder)
    }

    /** The standard's camera folders: three digits, then five letters, digits or underscores ("100ANDRO", "101MSDCF"). */
    private val CAMERA_NUMBERED = Regex("^[1-9][0-9]{2}[A-Za-z0-9_]{5}$")
}
