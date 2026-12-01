package com.cieply.album

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.zip.ZipInputStream

/*
 * The plain logic behind sending route files to the album: what kind of file one is, Garmin's answers read, and what the
 * file is turned into before it leaves the phone. Nothing here touches Android, so it is all tested on the build
 * machine (TrackFilesTest).
 */

/** The kinds of track file the app can send. The album reads GPX and FIT; a TCX file is turned into GPX first. */
enum class TrackKind { GPX, FIT, TCX }

/** A file ready for the album's track import: its name, its bytes, and the album's word for its kind. */
class PreparedTrack(val fileName: String, val bytes: ByteArray, val hint: String)

/**
 * How an import ended: whether it added anything, what to tell the member, and whether the album read the file to the
 * end (a copy of a track it has is read, and adds nothing); a file that failed may be sent again.
 */
data class ImportOutcome(val added: Boolean, val message: String, val read: Boolean = true)

/** A file could not be read or made ready. The message is written to be shown as it is. */
class TrackFileException(message: String) : Exception(message)

/** One activity as Garmin lists it, reduced to what the "Garmin activities to add" list shows and what sending it needs. */
data class GarminActivity(
    val id: String,
    val name: String,
    /** The day it started, by the clock where it was done ("2025-08-12"), and the minute ("2025-08-12T09:15"). */
    val day: String,
    val start: String,
    /** Garmin's word for its kind ("road_biking"), and that word made readable ("Road biking"). */
    val typeKey: String,
    val kind: String,
    val distanceM: Double?,
    val durationS: Double?,
    /** Whether Garmin says it has a route on a map. Null when Garmin did not say. */
    val hasTrack: Boolean?,
)

object TrackFiles {
    /**
     * More than any real activity's file (a day-long ride recorded every second is a few megabytes); a ZIP that
     * unpacks to more than this is not one of Garmin's. Kept low because the file is held in memory while it is read.
     */
    const val MOST_BYTES = 20L * 1024 * 1024

    /**
     * The most a file picked on the phone may be when it has to be made ready here (heart rate taken out, or a TCX
     * file turned into GPX), which holds it in memory several times over. The website takes larger ones.
     */
    const val MOST_PICKED_BYTES = 64L * 1024 * 1024

    const val TOO_LARGE_TO_PREPARE = "This file is too large to make ready on the phone. Import it on the website instead."

    // ---- What a file is ----

    /**
     * What kind of track file this is, from its first bytes when they say, then its name, then the type the sending
     * app gave it (which is often just "application/octet-stream"). Null when it is none of them.
     */
    fun detect(name: String?, mime: String?, head: ByteArray): TrackKind? {
        if (head.size >= 12 && String(head, 8, 4, Charsets.US_ASCII) == ".FIT") return TrackKind.FIT
        // An even number of bytes, so that a UTF-16 file's last letter is not cut in half.
        val most = minOf(head.size, 4096) and 1.inv()
        val text = String(head, 0, if (utf16(head) != null) most else minOf(head.size, 4096), utf16(head)?.first ?: Charsets.UTF_8).trimStart('\uFEFF', ' ', '\t', '\r', '\n')
        if (text.startsWith("<")) {
            if (Regex("<(?:[\\w.-]+:)?gpx[\\s>]", RegexOption.IGNORE_CASE).containsMatchIn(text)) return TrackKind.GPX
            if (Regex("<(?:[\\w.-]+:)?TrainingCenterDatabase[\\s>]").containsMatchIn(text)) return TrackKind.TCX
        }
        when (name?.substringAfterLast('.', "")?.lowercase(Locale.ROOT)) {
            "gpx" -> return TrackKind.GPX
            "fit" -> return TrackKind.FIT
            "tcx" -> return TrackKind.TCX
        }
        return when (mime?.lowercase(Locale.ROOT)) {
            "application/gpx+xml", "application/gpx" -> TrackKind.GPX
            "application/vnd.garmin.tcx+xml", "application/tcx+xml" -> TrackKind.TCX
            "application/vnd.ant.fit", "application/fit" -> TrackKind.FIT
            else -> null
        }
    }

    /** Whether these first bytes are a ZIP archive's, as Garmin's downloads are. */
    fun isZip(head: ByteArray): Boolean = head.size >= 4 && head[0] == 0x50.toByte() && head[1] == 0x4B.toByte() && head[2] == 0x03.toByte() && head[3] == 0x04.toByte()

