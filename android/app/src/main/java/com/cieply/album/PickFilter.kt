package com.cieply.album

import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * Narrowing what "Choose what to add" shows: only the photos taken on some days, near some place, or both. The rules
 * are plain Kotlin, tested on the build machine; PickFilterPage.kt is the screen and Media.placeOf reads the places.
 */

/** A place a member looked up by name: what it is called, and where it is. */
data class NamedPlace(val label: String, val lat: Double, val lng: Double) {
    val point: LatLng get() = LatLng(lat, lng)
}

/** Which days are shown. Each is worked out from today when it is applied, so "the last 7 days" stays true. */
enum class Days { ANY, TODAY, WEEK, MONTH, TRIP, CHOSEN, EVENT }

/**
 * An event in the phone's calendar (Google Calendar's, or any other the phone keeps): what it is called, when it starts
 * and ends (`endMs` is when it is over, as calendars keep it), and whether it lasts whole days.
 */
data class CalendarEvent(val title: String, val beginMs: Long, val endMs: Long, val allDay: Boolean, val calendar: String = "")

/**
 * What the picker is narrowed to. `from` and `to` are whole days on the phone's clock (or the trip's, for a trip's
 * days), both included; either may be missing. `near` is a place, and `miles` how far from it.
 */
data class PickFilter(
    val days: Days = Days.ANY,
    val from: LocalDate? = null,
    val to: LocalDate? = null,
    val zone: String? = null,
    val near: NamedPlace? = null,
    val miles: Int = PickFilters.DEFAULT_MILES,
    /** The calendar event the days came from, by name. */
    val event: String? = null,
) {
    val active: Boolean get() = from != null || to != null || near != null
    val byDays: Boolean get() = from != null || to != null
}

object PickFilters {
    /** The distances offered, in miles: the website's own choices, so the two say the same things. */
    val MILES = listOf(1, 5, 25, 100, 500)
    const val DEFAULT_MILES = 25

    private const val EARTH_M = 6_371_008.8
    private const val METRES_PER_MILE = 1609.344

    /** Nothing narrowed: everything on the phone. */
    val NONE = PickFilter()

    /** The days of a trip ("2025-08-12" to "2025-08-20"), on the trip's own clock when it has one. Null when unreadable. */
    fun tripDays(trip: Trip?): PickFilter? {
        if (trip == null) return null
        val from = day(trip.startDate) ?: return null
        val to = day(trip.endDate) ?: from
        return PickFilter(Days.TRIP, minOf(from, to), maxOf(from, to), zone = trip.timezone.takeIf { it.isNotBlank() })
    }

    /** Today, the last 7 days or the last 30 days (today counted in each), on the phone's clock. */
    fun recent(days: Days, today: LocalDate, base: PickFilter = NONE): PickFilter = when (days) {
        Days.TODAY -> base.copy(days = days, from = today, to = today, zone = null, event = null)
        Days.WEEK -> base.copy(days = days, from = today.minusDays(6), to = today, zone = null, event = null)
        Days.MONTH -> base.copy(days = days, from = today.minusDays(29), to = today, zone = null, event = null)
        Days.ANY -> base.copy(days = days, from = null, to = null, zone = null, event = null)
        else -> base
    }

    /**
     * The days an event covers, as whole days on the phone's clock. An all-day event is kept by calendars in UTC and
     * ends at the start of the day after its last, so its days are read in UTC and the end is taken back a moment.
     */
    fun eventDays(event: CalendarEvent, phone: ZoneId = ZoneId.systemDefault()): Pair<LocalDate, LocalDate> {
        val zone = if (event.allDay) java.time.ZoneOffset.UTC else phone
        val first = Instant.ofEpochMilli(event.beginMs).atZone(zone).toLocalDate()
        val lastMs = if (event.endMs > event.beginMs) event.endMs - 1 else event.beginMs
        val last = Instant.ofEpochMilli(lastMs).atZone(zone).toLocalDate()
        return first to maxOf(first, last)
    }

    /** The photos of an event's days. */
    fun fromEvent(event: CalendarEvent, base: PickFilter = NONE, phone: ZoneId = ZoneId.systemDefault()): PickFilter {
        val (from, to) = eventDays(event, phone)
        return base.copy(days = Days.EVENT, from = from, to = to, zone = null, event = event.title.ifBlank { "An event" })
    }

    /** Events whose name has all the words looked for, any case, newest first; with nothing looked for, all of them. */
    fun matching(events: List<CalendarEvent>, words: String): List<CalendarEvent> {
        val wanted = words.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        return events.filter { e -> wanted.all { it in e.title.lowercase() } }.sortedByDescending { it.beginMs }
    }

    /** Days picked on the calendar, either way round. */
    fun chosen(from: LocalDate, to: LocalDate, base: PickFilter = NONE): PickFilter =
        base.copy(days = Days.CHOSEN, from = minOf(from, to), to = maxOf(from, to), zone = null, event = null)

    private fun day(text: String): LocalDate? = try {
        LocalDate.parse(text.take(10))
    } catch (e: Exception) {
        null
    }

    private fun zoneOf(name: String?, phone: ZoneId): ZoneId = try {
        if (name.isNullOrBlank()) phone else ZoneId.of(name)
    } catch (e: Exception) {
        phone
    }

