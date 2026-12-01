package com.cieply.album

import org.json.JSONObject

/*
 * "Fill in missing dates and places": the rules that need no phone to decide, so they are tested on the build machine.
 *
 * The album lists its photographs that lack a date or a place, with what a phone can compare without sending anything:
 * the picture's size in pixels, the name the file arrived with, and when it was added. The phone looks for its own
 * pictures that could be one of those, by those clues alone, and only those are sent. The album itself decides, by
 * comparing every pixel, whether each really is the same picture; a file that is not is thrown away there and adds
 * nothing. The phone never works out that comparison itself.
 */

/** One photograph in the album that lacks a date or a place. */
data class MissingDetails(
    val id: String,
    val width: Int,
    val height: Int,
    val name: String,
    val bytes: Long?,
    val missingDate: Boolean,
    val missingPlace: Boolean,
    /** When it was added to the album: a picture this phone took later cannot be it. */
    val addedMs: Long?,
)

/** One picture on this phone, as the library describes it. */
data class PhoneShot(
    val uri: String,
    val name: String,
    val width: Int,
    val height: Int,
    val bytes: Long?,
    val takenMs: Long?,
)

/** A picture on this phone that may be the album's photograph `missing`. */
data class FillInCandidate(val missing: MissingDetails, val shot: PhoneShot, val byName: Boolean)

/** What the album said about one file sent to fill in. */
enum class FillInResult { FILLED, ALREADY_COMPLETE, NOT_SAME, GONE }

data class FillInAnswer(val result: FillInResult, val details: List<String>)

/** A page of the album's list. */
data class MissingPage(val items: List<MissingDetails>, val next: String?, val total: Int?)

/** How a run went, counted as it goes. */
data class FillInTally(
    /** Photographs given a date or place, and how many of those got both. */
    val filled: Int = 0,
    val filledBoth: Int = 0,
    /** Files the album found were the same picture, which already had what they carried. */
    val already: Int = 0,
    /** Files the album found were not the same picture: thrown away there, nothing added. */
    val notSame: Int = 0,
    /** Files that could not be sent (no connection, the album busy). */
    val failed: Int = 0,
)

object FillInRules {
    /** The most files one run sends. A run can be started again for the rest. */
    const val MOST_PER_RUN = 300

    /** The most of this phone's pictures tried for one photograph when only its size points to them. */
    const val MOST_PER_PHOTO = 3

    /** A day, in milliseconds: the slack allowed between a picture being taken and the album saying when it was added. */
    private const val DAY_MS = 24L * 3600 * 1000