    /**
     * The track file inside one of Garmin's downloads, which is a ZIP holding the activity's original file (a FIT for
     * anything a watch recorded). Null when there is none.
     */
    fun unzipTrack(zip: ByteArray): Pair<String, ByteArray>? {
        ZipInputStream(ByteArrayInputStream(zip)).use { input ->
            while (true) {
                val entry = input.nextEntry ?: return null
                if (entry.isDirectory) continue
                val bytes = readAll(input)
                val name = entry.name.substringAfterLast('/')
                if (detect(name, null, bytes.copyOf(minOf(bytes.size, 4096))) != null) return name to bytes
            }
        }
    }

    /** Whether a file of this kind goes to the album just as it is, so that it need not be held in memory at all. */
    fun sentAsItIs(kind: TrackKind, keepHealth: Boolean): Boolean = keepHealth && kind != TrackKind.TCX

    /** All of a file, up to the most any activity's file could be (or `most`, and then `tooLarge` is what is said). */
    fun readAll(
        input: java.io.InputStream,
        most: Long = MOST_BYTES,
        tooLarge: String = "This file is far larger than any activity's route file, so it was not opened.",
    ): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            total += n
            if (total > most) throw TrackFileException(tooLarge)
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }

    /**
     * The file as it goes to the album. Unless the member has chosen to send them, heart rate, cadence and power are
     * taken out first: the album keeps the file, and these say more about somebody's body than about where the family
     * went. A file they cannot be taken out of is not sent at all, rather than sent with them.
     *
     * A GPX file is not always UTF-8 (older programs write ISO-8859-1, some Windows ones UTF-16), and its place names
     * must come through as they were. So one sent with everything in it goes byte for byte; one that is stripped is
     * read as ISO-8859-1, which gives every byte back as it was (the tags looked for are plain ASCII in every
     * encoding but UTF-16), or as UTF-16 when it is that, and written back the same way. A TCX file is read in the
     * encoding it declares, since it is written out anew as UTF-8.
     */
    fun prepare(kind: TrackKind, name: String, bytes: ByteArray, keepHealth: Boolean): PreparedTrack {
        val base = name.substringBeforeLast('.').ifBlank { "route" }
        return when (kind) {
            TrackKind.FIT -> PreparedTrack("$base.fit", if (keepHealth) bytes else Fit.strip(bytes), "fit")
            TrackKind.GPX -> PreparedTrack("$base.gpx", if (keepHealth) bytes else stripGpx(bytes), "gpx")
            TrackKind.TCX -> PreparedTrack("$base.gpx", Tcx.toGpx(xmlText(bytes), base, keepHealth).toByteArray(Charsets.UTF_8), "gpx")
        }
    }

    /** UTF-16 as these bytes are written (which end first, and whether a mark says so), or null when they are not UTF-16. */
    private fun utf16(bytes: ByteArray): Pair<java.nio.charset.Charset, Boolean>? {
        if (bytes.size < 2) return null
        val a = bytes[0].toInt() and 0xFF
        val b = bytes[1].toInt() and 0xFF
        return when {
            a == 0xFE && b == 0xFF -> Charsets.UTF_16BE to true
            a == 0xFF && b == 0xFE -> Charsets.UTF_16LE to true
            // No mark, but "<" written as two bytes.
            a == 0x00 && b == 0x3C -> Charsets.UTF_16BE to false
            a == 0x3C && b == 0x00 -> Charsets.UTF_16LE to false
            else -> null
        }
    }

    private fun stripGpx(bytes: ByteArray): ByteArray {
        val wide = utf16(bytes) ?: return Gpx.strip(String(bytes, Charsets.ISO_8859_1)).toByteArray(Charsets.ISO_8859_1)
        val (charset, marked) = wide
        val skip = if (marked) 2 else 0
        val out = Gpx.strip(String(bytes, skip, bytes.size - skip, charset)).toByteArray(charset)
        return if (marked) bytes.copyOf(2) + out else out
    }

    /** An XML file's text, read in the encoding it declares: UTF-8 when it declares none, or one this phone does not know. */
    internal fun xmlText(bytes: ByteArray): String {
        utf16(bytes)?.let { (charset, marked) ->
            val skip = if (marked) 2 else 0
            return String(bytes, skip, bytes.size - skip, charset)
        }
        if (bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) return String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        val head = String(bytes, 0, minOf(bytes.size, 200), Charsets.ISO_8859_1)
        val declared = Regex("^\\s*<\\?xml[^>]*?\\bencoding\\s*=\\s*[\"']([\\w.:-]+)[\"']").find(head)?.groupValues?.get(1)
        val charset = try {
            if (declared == null) Charsets.UTF_8 else java.nio.charset.Charset.forName(declared)
        } catch (e: Exception) {
            Charsets.UTF_8
        }
        return String(bytes, charset)
    }

    // ---- The album's answers ----

    /** How an import ended, from the album's word on it (see Activities.kt): null while it is still going. */
    fun outcome(state: ImportState): ImportOutcome? {
        if (!state.finished) return null
        val summary = state.summary
        if (state.state != "completed") return ImportOutcome(false, state.error ?: "The album could not finish reading the file.", read = false)
        // Finished, but without saying what it made: the file was read, so it is not sent again.
        if (summary == null) return ImportOutcome(true, "The album has finished reading the file. Open the trip to see what was added.")
        val added = summary.tracks.map { t -> t.name.ifBlank { "A route" } + (if (t.distanceM > 0) " (${miles(t.distanceM)})" else "") }
        val line = buildList {
            if (added.isNotEmpty()) add("Added to the trip: " + added.joinToString(", ") + ".")
            addAll(summary.skipped.filter { it.isNotBlank() })
        }.joinToString(" ").ifBlank { "The album found nothing in the file to add." }
        return ImportOutcome(added.isNotEmpty(), line)
    }

    // ---- Not offering the same thing twice ----

    /** What marks a Garmin activity as sent or set aside, so it is not offered again. */
    fun garminKey(id: String): String = "garmin:$id"

    /** What marks a shared file as sent: its contents, so the same file under another name is still recognised. */
    fun fileKey(bytes: ByteArray): String =
        "file:" + MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /** The activities still to offer: not already sent or set aside, not without a route, newest first, each once. */
    fun toFile(all: List<GarminActivity>, handled: Set<String>): List<GarminActivity> =
        all.filter { garminKey(it.id) !in handled && it.hasTrack != false }
            .distinctBy { it.id }
            .sortedByDescending { it.start }

    /**
     * The trip whose days the activity's day falls on, to suggest first; the newest when several do. Null when none
     * does, or when the member may not add a route to the one that does.
     */
    fun tripFor(trips: List<Trip>, day: String): Trip? =
        trips.filter { it.canAddRoute && it.startDate.isNotEmpty() && it.endDate.isNotEmpty() && it.startDate <= day && day <= it.endDate }
            .maxByOrNull { it.startDate }

    // ---- Garmin's answers ----

    /**
     * The access token from Garmin's answer to the key. It has been seen as the bare token in plain text; a JSON
     * answer is read too, in case Garmin changes to one.
     */
    fun garminToken(body: String): String {
        val s = body.trim()
        val token = when {
            s.startsWith("{") -> JSONObject(s).let { o -> listOf("access_token", "accessToken", "token").firstNotNullOfOrNull { k -> o.optString(k).takeIf { it.isNotBlank() } } }
            s.startsWith("\"") -> s.trim('"')
            else -> s
        }
        if (token.isNullOrBlank() || token.any { it.isWhitespace() }) throw TrackFileException("Garmin's answer to the key could not be read.")
        return token
    }

    /**
     * Garmin's list of recent activities. The field names are those Garmin Connect's activity list has long used
     * (activityId, activityName, startTimeLocal, activityType.typeKey, distance in metres, duration in seconds,
     * hasPolyline). They are NOT yet checked against the Personal API's own answers, so the other shape Garmin uses
     * (summaryId, startTimeInSeconds with startTimeOffsetInSeconds, distanceInMeters, durationInSeconds) is read too,
     * and anything without an id or a start is left out rather than guessed at.
     */
    fun garminActivities(body: String): List<GarminActivity> {
        val s = body.trim()
        val array: JSONArray = if (s.startsWith("[")) JSONArray(s) else {
            val o = JSONObject(s)
            listOf("activities", "activityList", "items", "results").firstNotNullOfOrNull { o.optJSONArray(it) } ?: JSONArray()
        }
        return (0 until array.length()).mapNotNull { i -> array.optJSONObject(i)?.let(::garminActivity) }
    }

    private fun garminActivity(o: JSONObject): GarminActivity? {
        val id = listOf("activityId", "summaryId", "id").firstNotNullOfOrNull { k -> if (o.has(k) && !o.isNull(k)) o.get(k).toString().takeIf { it.isNotBlank() } else null } ?: return null
        val start = localStart(o) ?: return null
        val type = o.opt("activityType")
        val typeKey = when (type) {
            is JSONObject -> type.optString("typeKey")
            is String -> type
            else -> ""
        }.ifBlank { "other" }
        return GarminActivity(
            id = id,
            name = o.optString("activityName").takeIf { it.isNotBlank() && !o.isNull("activityName") } ?: kindLabel(typeKey),
            day = start.take(10),
            start = start,
            typeKey = typeKey,
            kind = kindLabel(typeKey),
            distanceM = number(o, "distance") ?: number(o, "distanceInMeters"),
            durationS = number(o, "duration") ?: number(o, "durationInSeconds"),
            hasTrack = if (o.has("hasPolyline") && !o.isNull("hasPolyline")) o.optBoolean("hasPolyline") else null,
        )
    }

    /** When it started by the clock where it was done, to the minute ("2025-08-12T09:15"). */
    private fun localStart(o: JSONObject): String? {
        val local = o.optString("startTimeLocal").takeIf { it.isNotBlank() && !o.isNull("startTimeLocal") }
        if (local != null) {
            val m = Regex("^(\\d{4}-\\d{2}-\\d{2})[ T](\\d{2}:\\d{2})").find(local.trim()) ?: return null
            return "${m.groupValues[1]}T${m.groupValues[2]}"
        }
        val seconds = number(o, "startTimeInSeconds") ?: return null
        val offset = number(o, "startTimeOffsetInSeconds") ?: 0.0
        val at = LocalDateTime.ofInstant(Instant.ofEpochSecond((seconds + offset).toLong()), ZoneOffset.UTC)
        return at.format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm"))
    }

    private fun number(o: JSONObject, key: String): Double? =
        if (!o.has(key) || o.isNull(key)) null else o.optDouble(key).takeIf { !it.isNaN() }

    /** "road_biking" as "Road biking". */
    fun kindLabel(typeKey: String): String {
        val words = typeKey.replace(Regex("_v\\d+$"), "").replace('_', ' ').trim().lowercase(Locale.ROOT)
        return if (words.isEmpty()) "Activity" else words.replaceFirstChar { it.titlecase(Locale.ROOT) }
    }

    /** A distance as the website writes it: miles, to two places under ten miles and one above. */
    fun miles(meters: Double): String {
        val mi = meters / 1609.344
        return String.format(Locale.US, if (meters >= 16_093) "%.1f mi" else "%.2f mi", mi)
    }

    /** One activity in a line: its day, when it started, its kind and how far ("Tue, Aug 12, 2025 · 9:15 AM · Road biking · 23.4 mi"). */
    fun line(a: GarminActivity): String {
        val day = try {
            dayText(LocalDate.parse(a.day))
        } catch (e: Exception) {
            a.day
        }
        val time = a.start.drop(11).takeIf { it.isNotEmpty() }?.let {
            try {
                timeText(LocalTime.parse(it))
            } catch (e: Exception) {
                it
            }
        }
        return listOfNotNull(day, time, a.kind, a.distanceM?.takeIf { it > 0 }?.let(::miles)).joinToString(" · ")
    }

    /** The activities list as it is kept on the phone between fetches, and read back. */
    fun saveActivities(list: List<GarminActivity>): String = JSONArray().apply {
        for (a in list) {
            put(
                JSONObject().put("activityId", a.id).put("activityName", a.name).put("startTimeLocal", a.start.replace('T', ' '))
                    .put("activityType", JSONObject().put("typeKey", a.typeKey))
                    .put("distance", a.distanceM ?: JSONObject.NULL).put("duration", a.durationS ?: JSONObject.NULL)
                    .put("hasPolyline", a.hasTrack ?: JSONObject.NULL),
            )
        }
    }.toString()
}

