package com.cieply.album

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * The arithmetic of recording an activity's route, kept apart from Android so it is tested on the build machine: the
 * file the points are written to as they come, which fixes are kept, how far and how long, and the GPX file the
 * album's route import reads.
 */

/** One position from the phone: when (ms since 1970), where, how high (metres) and how sure (metres), where known. */
data class Fix(val t: Long, val lat: Double, val lng: Double, val ele: Double? = null, val accuracy: Float? = null)

/** Whether a recording is going, paused, or over. */
enum class RecordingState { RECORDING, PAUSED, STOPPED }

/**
 * A recording as its file tells it. `segments` are the stretches between pauses, so no distance is counted for the
 * way from where it was paused to where it was taken up again. `activeMs` is the time spent recording, pauses left out,
 * up to the last thing the file says (a recording still going adds the time since then itself, see `activeMsAt`).
 */
data class Recorded(
    val state: RecordingState,
    val startedAt: Long,
    val segments: List<List<Fix>>,
    val activeMs: Long,
    /** When the current stretch began, while it is recording; null while paused or stopped. */
    val runningSince: Long?,
    val endedAt: Long?,
    /**
     * The time of the last thing the file says: the moment a recording cut short (the phone stopped the app) is
     * known to have still been going.
     */
    val lastAt: Long = startedAt,
    /**
     * Paused by the phone and not by the member (the app was stopped while recording, or Android would not let the
     * recording carry on in the background), and not taken up again since: it carries on the next time it can.
     */
    val interrupted: Boolean = false,
) {
    val points: Int get() = segments.sumOf { it.size }
    val distanceM: Double get() = Route.distanceM(segments)
    val first: Fix? get() = segments.firstOrNull { it.isNotEmpty() }?.first()
    val last: Fix? get() = segments.lastOrNull { it.isNotEmpty() }?.last()

    /** The time spent recording as of `now`. */
    fun activeMsAt(now: Long): Long = activeMs + (runningSince?.let { max(0L, now - it) } ?: 0L)
}

/**
 * Decides which fixes are kept. A fix less sure than `maxAccuracyM` is dropped; so is one that would mean moving
 * faster than `maxSpeedMs` from the last kept one (a jump: the phone briefly placing itself across town). Several
 * jumps in a row that agree with each other are believed instead, since then it was the last kept fix that was wrong,
 * or the phone really did move (a train, a gap in the signal). A fix a step or two from the last kept one, soon after
 * it, adds nothing but bulk while standing still, so it is left out too.
 */
class FixFilter(
    private val maxAccuracyM: Float = 30f,
    private val maxSpeedMs: Double = 70.0,
    private val minStepM: Double = 3.0,
    private val minStepMs: Long = 30_000,
    private val believeAfter: Int = 4,
) {
    enum class Verdict { KEEP, INACCURATE, JUMP, STILL, OLD }

    private var last: Fix? = null
    private var jumps = ArrayList<Fix>()

    /** Starts afresh from a kept fix, as when a recording is taken up again from its file. */
    fun resumeFrom(fix: Fix?) {
        last = fix
        jumps.clear()
    }

    fun judge(fix: Fix): Verdict {
        val acc = fix.accuracy
        if (acc != null && acc > maxAccuracyM) return Verdict.INACCURATE
        if (!fix.lat.isFinite() || !fix.lng.isFinite() || fix.lat !in -90.0..90.0 || fix.lng !in -180.0..180.0) return Verdict.INACCURATE
        val before = last ?: return keep(fix)
        if (fix.t <= before.t) return Verdict.OLD
        val metres = Route.metres(before, fix)
        val seconds = (fix.t - before.t) / 1000.0
        // The two fixes' own uncertainty is allowed for, so a sure fix after a vaguer one is not taken for a jump.
        val slack = (acc ?: 0f) + (before.accuracy ?: 0f)
        if (metres - slack > max(maxSpeedMs * seconds, 50.0)) {
            val agreeing = jumps.lastOrNull()?.let { prev -> fix.t > prev.t && Route.metres(prev, fix) <= max(maxSpeedMs * (fix.t - prev.t) / 1000.0, 50.0) + slack } ?: true
            if (!agreeing) jumps.clear()
            jumps.add(fix)
            if (jumps.size >= believeAfter) return keep(fix)
            return Verdict.JUMP
        }
        if (metres < minStepM && fix.t - before.t < minStepMs) {
            jumps.clear()
            return Verdict.STILL
        }
        return keep(fix)
    }

    private fun keep(fix: Fix): Verdict {
        last = fix
        jumps.clear()
        return Verdict.KEEP
    }
}