    fun page(body: String): MissingPage {
        val root = JSONObject(body)
        val array = root.getJSONArray("items")
        val items = (0 until array.length()).map { i ->
            val o = array.getJSONObject(i)
            MissingDetails(
                id = o.getString("id"),
                width = o.optInt("width", 0),
                height = o.optInt("height", 0),
                name = o.optString("originalName", ""),
                bytes = if (o.isNull("sizeBytes")) null else o.optLong("sizeBytes"),
                missingDate = o.optBoolean("missingDate", false),
                missingPlace = o.optBoolean("missingPlace", false),
                addedMs = o.optString("addedAt", "").takeIf { it.isNotBlank() }?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() },
            )
        }
        return MissingPage(items, if (root.isNull("next")) null else root.optString("next").takeIf { it.isNotBlank() }, if (root.isNull("total")) null else root.optInt("total"))
    }

    fun answer(body: String): FillInAnswer {
        val o = JSONObject(body)
        val details = o.optJSONArray("details")?.let { d -> (0 until d.length()).map { d.getString(it) } } ?: emptyList()
        val result = when {
            o.optBoolean("filled", false) -> FillInResult.FILLED
            o.optString("reason") == "already-complete" -> FillInResult.ALREADY_COMPLETE
            o.optString("reason") == "not-found" -> FillInResult.GONE
            else -> FillInResult.NOT_SAME
        }
        return FillInAnswer(result, details)
    }

    /**
     * The album said no to a file (`status`): taken out of the album meanwhile (404) is nothing to fill in; a kind of
     * file or a size it does not take (415, 413) is not the same picture as far as it can tell, and trying again would
     * not change that. Anything else is null: could not be sent, worth trying later.
     */
    fun refused(status: Int): FillInAnswer? = when (status) {
        404 -> FillInAnswer(FillInResult.GONE, emptyList())
        413, 415 -> FillInAnswer(FillInResult.NOT_SAME, emptyList())
        else -> null
    }

    /** A name with its type taken off, in one case: "IMG_1234.HEIC" and "img_1234.jpg" are the same name. */
    fun baseName(name: String): String = name.trim().substringBeforeLast('.').lowercase()

    /** A name that says nothing about the picture (what a browser or messenger calls a file it has no name for). */
    fun generic(name: String): Boolean {
        val base = baseName(name)
        if (base.isEmpty()) return true
        if (Regex("^(image|photo|picture|pic|blob|file|upload|download|untitled|unknown|screenshot)[\\s_-]*(\\(\\d+\\)|\\d{0,3})$").matches(base)) return true
        if (Regex("^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$").matches(base)) return true
        return Regex("^[0-9a-f]{24,}$").matches(base) || Regex("^\\d{12,}$").matches(base)
    }

    private fun sameSize(m: MissingDetails, s: PhoneShot): Boolean =
        m.width > 0 && m.height > 0 && ((s.width == m.width && s.height == m.height) || (s.width == m.height && s.height == m.width))

    /**
     * Which of this phone's pictures to send, and for which photograph. Only a picture the very size of the photograph
     * (either way round, as a turned photo is) is ever a candidate. One with the same name as well is the likely one,
     * and only those are sent when there are any. Otherwise, only for a photograph that arrived with a name that says
     * nothing, a few pictures of that size taken before it was added are tried, the most recent first. Each picture is
     * sent for one photograph at most, and no more than [MOST_PER_RUN] files in all.
     */
    fun candidates(missing: List<MissingDetails>, phone: List<PhoneShot>, most: Int = MOST_PER_RUN): List<FillInCandidate> {
        val bySize = HashMap<Pair<Int, Int>, MutableList<PhoneShot>>()
        for (s in phone) {
            if (s.width <= 0 || s.height <= 0) continue
            bySize.getOrPut(minOf(s.width, s.height) to maxOf(s.width, s.height)) { ArrayList() }.add(s)
        }
        val used = HashSet<String>()
        val out = ArrayList<FillInCandidate>()
        // Those with a name to go by first, so a picture is not spent on a guess when it is somebody's by name.
        val ordered = missing.sortedBy { if (generic(it.name)) 1 else 0 }
        for (m in ordered) {
            if (out.size >= most) break
            val sized = bySize[minOf(m.width, m.height) to maxOf(m.width, m.height)]?.filter { it.uri !in used && sameSize(m, it) } ?: continue
            val named = sized.filter { !generic(m.name) && baseName(it.name) == baseName(m.name) }
            val chosen = if (named.isNotEmpty()) {
                named.take(1).map { FillInCandidate(m, it, true) }
            } else if (generic(m.name)) {
                sized
                    .filter { s -> m.addedMs == null || s.takenMs == null || s.takenMs <= m.addedMs + DAY_MS }
                    .sortedByDescending { it.takenMs ?: 0L }
                    .take(MOST_PER_PHOTO)
                    .map { FillInCandidate(m, it, false) }
            } else {
                // A real name that none of this phone's pictures has: not one of them.
                emptyList()
            }
            for (c in chosen) {
                if (out.size >= most) break
                used.add(c.shot.uri)
                out.add(c)
            }
        }
        return out
    }

    /** How many of the album's photographs the candidates are for. */
    fun photosCovered(candidates: List<FillInCandidate>): Int = candidates.map { it.missing.id }.toSet().size

    /** The tally after one more answer. */
    fun count(tally: FillInTally, answer: FillInAnswer?): FillInTally = when (answer?.result) {
        null -> tally.copy(failed = tally.failed + 1)
        FillInResult.FILLED -> tally.copy(filled = tally.filled + 1, filledBoth = tally.filledBoth + if ("date" in answer.details && "place" in answer.details) 1 else 0)
        FillInResult.ALREADY_COMPLETE -> tally.copy(already = tally.already + 1)
        FillInResult.NOT_SAME -> tally.copy(notSame = tally.notSame + 1)
        // Taken out of the album meanwhile: nothing to fill, and nothing went wrong.
        FillInResult.GONE -> tally
    }

    private fun photos(n: Int) = if (n == 1) "1 photo" else "$n photos"

    /** The end of a run, in plain words. `stopped`: the member pressed Stop, or the phone left Wi-Fi. */
    fun report(tally: FillInTally, stopped: Boolean): String {
        val parts = ArrayList<String>()
        if (tally.filled > 0) {
            parts.add(if (tally.filledBoth == tally.filled) "Filled in the date and place on ${photos(tally.filled)}." else "Filled in missing dates or places on ${photos(tally.filled)}.")
        }
        if (tally.notSame > 0) parts.add("${if (tally.notSame == 1) "1 was" else "${tally.notSame} were"} not the same picture and ${if (tally.notSame == 1) "was" else "were"} left alone.")
        if (tally.already > 0) parts.add("${if (tally.already == 1) "1 was" else "${tally.already} were"} the same picture, but this phone's copy had nothing more to add.")
        if (tally.failed > 0) parts.add("${if (tally.failed == 1) "1 could" else "${tally.failed} could"} not be sent. Try again later.")
        if (parts.isEmpty()) parts.add("Nothing was filled in.")
        if (stopped) parts.add(0, "Stopped.")
        return parts.joinToString(" ")
    }
}