/**
 * Takes heart rate, cadence, power and the like out of a FIT file without changing anything else in it. Each such
 * value is overwritten with FIT's own "no value" for its type, which every FIT reader (the album's included) treats as
 * missing, and the file's checksum is made again. Messages that are nothing but health data (heart rate variability,
 * heart rate zones, the wearer's profile) have all their fields blanked the same way, and so do the "developer"
 * fields that apps on the watch add to any message, since nothing says what those hold.
 */
object Fit {
    /**
     * Fields blanked in the messages that also carry the route, by FIT's message and field numbers. The numbers are
     * those of Garmin's FIT profile (checked against the album's own reader, fit-file-parser); a field has a
     * different number in each message, so the session's and the lap's lists are not the same.
     */
    private val FIELDS: Map<Int, Set<Int>> = mapOf(
        // record: heart_rate, cadence, power, compressed_accumulated_power, accumulated_power, left_right_balance,
        // torque effectiveness and pedal smoothness (left, right, combined), cadence256, fractional_cadence,
        // respiration_rate and enhanced_respiration_rate, current_stress, core_temperature.
        20 to setOf(3, 4, 7, 28, 29, 30, 43, 44, 45, 46, 47, 52, 53, 99, 108, 116, 139),
        // session: avg/max heart rate, avg/max cadence, avg/max power, training effect, normalized power, training
        // stress score, intensity factor, left_right_balance, threshold power, total work, min heart rate, times in
        // heart rate (65), cadence (67) and power (68) zones, fractional cadence, torque effectiveness, pedal
        // smoothness, anaerobic training effect, respiration rates (147-149, 169, 170, 180), avg_spo2, avg_stress,
        // heart rate variability (197, 198), core temperature (208-210).
        18 to setOf(
            16, 17, 18, 19, 20, 21, 24, 34, 35, 36, 37, 45, 48, 64, 65, 67, 68, 92, 93, 101, 102, 103, 104, 105, 137,
            147, 148, 149, 169, 170, 180, 194, 195, 197, 198, 208, 209, 210,
        ),
        // lap: avg/max heart rate, avg/max cadence, avg/max power, normalized power, left_right_balance, total work,
        // times in heart rate (57), cadence (59) and power (60) zones, min heart rate, fractional cadence, torque
        // effectiveness, pedal smoothness, respiration rates (136, 137, 147, 148), core temperature (158-160).
        19 to setOf(15, 16, 17, 18, 19, 20, 33, 34, 41, 57, 59, 60, 63, 80, 81, 91, 92, 93, 94, 95, 136, 137, 147, 148, 158, 159, 160),
        // segment_lap (a Strava-style segment ridden during the activity): avg/max heart rate, avg/max cadence,
        // avg/max power, normalized power, left_right_balance, total work, times in heart rate (49), cadence (51) and
        // power (52) zones, min heart rate, torque effectiveness and pedal smoothness (59-63), fractional cadence.
        142 to setOf(15, 16, 17, 18, 19, 20, 30, 31, 33, 49, 51, 52, 55, 59, 60, 61, 62, 63, 66, 67),
        // split_summary: avg/max heart rate.
        313 to setOf(10, 11),
        // length (one length of a pool): avg_swimming_cadence, respiration rates (22-25).
        101 to setOf(9, 22, 23, 24, 25),
        // monitoring (all-day tracking, which also holds steps and distance): heart_rate.
        55 to setOf(27),
    )

