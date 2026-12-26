package com.cieply.album

import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale

/** What the album will take, as its own `/api/v1/me` reports it. */
data class Limits(
    val photoBytes: Long,
    val videoBytes: Long,
    val clipSeconds: Int,
    val imageTypes: Set<String>,
    val videoTypes: Set<String>,
)

/** Who the app is signed in as, what the album takes from it, and who looks after the album (`admin`, when it said). */
data class Member(val email: String, val name: String?, val limits: Limits, val admin: Contact? = null)

data class LatLng(val lat: Double, val lng: Double) {
    override fun toString(): String = String.format(Locale.US, "%.5f, %.5f", lat, lng)
}

/** One day of a slideshow: its key ("2025-08-12", or `Helpers.UNDATED`), what to call it, and its photos. */
data class SlideDay(val key: String, val label: String, val slides: List<Slide>)

/** Everything here is plain Kotlin with no Android in it, so it is tested on the build machine. */

/** What is said when the album could not be asked at all: no connection, a timeout, an answer that is not the album's. */
internal const val NOT_REACHED = "Could not reach the album. Check the internet connection and try again."

/**
 * A failed album call in plain words. The album's own worded answer (an [AlbumException]) is shown as it is; anything
 * else (no connection, a timeout) is said the same plain way, never as the phone's own error text.
 */
internal fun reachProblem(e: Throwable): String = Helpers.reachProblem(e)

/** A day as the app writes one everywhere: "Tue, Aug 12, 2025". */
internal fun dayText(date: java.time.LocalDate): String = Helpers.dayText(date)

/** A time of day as the app writes one everywhere: "3:04 PM". */
internal fun timeText(time: java.time.LocalTime): String = Helpers.timeText(time)

object Helpers {
    /** See the function of the same name outside this object. */
    /** What to call whoever looks after the album: their first name when the album gave one, else `otherwise`. */
    fun adminCalled(admin: Contact?, otherwise: String): String =
        admin?.name?.trim()?.split(Regex("\\s+"))?.firstOrNull()?.takeIf { it.isNotEmpty() } ?: otherwise

    fun reachProblem(e: Throwable): String = (e as? AlbumException)?.message?.takeIf { it.isNotBlank() } ?: NOT_REACHED

    private val dayTextFormat = java.time.format.DateTimeFormatter.ofPattern("EEE, MMM d, yyyy", Locale.US)

    fun dayText(date: java.time.LocalDate): String = date.format(dayTextFormat)

    fun timeText(time: java.time.LocalTime): String = clock(time.hour, time.minute)

