package com.cieply.album

/**
 * The parts of casting that are plain reckoning and words, kept apart from Google's casting library so they are
 * tested on the build machine.
 */
object TvWords {
    /** How long before a television's address runs out the app asks the album for a fresh one. */
    const val RENEW_MS = 15 * 60 * 1000L

    /** The slowest and quickest a slideshow moves on by itself, in seconds per photo. */
    const val SLOWEST = 60
    const val QUICKEST = 5

    /**
     * When a signed address stops working, read from the address itself (`cast=<when>.<signature>`, see the
     * website's `lib/cast/link`), or null when it says nothing of it.
     */
    fun expiry(address: String?): Long? {
        if (address == null) return null
        val m = Regex("[?&]cast=(\\d{1,15})\\.").find(address) ?: return null
        return m.groupValues[1].toLongOrNull()
    }

    /** Whether this address runs out within `RENEW_MS` of `now` (or has already). An address that does not say is left alone. */
    fun renewDue(address: String?, now: Long): Boolean {
        val until = expiry(address) ?: return false
        return until - now < RENEW_MS
    }

    /** The soonest any of these addresses runs out, or null when none says. */
    fun soonest(addresses: List<String>): Long? = addresses.mapNotNull { expiry(it) }.minOrNull()

    /** A pace the slideshow can really keep: never quicker than the television can fetch and show a photo. */
    fun pace(seconds: Int): Int = seconds.coerceIn(QUICKEST, SLOWEST)

    /** Said to a screen reader as the televisions appear: how many there are to choose from. */
    fun found(count: Int): String = when (count) {
        0 -> "Looking for TVs…"
        1 -> "Found 1 TV. Tap its name to show the album on it."
        else -> "Found $count TVs. Tap one to show the album on it."
    }

    /** What to check when no television has turned up, one step to a line. */
    val NONE_FOUND = listOf(
        "The TV is switched on.",
        "It has Chromecast or Google TV built in, or one plugged in.",
        "This phone is on the same Wi-Fi as the TV (not mobile data, and not a guest network).",
        "Then tap Look again.",
    )

    /** Why a television did not start the album's slideshow, from the code Google's casting library gives. */
    fun startProblem(code: Int, kind: StartFailure): String? = when (kind) {
        StartFailure.CANCELLED -> null
        StartFailure.NO_APP ->
            "The TV found the album but would not open its slideshow (code $code). Ask whoever looks after the album to check the album's TV page is published in Google's Cast console."
        StartFailure.SLOW ->
            "The TV did not answer in time. Check it is on and on the same Wi-Fi as this phone, then tap its name again."
        StartFailure.OTHER ->
            "The TV did not connect (code $code). Check it is on and on the same Wi-Fi as this phone, then tap its name again."
    }

    enum class StartFailure { CANCELLED, NO_APP, SLOW, OTHER }

    /** Said when a television stops showing the album without this phone asking it to. */
    const val ENDED = "The TV stopped showing the album. It may have been switched off, or something else was put on it. Choose the TV again to carry on."

    /** Said when the phone has lost touch with the television and Google's casting library is trying to get it back. */
    const val LOST = "Lost touch with the TV. Trying again…"

    /** Said when that did not work. */
    const val LOST_FOR_GOOD = "Lost touch with the TV. Check this phone is on the same Wi-Fi as the TV, then choose the TV again."
}