    /**
     * Messages blanked whole (but for their time and index): user_profile, zones_target, hr_zone, power_zone,
     * met_zone, hrv, user_metrics, cadence_zone, hr, Garmin's undocumented 140 (where VO2 max is kept),
     * monitoring_hr_data, time_in_zone, stress_level, max_met_data, spo2_data, beat_intervals, respiration_rate, the
     * health snapshot's stress, respiration, heart rate and body battery, hrv_status_summary, hrv_value and raw_bbi;
     * and weight_scale (30), blood_pressure (51) and the health snapshot's spo2 (305).
     */
    private val WHOLE = setOf(3, 7, 8, 9, 10, 30, 51, 78, 79, 131, 132, 140, 211, 216, 227, 229, 269, 290, 297, 305, 306, 307, 308, 314, 370, 371, 372)

    private const val TIMESTAMP = 253
    private const val MESSAGE_INDEX = 254

    /** field_description: where a developer field's type is said. */
    private const val FIELD_DESCRIPTION = 206

    /** FIT's plain "byte" type, whose "no value" is 0xFF: what a developer field of unknown type is filled with. */
    private const val BYTE_TYPE = 13

    /** For a developer field, `baseType` holds its developer data index instead: its type is looked up when it is blanked. */
    private class Field(val num: Int, val size: Int, val baseType: Int)
    private class Definition(val global: Int, val bigEndian: Boolean, val fields: List<Field>, val devFields: List<Field>)