    /**
     * The album's address as someone would type it ("album.example.com", with or without https:// or a trailing
     * slash) made into the origin every request starts from. Plain http is refused: the token rides on each request.
     */
    fun normalizeBaseUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return null
        val withScheme = if (trimmed.contains("://")) trimmed else "https://$trimmed"
        val uri = try {
            URI(withScheme)
        } catch (e: Exception) {
            return null
        }
        if (!"https".equals(uri.scheme, ignoreCase = true)) return null
        val host = uri.host ?: return null
        if (uri.userInfo != null) return null
        val port = if (uri.port == -1 || uri.port == 443) "" else ":${uri.port}"
        return "https://${host.lowercase(Locale.US)}$port"
    }

    private val urlSafe = Base64.getUrlEncoder().withoutPadding()

    /** A secret this app makes when it asks to sign in, and never sends until the very last step. */
    fun newVerifier(): String = urlSafe.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) })

    /**
     * What is sent in place of the secret when asking: its SHA-256. The album gives a sign-in only to whoever can
     * show the secret this was made from, so a code caught on its way back to the app is of no use to anyone else.
     */
    fun challengeOf(verifier: String): String =
        urlSafe.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

    /** The page on the album's website where a member signs in and says this phone may be connected. */
    fun connectUrl(baseUrl: String, challenge: String, phoneName: String, scheme: String): String =
        "$baseUrl/account/phone?challenge=$challenge&app=${encodeFileName(scheme)}&name=${encodeFileName(phoneName)}"

    /** The one-time code in the link the website hands back, when it has the shape of one. */
    fun codeFrom(link: String?): String? =
        Regex("^[a-z-]+://connect\\?(?:.*&)?code=([A-Za-z0-9_-]{43})(?:&.*)?$").find(link ?: "")?.groupValues?.get(1)

    /** A file name for the `x-file-name` header, percent-encoded the way a browser's encodeURIComponent would. */
    fun encodeFileName(name: String): String = URLEncoder.encode(name, "UTF-8").replace("+", "%20")

    /**
     * A video's location as the file carries it (ISO 6709: "+38.8977-077.0365/" or with an altitude after it).
     * Null when there is none or it is the 0,0 a camera writes for "unknown".
     */
    fun parseIso6709(raw: String?): LatLng? {
        if (raw == null) return null
        val m = Regex("^([+-]\\d+(?:\\.\\d+)?)([+-]\\d+(?:\\.\\d+)?)").find(raw.trim()) ?: return null
        val lat = m.groupValues[1].toDoubleOrNull() ?: return null
        val lng = m.groupValues[2].toDoubleOrNull() ?: return null
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
        if (lat == 0.0 && lng == 0.0) return null
        return LatLng(lat, lng)
    }

    /** Why the album would refuse this file, in words for whoever picked it; null when it would be taken. */
    fun refusal(mime: String?, bytes: Long?, durationMs: Long?, limits: Limits): String? {
        val type = mime?.lowercase(Locale.US) ?: return "The phone could not tell what kind of file this is."
        val video = type in limits.videoTypes
        if (!video && type !in limits.imageTypes) return "The album does not take this kind of file ($type)."
        val max = if (video) limits.videoBytes else limits.photoBytes
        if (bytes != null && bytes > max) {
            return "This is ${formatBytes(bytes)}; the album takes ${if (video) "videos" else "photos"} up to ${formatBytes(max)}."
        }
        if (video && durationMs != null && durationMs > limits.clipSeconds * 1000L) {
            return "This video is ${durationMs / 1000} seconds long; the album takes videos up to ${limits.clipSeconds} seconds. Longer videos go on YouTube and are linked from the album."
        }
        return null
    }

    /**
     * Whether a file the album refuses is one for YouTube: a video the album does take the kind of, only too big or
     * too long. The album keeps short clips; a longer video is put on YouTube and its link added to the album.
     */
    fun needsYouTube(mime: String?, bytes: Long?, durationMs: Long?, limits: Limits): Boolean {
        val type = mime?.lowercase(Locale.US) ?: return false
        if (type !in limits.videoTypes) return false
        return (bytes != null && bytes > limits.videoBytes) || (durationMs != null && durationMs > limits.clipSeconds * 1000L)
    }

    /** A moment as the calendar day it fell on where the phone is ("2025-08-12"): how the album is told a video's day. */
    fun dayString(ms: Long, zone: java.time.ZoneId): String = java.time.Instant.ofEpochMilli(ms).atZone(zone).toLocalDate().toString()

    /** "Aug 10 to 16, 2025", "Jul 30 to Aug 2, 2025": a trip's days in a line, from the album's own dates. */
    fun tripDays(start: String, end: String): String = try {
        val a = java.time.LocalDate.parse(start)
        val b = java.time.LocalDate.parse(end)
        val full = java.time.format.DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
        val short = java.time.format.DateTimeFormatter.ofPattern("MMM d", Locale.US)
        when {
            a == b -> a.format(full)
            a.year == b.year && a.month == b.month -> "${a.format(short)} to ${b.dayOfMonth}, ${b.year}"
            a.year == b.year -> "${a.format(short)} to ${b.format(full)}"
            else -> "${a.format(full)} to ${b.format(full)}"
        }
    } catch (e: Exception) {
        ""
    }

    /** What the album is asked for a slideshow: which trip or collection, and whatever it is narrowed by. */
    /** Where photos are going, in a line for the button that changes it. `byDate` is for sending, where no trip means the album files each by its date. */
    fun filingLine(filing: Filing, byDate: Boolean): String {
        val parts = listOfNotNull(
            filing.trip?.let { "Trip: ${it.title}" },
            filing.outing?.let { "Activity: ${it.title}" },
            filing.collection?.let { "Collection: ${it.title}" },
        )
        return when {
            parts.isNotEmpty() && filing.trip == null && byDate -> "By date · ${parts.joinToString(" · ")}"
            parts.isNotEmpty() -> parts.joinToString(" · ")
            byDate -> "Trip: the album decides by date"
            else -> "Choose a trip, activity or collection"
        }
    }

    /** What a filing did, in a sentence or two. */
    fun filedLine(filed: Filed, where: String): String {
        val put = when (filed.filed) {
            0 -> "Nothing was moved."
            1 -> "1 is now in $where."
            else -> "${filed.filed} are now in $where."
        }
        val left = when (filed.notYours) {
            0 -> null
            1 -> "1 was added by someone else, so only they or ${AlbumAdmin.called("an admin")} can move it."
            else -> "${filed.notYours} were added by someone else, so only they or ${AlbumAdmin.called("an admin")} can move them."
        }
        val kept = when (filed.wider) {
            0 -> null
            1 -> "1 was added by someone else and more people would see it there, so it stayed where it was. Only whoever added it can choose that."
            else -> "${filed.wider} were added by someone else and more people would see them there, so they stayed where they were. Only whoever added them can choose that."
        }
        return listOfNotNull(put, left, kept).joinToString(" ")
    }

    /** The names of where a filing puts things, for [filedLine]. */
    fun filingNames(filing: Filing): String = listOfNotNull(filing.outing?.title ?: filing.trip?.title, filing.collection?.title).joinToString(" and ")

    /** A day and a time of day as the album's activity form takes them: "2025-08-12T15:04". */
    fun wallTime(day: java.time.LocalDate, hour: Int, minute: Int): String = String.format(Locale.US, "%sT%02d:%02d", day, hour, minute)

    /** A time of day for a button: "3:04 PM". */
    fun clock(hour: Int, minute: Int): String = String.format(Locale.US, "%d:%02d %s", if (hour % 12 == 0) 12 else hour % 12, minute, if (hour < 12) "AM" else "PM")

    /** The first and last moments among these, or null when there are none: what a new trip or activity is offered as its days and hours. */
    fun span(takenMs: List<Long>): Pair<Long, Long>? = if (takenMs.isEmpty()) null else Pair(takenMs.min(), takenMs.max())

    fun showQuery(kind: String, slug: String, filter: ShowFilter, clips: Boolean = false): String {
        // "all" is the whole album, which has no name to give.
        val parts = mutableListOf(if (kind == ALL) "all=1" else "$kind=${encodeFileName(slug)}")
        if (filter.words.isNotBlank()) parts += "q=${encodeFileName(filter.words.trim())}"
        filter.uploaderId?.let { parts += "uploader=${encodeFileName(it)}" }
        for (id in filter.personIds.sorted()) parts += "person=${encodeFileName(id)}"
        filter.activityId?.let { parts += "activity=${encodeFileName(it)}" }
        filter.year?.let { parts += "year=$it" }
        if (clips) parts += "clips=1"
        return parts.joinToString("&")
    }

    /**
     * The photos of a trip or collection that match the words asked for: the ones the album's search names
     * (`matching`, null until it has answered) and the ones whose own title, caption or place holds every word.
     */
    fun within(all: List<AlbumItem>, words: String, matching: Set<String>?): List<AlbumItem> {
        val asked = words.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (asked.isEmpty()) return all
        return all.filter { item ->
            if (matching != null && item.id in matching) return@filter true
            val written = listOfNotNull(item.title, item.caption, item.place).joinToString(" ").lowercase()
            asked.all { it in written }
        }
    }

    /** How many photos the album gives a television's addresses for in one asking (its `NAMED_SLIDES`). */
    const val CAST_CHUNK = 60

    /** The most photos cast from a list at once: a long search is shown from around the photo that was open. */
    const val CAST_MOST = 600

    /** The address that asks for these photos alone, in this order. */
    fun photoQuery(ids: List<String>, clips: Boolean = false): String =
        (ids.map { "photo=${encodeFileName(it)}" } + listOfNotNull("clips=1".takeIf { clips })).joinToString("&")

    /** The part of a long list that is cast: all of a short one, otherwise `CAST_MOST` photos with the one at `start` a little way in. */
    fun castWindow(ids: List<String>, start: Int): List<String> {
        val all = ids.distinct()
        if (all.size <= CAST_MOST) return all
        val from = (start - CAST_CHUNK).coerceIn(0, all.size - CAST_MOST)
        return all.subList(from, from + CAST_MOST)
    }

    /** The list in the pieces it is asked for in, the piece holding `first` before the others. */
    fun castChunks(ids: List<String>, first: String?): List<List<String>> {
        val chunks = ids.chunked(CAST_CHUNK)
        val lead = chunks.indexOfFirst { first != null && first in it }
        return if (lead <= 0) chunks else listOf(chunks[lead]) + chunks.filterIndexed { i, _ -> i != lead }
    }

    /**
     * A slideshow laid out by day, as the album's timeline is: the days in order, the photos nobody can date last.
     * Each day keeps its photos in the order they came. A collection somebody arranged is one run, in their order.
     */
    fun slideDays(slides: List<Slide>, arranged: Boolean = false): List<SlideDay> {
        if (slides.isEmpty()) return emptyList()
        if (arranged) return listOf(SlideDay(ARRANGED, "", slides))
        val byDay = LinkedHashMap<String, MutableList<Slide>>()
        for (s in slides) byDay.getOrPut(s.dayKey ?: UNDATED) { mutableListOf() }.add(s)
        val keys = byDay.keys.filter { it != UNDATED }.sorted() + listOfNotNull(UNDATED.takeIf { it in byDay })
        // The year is said only when the days are not all in one.
        val years = keys.filter { it != UNDATED }.map { it.take(4) }.toSet().size
        return keys.map { SlideDay(it, dayLabel(it, years > 1), byDay.getValue(it)) }
    }

    /** "Tue, Aug 12", with the year when asked; "No date" for the ones nobody can date. */
    fun dayLabel(key: String, withYear: Boolean): String = try {
        if (key == UNDATED) "No date"
        else if (withYear) dayText(java.time.LocalDate.parse(key))
        else java.time.LocalDate.parse(key).format(java.time.format.DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US))
    } catch (e: Exception) {
        key
    }

    /** The days somebody picked, or all of them when none is picked. */
    fun pickedDays(days: List<SlideDay>, picked: Set<String>): List<SlideDay> {
        val kept = days.filter { it.key in picked }
        return if (kept.isEmpty()) days else kept
    }

    /**
     * The photo to show after moving on (`by` 1) or back (`by` -1) from the one on the television, round to the
     * other end at either end. When that one is not in the list, as after narrowing, moving on starts the list and
     * moving back ends it.
     */
    fun step(slides: List<Slide>, currentId: String?, by: Int): Slide? {
        if (slides.isEmpty()) return null
        val at = slides.indexOfFirst { it.id == currentId }
        if (at < 0) return if (by >= 0) slides.first() else slides.last()
        return slides[Math.floorMod(at + by, slides.size)]
    }

    /** "340 photos", or "12 of 340 photos" when something is asked or days are picked. */
    fun shownLine(shown: Int, total: Int): String = when {
        shown == total -> if (total == 1) "1 photo" else "$total photos"
        shown == 0 -> "Nothing matches"
        else -> "$shown of $total photos"
    }

    /**
     * The same photos in a mixed-up order. The same `seed` gives the same order every time, so Back retraces what
     * Next did, until shuffle is turned on again with another seed.
     */
    fun shuffled(slides: List<Slide>, seed: Long): List<Slide> = slides.shuffled(java.util.Random(seed))

    /** What the slideshow's notification says: where it is, and whether it is moving on by itself. */
    fun showLine(at: Int, of: Int, playing: Boolean, seconds: Int, shuffle: Boolean): String {
        val where = if (at >= 0 && of > 0) "Photo ${at + 1} of $of" else if (of > 0) "$of photos" else "Slideshow"
        val how = if (playing) "playing, every $seconds seconds" else "paused"
        return "$where · $how" + if (shuffle) " · shuffled" else ""
    }

    /**
     * What the remote says about the music: the song the television says is on, from the songs it was given. Before
     * the television has said anything, the first song is taken to be starting.
     */
    fun musicLine(songs: List<Song>, index: Int?, playing: Boolean?): String {
        if (songs.isEmpty()) return "No music playing."
        val title = songs.getOrNull(index ?: 0)?.title
        return when {
            title == null -> "Music: ${songs.size} songs chosen."
            playing == false -> "Music paused: $title"
            else -> "Music: $title"
        }
    }

    /**
     * How long the slideshow waits on this slide before moving on by itself, in milliseconds. A photo stays for the
     * pace chosen. A clip is given its whole length and a little over: the television says when it has ended, and
     * this is only for when that word never comes. A clip of unknown length gets a minute and a half.
     */
    fun waitMs(slide: Slide?, paceSeconds: Int): Long {
        if (slide?.video == null) return paceSeconds * 1000L
        val length = slide.seconds?.takeIf { it > 0 } ?: 90.0
        return ((length.coerceAtMost(900.0) + 8) * 1000).toLong()
    }

    /** The day to announce on the television before this slide: its day, when that is not the day already showing. */
    fun dayCard(slide: Slide, showingDay: String?): String? = slide.day?.takeIf { slide.dayKey != null && slide.dayKey != showingDay }

    /** How long each photo stays up when the slideshow plays by itself, and the next choice round the list. */
    val PACES = listOf(5, 10, 20, 30)

    fun nextPace(seconds: Int): Int = PACES[(PACES.indexOf(seconds) + 1) % PACES.size]

    const val UNDATED = "undated"
    const val ARRANGED = "arranged"

    /** The kind of show that is a search of the whole album, not one trip or collection. */
    const val ALL = "all"

    /** What the notification says while files are going, and when they have all gone. */
    fun progressLine(left: Int): String = if (left == 1) "1 left to add" else "$left left to add"

    fun finishedLine(inAlbum: Int, failed: Int, tooBig: Int): String {
        val parts = ArrayList<String>()
        if (inAlbum > 0) parts.add("$inAlbum in the album")
        if (failed > 0) parts.add("$failed not added")
        if (tooBig > 0) parts.add(if (tooBig == 1) "1 video is too big and needs YouTube" else "$tooBig videos are too big and need YouTube")
        return if (parts.isEmpty()) "Nothing left to add" else parts.joinToString(", ")
    }

    /**
     * Which file on this phone something is, without reading it: its name, size and when it was last changed.
     * Android's own ids are no good for this (they change on a new phone), and a hash means reading the whole file.
     */
    fun fileKey(name: String, bytes: Long?, modifiedSeconds: Long?): String = "$name|${bytes ?: "?"}|${modifiedSeconds ?: "?"}"

    /** A digest as the album writes one: lower-case hex. */
    fun hex(digest: ByteArray): String = digest.joinToString("") { String.format(Locale.US, "%02x", it.toInt() and 0xff) }

    /** "3 waiting, 12 in the album, 1 failed": the queue in a line, or null when it is empty. */
    fun queueSummary(waiting: Int, inAlbum: Int, failed: Int, tooBig: Int = 0): String? {
        val parts = ArrayList<String>()
        if (waiting > 0) parts.add("$waiting waiting to be added")
        if (inAlbum > 0) parts.add("$inAlbum in the album")
        if (failed > 0) parts.add("$failed not added")
        if (tooBig > 0) parts.add("$tooBig for YouTube")
        return if (parts.isEmpty()) null else parts.joinToString(", ")
    }

    fun formatBytes(bytes: Long): String = when {
        bytes >= 1L shl 30 -> String.format(Locale.US, "%.1f GB", bytes / (1L shl 30).toDouble())
        bytes >= 1L shl 20 -> String.format(Locale.US, "%.1f MB", bytes / (1L shl 20).toDouble())
        else -> String.format(Locale.US, "%d KB", (bytes + 1023) / 1024)
    }

    /** The most a photo is sent on at, along its long side: plenty for any screen, and small enough to send. */
    const val SEND_EDGE = 4096

    /**
     * How far to shrink a picture as it is read so its long side is no more than `edge`: a power of two, as Android
     * takes it. Anything over the edge is halved at least once, so a very large photo is never read at full size.
     */
    fun sampleSize(width: Int, height: Int, edge: Int = SEND_EDGE): Int {
        var sample = 1
        val long = maxOf(width, height)
        while (long / sample > edge) sample *= 2
        return sample
    }

    /** "Coast-03.jpg": the name a file is sent on under, from what it is called in the album. */
    fun outgoingName(title: String?, index: Int, extension: String): String {
        val base = (title ?: "").replace(Regex("[^A-Za-z0-9 _-]"), "").trim().replace(Regex("\\s+"), "-").take(40).ifEmpty { "Family-album" }
        return String.format(Locale.US, "%s-%02d.%s", base, index + 1, extension)
    }

    /** What the album's word for who can see something means, in a line. */
    fun visibilityLabel(visibility: String): String = when (visibility) {
        "PUBLIC" -> "Public: anyone can find it"
        "LINK" -> "Anyone with the link"
        else -> "Family only"
    }

    /** The words sent with a link, so the message says what it is. */
    fun linkMessage(title: String, link: String): String = if (title.isBlank()) link else "$title\n$link"

    /**
     * Whether a file another app has handed over is one the album can be sent by the app as it sends from the
     * library: Android keeps the original (with its location) only for the phone's own media and documents.
     */
    fun canSendShared(authority: String?): Boolean = authority == "media" || authority == "com.android.providers.media.documents" || authority == "com.android.externalstorage.documents"

    /**
     * Google Photos hands a photo that is on the phone over under its own address, with the phone's own address for
     * it written inside: "content://com.google.android.apps.photos.contentprovider/-1/1/content%3A%2F%2Fmedia%2F…/ORIGINAL/NONE/…".
     * Returns that inner address, through which the original (with its location) can be read, or null.
     */
    fun embeddedMediaUri(address: String): String? {
        val path = address.substringAfter("://", "").substringAfter('/', "")
        for (segment in path.split('/')) {
            val decoded = try {
                java.net.URLDecoder.decode(segment, "UTF-8")
            } catch (e: Exception) {
                continue
            }
            if (decoded.startsWith("content://media/")) return decoded
        }
        return null
    }
}
