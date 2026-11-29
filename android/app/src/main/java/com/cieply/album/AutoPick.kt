package com.cieply.album

import org.json.JSONObject

/**
 * The rules of sending new photos and videos by themselves, kept apart from Android so they are tested on the build
 * machine. AutoUpload.kt does the looking and the queueing; this decides what to queue.
 */

/** One item found in the library: which file it is, and when the library gained it (seconds, as MediaStore keeps it). */
data class Found(val key: String, val addedSeconds: Long)

/**
 * What automatic sending remembers between looks.
 * `since` is when the member switched it on: nothing the phone had before then is sent.
 * `seen` is the newest "added" time looked at so far, and `handled` the files already dealt with near it, each with
 * its "added" time, so that one is never queued twice even after its line has left the queue.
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

    fun start(nowSeconds: Long) = AutoState(since = nowSeconds, seen = nowSeconds, handled = emptyMap())

    /**
     * What to queue from what was found, and what to remember afterwards. A file the album is known to have (`sent`),
     * one already on a line of the queue (`queued`), and one queued by an earlier look are left alone; so is anything
     * added before automatic sending was switched on.
     */
    fun plan(state: AutoState, found: List<Found>, sent: Set<String>, queued: Set<String>): Pair<List<Found>, AutoState> {
        val fresh = found
            .filter { it.addedSeconds >= state.since && it.addedSeconds >= state.lookFrom }
            .filter { it.key !in sent && it.key !in queued && it.key !in state.handled }
            .distinctBy { it.key }
            .sortedBy { it.addedSeconds }
        val seen = maxOf(state.seen, found.maxOfOrNull { it.addedSeconds } ?: state.seen)
        val keepFrom = maxOf(state.since, seen - SETTLE_SECONDS)
        // Only what a later look could find again is worth remembering: the rest is older than any look reaches.
        val handled = (state.handled + fresh.associate { it.key to it.addedSeconds }).filterValues { it >= keepFrom }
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
        if (h != null) for (key in h.keys()) handled[key] = h.getLong(key)
        AutoState(o.getLong("since"), o.getLong("seen"), handled)
    } catch (e: Exception) {
        null
    }

    /**
     * Whether a file in this folder of the library (MediaStore's relative path, such as "DCIM/Camera/") is one the
     * member took. Only the camera's folders count: screenshots, screen recordings, downloads and pictures that came
     * in by WhatsApp or Messages are not what anybody means by "my new photos".
     */
    fun isCameraFolder(relativePath: String?): Boolean {
        val path = relativePath?.trim()?.trimStart('/') ?: return false
        if (!path.startsWith("DCIM/", ignoreCase = true)) return false
        val parts = path.split('/').filter { it.isNotEmpty() }
        // Hidden folders hold what a gallery has thrown away (Samsung's ".Trash") or hidden on purpose.
        if (parts.any { it.startsWith(".") }) return false
        return parts.none { part ->
            val p = part.lowercase()
            p.contains("screenshot") || p.contains("screen recording") || p.contains("screenrecord") || p.contains("screen_record")
        }
    }
}