    fun strip(input: ByteArray): ByteArray {
        val out = input.copyOf()
        var at = 0
        var files = 0
        // A FIT file can be several joined end to end, each with its own header and checksum.
        while (at < out.size) {
            if (out.size - at < 12) {
                if (files > 0) break
                throw unreadable()
            }
            val headerSize = out[at].toInt() and 0xFF
            if (headerSize < 12 || String(out, at + 8, 4, Charsets.US_ASCII) != ".FIT") {
                if (files > 0) break
                throw unreadable()
            }
            val dataSize = u32le(out, at + 4)
            val dataStart = at + headerSize
            // Compared this way round so that a huge size in a damaged header cannot wrap round to a small one.
            if (dataSize < 0 || dataSize > out.size - dataStart - 2) throw unreadable()
            val dataEnd = dataStart + dataSize
            blank(out, dataStart, dataEnd)
            val crc = crc(out, at, dataEnd)
            out[dataEnd] = (crc and 0xFF).toByte()
            out[dataEnd + 1] = ((crc shr 8) and 0xFF).toByte()
            at = dataEnd + 2
            files++
        }
        return out
    }

    private fun unreadable() = TrackFileException("This FIT file could not be read, so heart rate and the like could not be taken out of it. It was not sent.")

    private fun blank(b: ByteArray, start: Int, end: Int) {
        val definitions = arrayOfNulls<Definition>(16)
        // The type of each developer field, by its developer data index and its number, as the file describes them.
        val devTypes = HashMap<Int, Int>()
        var p = start
        while (p < end) {
            val header = b[p].toInt() and 0xFF
            p++
            if (header and 0x80 != 0) {
                // A compressed-timestamp header: a data message of local type 0 to 3.
                val def = definitions[(header shr 5) and 0x03] ?: throw unreadable()
                p = data(b, p, end, def, devTypes)
            } else if (header and 0x40 != 0) {
                if (p + 5 > end) throw unreadable()
                val bigEndian = b[p + 1].toInt() == 1
                val global = if (bigEndian) ((b[p + 2].toInt() and 0xFF) shl 8) or (b[p + 3].toInt() and 0xFF) else ((b[p + 3].toInt() and 0xFF) shl 8) or (b[p + 2].toInt() and 0xFF)
                val count = b[p + 4].toInt() and 0xFF
                p += 5
                if (p + count * 3 > end) throw unreadable()
                val fields = (0 until count).map { i -> Field(b[p + i * 3].toInt() and 0xFF, b[p + i * 3 + 1].toInt() and 0xFF, b[p + i * 3 + 2].toInt() and 0xFF) }
                p += count * 3
                var devFields = emptyList<Field>()
                if (header and 0x20 != 0) {
                    if (p + 1 > end) throw unreadable()
                    val devCount = b[p].toInt() and 0xFF
                    p++
                    if (p + devCount * 3 > end) throw unreadable()
                    // Each is its number, its size, and the developer data index its description is filed under.
                    devFields = (0 until devCount).map { i -> Field(b[p + i * 3].toInt() and 0xFF, b[p + i * 3 + 1].toInt() and 0xFF, b[p + i * 3 + 2].toInt() and 0xFF) }
                    p += devCount * 3
                }
                definitions[header and 0x0F] = Definition(global, bigEndian, fields, devFields)
            } else {
                val def = definitions[header and 0x0F] ?: throw unreadable()
                p = data(b, p, end, def, devTypes)
            }
        }
    }

