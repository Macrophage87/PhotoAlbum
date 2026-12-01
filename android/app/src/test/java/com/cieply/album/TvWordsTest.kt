package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TvWordsTest {
    private val sig = "A".repeat(43)

    @Test
    fun `an address says when it runs out`() {
        assertEquals(1_800_000_000_000L, TvWords.expiry("/api/photos/p1/preview?v=3&cast=1800000000000.$sig"))
        assertEquals(1_800_000_000_000L, TvWords.expiry("/api/music/s1?cast=1800000000000.$sig"))
        assertNull(TvWords.expiry("/api/photos/p1/thumb?v=3"))
        assertNull(TvWords.expiry(null))
    }

    @Test
    fun `an address is renewed a quarter of an hour before it runs out, and one that says nothing is left alone`() {
        val now = 1_800_000_000_000L
        assertFalse(TvWords.renewDue("/x?cast=${now + 60 * 60 * 1000}.$sig", now))
        assertTrue(TvWords.renewDue("/x?cast=${now + 10 * 60 * 1000}.$sig", now))
        assertTrue(TvWords.renewDue("/x?cast=${now - 1}.$sig", now))
        assertFalse(TvWords.renewDue("/x?v=1", now))
        assertEquals(now + 5, TvWords.soonest(listOf("/a?cast=${now + 9}.$sig", "/b?cast=${now + 5}.$sig", "/c")))
    }

    @Test
    fun `a slideshow never moves on quicker than a TV can keep up with`() {
        assertEquals(5, TvWords.pace(3))
        assertEquals(10, TvWords.pace(10))
        assertEquals(60, TvWords.pace(600))
    }

    @Test
    fun `what is said when a TV will not start says what to do, and nothing when the member cancelled`() {
        assertNull(TvWords.startProblem(2002, TvWords.StartFailure.CANCELLED))
        val noApp = TvWords.startProblem(2004, TvWords.StartFailure.NO_APP)
        assertNotNull(noApp)
        assertTrue(noApp!!.contains("2004"))
        assertTrue(noApp.contains("Cast console"))
        assertTrue(TvWords.startProblem(15, TvWords.StartFailure.SLOW)!!.contains("Wi-Fi"))
        assertTrue(TvWords.startProblem(7, TvWords.StartFailure.OTHER)!!.contains("code 7"))
    }

    @Test
    fun `the number of TVs found is said in words`() {
        assertEquals("Looking for TVs…", TvWords.found(0))
        assertTrue(TvWords.found(1).startsWith("Found 1 TV."))
        assertTrue(TvWords.found(3).startsWith("Found 3 TVs."))
    }
}