object Route {
    /** The longest a recording goes on: one left running by mistake stops by itself rather than flattening the battery. */
    const val CAP_MS: Long = 12L * 60 * 60 * 1000

    private const val EARTH_M = 6_371_008.8

    /** The distance between two fixes along the ground, in metres. */
    fun metres(a: Fix, b: Fix): Double {
        val p1 = Math.toRadians(a.lat)
        val p2 = Math.toRadians(b.lat)
        val dp = p2 - p1
        val dl = Math.toRadians(b.lng - a.lng)
        val h = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2)
        return 2 * EARTH_M * asin(sqrt(h.coerceIn(0.0, 1.0)))
    }

    /** How far the route went: each stretch along its points, and nothing across a pause. */
    fun distanceM(segments: List<List<Fix>>): Double = segments.sumOf { seg -> seg.zipWithNext { a, b -> metres(a, b) }.sum() }

    // The file a recording is written to, a line at a time as it happens, so that what was recorded is kept whatever
    // becomes of the app. A line cut short by the phone dying mid-write is skipped when it is read back.

    fun startLine(t: Long): String = "start $t"
    fun pauseLine(t: Long): String = "pause $t"

    /** A pause the phone made by itself. Written down, so it is still known after the app has been stopped. */
    fun autoPauseLine(t: Long): String = "pause $t auto"
    fun resumeLine(t: Long): String = "resume $t"
    fun stopLine(t: Long): String = "stop $t"

    fun fixLine(f: Fix): String = String.format(
        Locale.US, "p %d %.7f %.7f %s %s", f.t, f.lat, f.lng,
        f.ele?.let { String.format(Locale.US, "%.1f", it) } ?: "-",
        f.accuracy?.let { String.format(Locale.US, "%.1f", it) } ?: "-",
    )

    /** A recording's file, read. Null when it holds no recording (empty, or never started). */
    fun read(text: String): Recorded? {
        var startedAt: Long? = null
        var state = RecordingState.STOPPED
        var runningSince: Long? = null
        var activeMs = 0L
        var lastAt = 0L
        var endedAt: Long? = null
        var interrupted = false
        val segments = ArrayList<MutableList<Fix>>()
        for (raw in text.lineSequence()) {
            val parts = raw.trim().split(' ')
            val t = parts.getOrNull(1)?.toLongOrNull() ?: continue
            when (parts[0]) {
                "start" -> if (startedAt == null) {
                    startedAt = t
                    state = RecordingState.RECORDING
                    runningSince = t
                    segments.add(ArrayList())
                }
                "pause" -> if (state == RecordingState.RECORDING) {
                    activeMs += max(0L, t - (runningSince ?: t))
                    runningSince = null
                    state = RecordingState.PAUSED
                    interrupted = parts.getOrNull(2) == "auto"
                } else if (state == RecordingState.PAUSED) {
                    // Paused again while paused: the member's own pause over the phone's, which then stays paused.
                    interrupted = parts.getOrNull(2) == "auto"
                }
                "resume" -> if (state == RecordingState.PAUSED) {
                    runningSince = t
                    state = RecordingState.RECORDING
                    interrupted = false
                    segments.add(ArrayList())
                }
                "stop" -> if (startedAt != null && state != RecordingState.STOPPED) {
                    if (state == RecordingState.RECORDING) activeMs += max(0L, t - (runningSince ?: t))
                    runningSince = null
                    state = RecordingState.STOPPED
                    interrupted = false
                    endedAt = t
                }
                "p" -> if (state == RecordingState.RECORDING && parts.size >= 6) {
                    val lat = parts[2].toDoubleOrNull()
                    val lng = parts[3].toDoubleOrNull()
                    if (lat != null && lng != null) segments.last().add(Fix(t, lat, lng, parts[4].toDoubleOrNull(), parts[5].toFloatOrNull()))
                }
            }
            if (startedAt != null) lastAt = max(lastAt, t)
        }
        val began = startedAt ?: return null
        return Recorded(state, began, segments.filter { it.isNotEmpty() }, activeMs, runningSince, endedAt ?: if (state == RecordingState.STOPPED) lastAt else null, max(lastAt, began), interrupted)
    }

    private val gpxTime: DateTimeFormatter = DateTimeFormatter.ISO_INSTANT

    private fun escape(s: String): String = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    /**
     * The album's word for a kind of activity, as written in a GPX file's <type> so the album's import
     * (src/lib/tracks/sport.ts) reads it back as that kind. Null for the kinds it cannot be told this way: the album
     * then tells it from the speed, as for any file.
     */
    fun gpxType(kind: String?): String? = when (kind) {
        "HIKE" -> "hiking"
        "BIKE" -> "cycling"
        "RUN" -> "running"
        "KAYAK" -> "kayaking"
        "BOAT" -> "boating"
        "DRIVE" -> "driving"
        else -> null
    }

    /** The kinds a recorded route can be sent as, in the album's words, with what to call them. */
    val KINDS: List<OutingKind> = listOf(
        OutingKind("HIKE", "Walk or hike"),
        OutingKind("BIKE", "Bike ride"),
        OutingKind("RUN", "Run"),
        OutingKind("KAYAK", "Kayak or paddle"),
        OutingKind("BOAT", "Boat"),
        OutingKind("DRIVE", "Drive"),
    )

    /** The route as a GPX 1.1 file: one track, one segment for each stretch between pauses, every time in UTC. */
    fun gpx(name: String, kind: String?, segments: List<List<Fix>>): String {
        val out = StringBuilder()
        out.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
        out.append("<gpx version=\"1.1\" creator=\"Family Album for Android\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n")
        out.append("  <trk>\n")
        out.append("    <name>").append(escape(name)).append("</name>\n")
        gpxType(kind)?.let { out.append("    <type>").append(it).append("</type>\n") }
        for (seg in segments) {
            if (seg.isEmpty()) continue
            out.append("    <trkseg>\n")
            for (f in seg) {
                out.append(String.format(Locale.US, "      <trkpt lat=\"%.7f\" lon=\"%.7f\">", f.lat, f.lng))
                f.ele?.let { out.append(String.format(Locale.US, "<ele>%.1f</ele>", it)) }
                out.append("<time>").append(gpxTime.format(Instant.ofEpochMilli(f.t))).append("</time></trkpt>\n")
            }
            out.append("    </trkseg>\n")
        }
        out.append("  </trk>\n")
        out.append("</gpx>\n")
        return out.toString()
    }

    /** "2.04 miles (3.28 km)": the album shows miles, and some of the family think in kilometres. */
    fun distanceLine(metres: Double): String {
        val miles = metres / 1609.344
        val km = metres / 1000
        val mi = String.format(Locale.US, if (miles >= 10) "%.1f" else "%.2f", miles)
        return "$mi ${if (mi == "1.00") "mile" else "miles"} (${String.format(Locale.US, if (km >= 10) "%.1f" else "%.2f", km)} km)"
    }

    /** "1 hour 5 minutes", "12 minutes", "40 seconds". */
    fun durationLine(ms: Long): String {
        val s = max(0L, ms) / 1000
        val h = s / 3600
        val m = (s % 3600) / 60
        fun unit(n: Long, word: String) = "$n $word${if (n == 1L) "" else "s"}"
        return when {
            h > 0 && m > 0 -> "${unit(h, "hour")} ${unit(m, "minute")}"
            h > 0 -> unit(h, "hour")
            m > 0 -> unit(m, "minute")
            else -> unit(s, "second")
        }
    }

    /** A first title for the activity the route becomes: its kind and its day, like "Bike ride on Nov 29". */
    fun title(kindLabel: String?, startMs: Long, zone: ZoneId): String {
        val day = Instant.ofEpochMilli(startMs).atZone(zone).format(DateTimeFormatter.ofPattern("MMM d", Locale.US))
        return "${kindLabel ?: "Activity"} on $day"
    }

    /** The file the album is sent: named for the day and time it began, which the album shows nowhere but its import. */
    fun fileName(startMs: Long, zone: ZoneId): String =
        "route-" + Instant.ofEpochMilli(startMs).atZone(zone).format(DateTimeFormatter.ofPattern("yyyy-MM-dd-HHmm", Locale.US)) + ".gpx"

    /** Whether a recording has gone on as long as it may. */
    fun overCap(activeMs: Long): Boolean = activeMs >= CAP_MS
}