    /** Blanks what is to go in one data message, and says where the next message starts. */
    private fun data(b: ByteArray, start: Int, end: Int, def: Definition, devTypes: HashMap<Int, Int>): Int {
        val wanted = FIELDS[def.global]
        val whole = def.global in WHOLE
        var p = start
        // A field description's own three facts: whose field it is, its number, and its type.
        var devIndex = -1
        var devNum = -1
        var devType = -1
        for (f in def.fields) {
            if (p + f.size > end) throw unreadable()
            val blankIt = if (whole) f.num != TIMESTAMP && f.num != MESSAGE_INDEX else wanted != null && f.num in wanted
            if (blankIt) fill(b, p, f.size, f.baseType, def.bigEndian)
            if (def.global == FIELD_DESCRIPTION && f.size >= 1) {
                val value = b[p].toInt() and 0xFF
                when (f.num) {
                    0 -> devIndex = value
                    1 -> devNum = value
                    2 -> devType = value
                }
            }
            p += f.size
        }
        if (devIndex >= 0 && devNum >= 0 && devType >= 0) devTypes[devIndex * 256 + devNum] = devType
        // Developer fields are whatever an app on the watch chose to record (often heart rate or power from another
        // sensor), so every one is blanked, with its own type's "no value" when the file said its type.
        for (f in def.devFields) {
            if (p + f.size > end) throw unreadable()
            fill(b, p, f.size, devTypes[f.baseType * 256 + f.num] ?: BYTE_TYPE, def.bigEndian)
            p += f.size
        }
        return p
    }

