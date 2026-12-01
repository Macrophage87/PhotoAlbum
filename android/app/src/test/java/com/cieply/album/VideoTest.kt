package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Test

class VideoTest {
    @Test
    fun `a YouTube item opens its watch page`() {
        assertEquals("https://www.youtube.com/watch?v=dQw4w9WgXcQ", Clips.youtubeLink("dQw4w9WgXcQ"))
        // An id is only ever letters, digits, - and _, but anything else is kept from breaking the address.
        assertEquals("https://www.youtube.com/watch?v=a%26b", Clips.youtubeLink("a&b"))
    }

    @Test
    fun `times read as a clock does`() {
        assertEquals("0:00", Clips.clock(0))
        assertEquals("0:07", Clips.clock(7_900))
        assertEquals("12:30", Clips.clock(750_000))
        assertEquals("1:02:03", Clips.clock(3_723_000))
        // The player says a negative time before it knows one.
        assertEquals("0:00", Clips.clock(-9_223_372_036_854L))
    }

    @Test
    fun `the seek bar stays between its ends`() {
        assertEquals(0f, Clips.fraction(5_000, 0), 0f)
        assertEquals(0.5f, Clips.fraction(5_000, 10_000), 0.0001f)
        assertEquals(1f, Clips.fraction(12_000, 10_000), 0f)
        assertEquals(0f, Clips.fraction(-1, 10_000), 0f)
    }
}