    /** Whether something taken at `takenMs` falls on the filter's days. */
    fun onDays(filter: PickFilter, takenMs: Long, phone: ZoneId = ZoneId.systemDefault()): Boolean {
        if (!filter.byDays) return true
        val day = Instant.ofEpochMilli(takenMs).atZone(zoneOf(filter.zone, phone)).toLocalDate()
        return (filter.from == null || !day.isBefore(filter.from)) && (filter.to == null || !day.isAfter(filter.to))
    }

    /** The distance between two points along the ground, in metres. */
    fun metres(a: LatLng, b: LatLng): Double {
        val p1 = Math.toRadians(a.lat)
        val p2 = Math.toRadians(b.lat)
        val dp = p2 - p1
        val dl = Math.toRadians(b.lng - a.lng)
        val h = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2)
        return 2 * EARTH_M * asin(sqrt(h.coerceIn(0.0, 1.0)))
    }

    /**
     * Whether a photo taken at `place` is near enough. With no place asked for, every photo is; with one asked for, a
     * photo with no place saved is not, since nothing says where it was taken.
     */
    fun nearEnough(filter: PickFilter, place: LatLng?): Boolean {
        val near = filter.near ?: return true
        if (place == null) return false
        return metres(near.point, place) <= filter.miles * METRES_PER_MILE
    }

    private val short = DateTimeFormatter.ofPattern("MMM d", Locale.US)
    private val long = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)

    /** Days as words: "Aug 12, 2025", "Aug 12 – 20, 2025", "Dec 28, 2025 – Jan 3, 2026". */
    fun daysText(from: LocalDate?, to: LocalDate?): String = when {
        from == null && to == null -> "Any day"
        from == null -> "Up to ${to!!.format(long)}"
        to == null -> "From ${from.format(long)}"
        from == to -> from.format(long)
        from.year != to.year -> "${from.format(long)} – ${to.format(long)}"
        from.month == to.month -> "${from.format(short)} – ${to.dayOfMonth}, ${to.year}"
        else -> "${from.format(short)} – ${to.format(long)}"
    }

    /** "1 mile", "25 miles". */
    fun milesText(miles: Int): String = if (miles == 1) "1 mile" else "$miles miles"

    /** The first part of a place's long name ("Jordan Pond, Hancock County, Maine, United States" → "Jordan Pond"). */
    fun shortName(label: String): String = label.split(",").first().trim().ifEmpty { label }

    /** What the days part of a filter is called, in the words of the choice that made it. */
    fun daysWords(filter: PickFilter): String = when (filter.days) {
        Days.ANY -> "Any day"
        Days.TODAY -> "Today"
        Days.WEEK -> "The last 7 days"
        Days.MONTH -> "The last 30 days"
        Days.TRIP -> "The trip's days, ${daysText(filter.from, filter.to)}"
        Days.CHOSEN -> daysText(filter.from, filter.to)
        Days.EVENT -> "${filter.event ?: "An event"}, ${daysText(filter.from, filter.to)}"
    }

    /** One line saying what the picker shows: "Showing: The last 7 days, within 25 miles of Jordan Pond". */
    fun summary(filter: PickFilter): String {
        if (!filter.active) return "Showing: all photos and videos"
        val parts = mutableListOf<String>()
        if (filter.byDays) parts += daysWords(filter)
        filter.near?.let { parts += "within ${milesText(filter.miles)} of ${shortName(it.label)}" }
        return "Showing: " + parts.joinToString(", ")
    }

    /** The album's answer to a place-name lookup (/api/geocode): each place found, best first. */
    fun places(body: String): List<NamedPlace> {
        val hits = JSONObject(body).optJSONArray("hits") ?: return emptyList()
        val found = ArrayList<NamedPlace>()
        for (i in 0 until hits.length()) {
            val hit = hits.optJSONObject(i) ?: continue
            val label = hit.optString("label").trim()
            val lat = hit.optDouble("lat", Double.NaN)
            val lng = hit.optDouble("lng", Double.NaN)
            if (label.isNotEmpty() && lat.isFinite() && lng.isFinite() && lat in -90.0..90.0 && lng in -180.0..180.0) found += NamedPlace(label, lat, lng)
        }
        return found
    }

    /** Whether the album said place lookup is switched off there. */
    fun lookupOff(body: String): Boolean = try {
        JSONObject(body).optBoolean("disabled", false)
    } catch (e: Exception) {
        false
    }

    // What is remembered of where each photo was taken, so that a second look is quick. One line a file:
    // its key, then its place or "-" for none ("IMG_1.jpg|123|456\t44.32600\t-68.25300", "IMG_2.jpg|9|9\t-").

    fun placeLine(key: String, place: LatLng?): String =
        if (place == null) "${key.replace('\t', ' ').replace('\n', ' ')}\t-"
        else String.format(Locale.US, "%s\t%.6f\t%.6f", key.replace('\t', ' ').replace('\n', ' '), place.lat, place.lng)

    /** A remembered line read back: the key and its place, or null when the line is not one. */
    fun readPlaceLine(line: String): Pair<String, LatLng?>? {
        val parts = line.split('\t')
        if (parts.size == 2 && parts[1] == "-" && parts[0].isNotEmpty()) return parts[0] to null
        if (parts.size != 3 || parts[0].isEmpty()) return null
        val lat = parts[1].toDoubleOrNull() ?: return null
        val lng = parts[2].toDoubleOrNull() ?: return null
        return parts[0] to LatLng(lat, lng)
    }
}