    /** Writes FIT's "no value" for this base type over a field, element by element. */
    internal fun fill(b: ByteArray, at: Int, size: Int, baseType: Int, bigEndian: Boolean) {
        val (width, pattern) = when (baseType and 0x1F) {
            0, 2, 13 -> 1 to 0xFFL
            1 -> 1 to 0x7FL
            3 -> 2 to 0x7FFFL
            4 -> 2 to 0xFFFFL
            5 -> 4 to 0x7FFFFFFFL
            6, 8 -> 4 to 0xFFFFFFFFL
            7, 10 -> 1 to 0L
            9, 15 -> 8 to -1L
            11 -> 2 to 0L
            12 -> 4 to 0L
            14 -> 8 to Long.MAX_VALUE
            16 -> 8 to 0L
            else -> 1 to 0xFFL
        }
        if (size % width != 0) {
            for (i in 0 until size) b[at + i] = 0xFF.toByte()
            return
        }
        var e = 0
        while (e < size) {
            for (i in 0 until width) {
                val shift = 8 * (if (bigEndian) width - 1 - i else i)
                b[at + e + i] = ((pattern ushr shift) and 0xFF).toByte()
            }
            e += width
        }
    }

    private fun u32le(b: ByteArray, at: Int): Int =
        (b[at].toInt() and 0xFF) or ((b[at + 1].toInt() and 0xFF) shl 8) or ((b[at + 2].toInt() and 0xFF) shl 16) or ((b[at + 3].toInt() and 0xFF) shl 24)

    private val CRC_TABLE = intArrayOf(0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400)

    /** FIT's CRC-16 over bytes `from` up to (not including) `to`. */
    internal fun crc(b: ByteArray, from: Int, to: Int): Int {
        var crc = 0
        for (i in from until to) {
            val byte = b[i].toInt() and 0xFF
            var tmp = CRC_TABLE[crc and 0xF]
            crc = (crc shr 4) and 0x0FFF
            crc = crc xor tmp xor CRC_TABLE[byte and 0xF]
            tmp = CRC_TABLE[crc and 0xF]
            crc = (crc shr 4) and 0x0FFF
            crc = crc xor tmp xor CRC_TABLE[(byte shr 4) and 0xF]
        }
        return crc
    }
}

/**
 * Takes heart rate, cadence and power out of a GPX file, leaving every point, time, height and the rest as they were.
 * Each such element goes whole, from its opening tag to its closing one, whatever is between them (a number, a
 * comment, a CDATA section) and whatever prefix or capitals the app that wrote the file gave its name.
 */
object Gpx {
    /**
     * The names health values go by in the GPX files of Garmin (hr, cad, PowerInWatts), Strava (power), Cluetrust's
     * gpxdata (hr, cadence, bikepower) and others. Only a whole name counts: "hr-zone" or "powerline" stay.
     */
    private const val NAMES = "hr|heartrate|heart_rate|cad|cadence|runcadence|bikecadence|power|pwr|watts|powerinwatts|bikepower"
    private const val ASIDE = "<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>"

    /** A comment or CDATA section that is opened and never closed: matched only where ASIDE, tried first, did not. */
    private const val UNCLOSED = "<!--|<!\\[CDATA\\["
    private val OPEN = Regex("$ASIDE|$UNCLOSED|<((?:[\\w.-]+:)?(?:$NAMES))(?=[\\s/>])[^>]*>", RegexOption.IGNORE_CASE)

    fun strip(text: String): String {
        val out = StringBuilder(text.length)
        val closers = HashMap<String, Regex>()
        var at = 0
        while (true) {
            val open = OPEN.find(text, at) ?: break
            val name = open.groupValues[1]
            // A comment or a CDATA section between elements (a description written as a web page, say) holds no
            // elements, so it stays as it is.
            if (name.isEmpty()) {
                if (!open.value.endsWith(">")) throw unreadable()
                out.append(text, at, open.range.last + 1)
                at = open.range.last + 1
                continue
            }
            out.append(text, at, open.range.first)
            at = open.range.last + 1
            if (open.value.endsWith("/>")) continue
            // Its closing tag, looked for past any comment or CDATA section inside it, whose contents are not tags.
            // With no closing tag the file is damaged: where the value ends cannot be told, so the file is refused
            // rather than sent with the value left in it as loose text.
            val closer = closers.getOrPut(name.lowercase(Locale.ROOT)) {
                Regex("$ASIDE|$UNCLOSED|</\\s*" + Regex.escape(name) + "\\s*>", RegexOption.IGNORE_CASE)
            }
            var from = at
            while (true) {
                val next = closer.find(text, from) ?: throw unreadable()
                from = next.range.last + 1
                if (next.value.startsWith("</")) {
                    at = from
                    break
                }
                if (!next.value.endsWith(">")) throw unreadable()
            }
        }
        out.append(text, at, text.length)
        return out.toString()
    }

    private fun unreadable() = TrackFileException("Heart rate could not be taken out of this file, so it was not sent.")
}

/**
 * Turns a TCX file (Garmin's older format, which the album does not read) into GPX, which it does: each activity or
 * course a track, each of its tracks a segment, with the points' places, heights and times. Heart rate, cadence and
 * power go along only when the member has chosen to send them.
 */
object Tcx {
    private fun block(tag: String) = Regex("<(?:[\\w.-]+:)?$tag\\b([^>]*)>([\\s\\S]*?)</(?:[\\w.-]+:)?$tag\\s*>")
    private val ACTIVITY = block("Activity")
    private val COURSE = block("Course")
    private val TRACK = block("Track")
    private val POINT = block("Trackpoint")
    private val HEART = block("HeartRateBpm")
    private val SPORT = Regex("Sport\\s*=\\s*\"([^\"]*)\"")

    private fun value(xml: String, tag: String): String? =
        Regex("<(?:[\\w.-]+:)?$tag\\b[^>]*>\\s*([^<]*?)\\s*</(?:[\\w.-]+:)?$tag\\s*>").find(xml)?.groupValues?.get(1)?.takeIf { it.isNotEmpty() }

    fun toGpx(text: String, name: String, keepHealth: Boolean): String {
        val outings = ACTIVITY.findAll(text).toList().ifEmpty { COURSE.findAll(text).toList() }
        val out = StringBuilder()
        out.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
        out.append("<gpx version=\"1.1\" creator=\"Family Album app\" xmlns=\"http://www.topografix.com/GPX/1/1\" xmlns:gpxtpx=\"http://www.garmin.com/xmlschemas/TrackPointExtension/v1\">\n")
        var points = 0
        for ((i, outing) in outings.withIndex()) {
            val sport = SPORT.find(outing.groupValues[1])?.groupValues?.get(1)
            val body = outing.groupValues[2]
            // What is read from the TCX is XML text already, and goes into the GPX as it is; the file's name is escaped.
            val title = value(body.substringBefore("<Lap").substringBefore("<Track"), "Name") ?: escape(if (outings.size > 1) "$name ${i + 1}" else name)
            out.append("<trk><name>").append(title).append("</name>")
            if (!sport.isNullOrBlank()) out.append("<type>").append(sport).append("</type>")
            for (track in TRACK.findAll(body)) {
                out.append("<trkseg>")
                for (pt in POINT.findAll(track.groupValues[2])) {
                    val p = pt.groupValues[2]
                    val lat = value(p, "LatitudeDegrees")?.toDoubleOrNull()
                    val lon = value(p, "LongitudeDegrees")?.toDoubleOrNull()
                    val time = value(p, "Time")
                    if (lat == null || lon == null || time == null) continue
                    out.append("<trkpt lat=\"").append(lat).append("\" lon=\"").append(lon).append("\">")
                    value(p, "AltitudeMeters")?.toDoubleOrNull()?.let { out.append("<ele>").append(it).append("</ele>") }
                    out.append("<time>").append(time).append("</time>")
                    if (keepHealth) {
                        val hr = HEART.find(p)?.let { value(it.groupValues[2], "Value") }?.toDoubleOrNull()
                        val cad = value(p, "Cadence")?.toDoubleOrNull() ?: value(p, "RunCadence")?.toDoubleOrNull()
                        val watts = value(p, "Watts")?.toDoubleOrNull()
                        if (hr != null || cad != null || watts != null) {
                            out.append("<extensions>")
                            if (watts != null) out.append("<power>").append(watts.toInt()).append("</power>")
                            if (hr != null || cad != null) {
                                out.append("<gpxtpx:TrackPointExtension>")
                                hr?.let { out.append("<gpxtpx:hr>").append(it.toInt()).append("</gpxtpx:hr>") }
                                cad?.let { out.append("<gpxtpx:cad>").append(it.toInt()).append("</gpxtpx:cad>") }
                                out.append("</gpxtpx:TrackPointExtension>")
                            }
                            out.append("</extensions>")
                        }
                    }
                    out.append("</trkpt>")
                    points++
                }
                out.append("</trkseg>")
            }
            out.append("</trk>\n")
        }
        out.append("</gpx>\n")
        if (points == 0) throw TrackFileException("This TCX file has no points with a place and a time, so there is no route to put on a map.")
        return out.toString()
    }

    private fun escape(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
}
