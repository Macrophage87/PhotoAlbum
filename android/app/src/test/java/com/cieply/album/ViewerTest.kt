package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ViewerTest {
    @Test
    fun `a photo is made no bigger than five times and no smaller than its own size`() {
        assertEquals(1f, Zooming.scale(0.4f), 0f)
        assertEquals(2.5f, Zooming.scale(2.5f), 0f)
        assertEquals(Zooming.MOST, Zooming.scale(40f), 0f)
    }

    @Test
    fun `the point under the fingers stays put as the photo grows`() {
        // A point 100 to the right of the middle, at the photo's own size, is still 100 to the right at twice the size.
        val offset = Zooming.about(0f, 1f, 2f, 100f)
        assertEquals(-100f, offset, 0.001f)
        // Where that point is drawn: the middle, moved by the offset, plus the point's place times the size.
        assertEquals(100f, offset + 2f * 100f, 0.001f)
        // Made bigger about the middle, nothing moves.
        assertEquals(0f, Zooming.about(0f, 1f, 3f, 0f), 0f)
    }

    @Test
    fun `a bigger photo cannot be moved past its own edge`() {
        // At twice the size on a page 400 wide the photo overhangs 200 each side, so it moves 200 at most.
        assertEquals(200f, Zooming.clamp(900f, 2f, 400f), 0f)
        assertEquals(-200f, Zooming.clamp(-900f, 2f, 400f), 0f)
        assertEquals(50f, Zooming.clamp(50f, 2f, 400f), 0f)
        // At its own size it does not move at all.
        assertEquals(0f, Zooming.clamp(30f, 1f, 400f), 0f)
    }

    @Test
    fun `big pictures are decoded smaller, small ones as they are`() {
        assertEquals(1, Pictures.sampleSize(400, Pictures.LONGEST))
        assertEquals(1, Pictures.sampleSize(4000, Pictures.LONGEST))
        assertEquals(2, Pictures.sampleSize(6000, Pictures.LONGEST))
        assertEquals(4, Pictures.sampleSize(12000, Pictures.LONGEST))
    }

    @Test
    fun `only a picture the album failed to send, not one it refused, is asked for again`() {
        assertTrue(Pictures.worthRetrying(0))
        assertTrue(Pictures.worthRetrying(503))
        assertFalse(Pictures.worthRetrying(404))
        assertFalse(Pictures.worthRetrying(401))
    }

    @Test
    fun `a tile that could not be fetched says so to a screen reader`() {
        assertEquals("Photo, Tue, Aug 12, 2025, could not be fetched", Pictures.failedWords("Photo, Tue, Aug 12, 2025"))
    }

    @Test
    fun `the full-size copy is read when the album gives one`() {
        val page = AlbumJson.items(
            """{"items":[{"id":"p1","kind":"PHOTO","thumb":"/t1","medium":"/m1","full":"/f1","page":"/photos/p1"},
               {"id":"p2","kind":"VIDEO","thumb":"/t2","medium":"/m2","full":null,"page":"/photos/p2"}],"next":null}""",
        )
        assertEquals("/f1", page.items[0].full)
        assertNull(page.items[1].full)
    }

    @Test
    fun `a trip's page says its words as the album holds them now`() {
        val trip = AlbumJson.items("""{"trip":{"slug":"coast","title":"Coast","description":"Sea air."},"items":[],"next":null}""")
        assertEquals(PlaceAbout("Coast", "Sea air."), trip.about)
        // A description cleared on the website is read as none, not as the card's old one.
        val cleared = AlbumJson.items("""{"collection":{"slug":"best","title":"Best","description":null},"items":[],"next":2}""")
        assertEquals(PlaceAbout("Best", null), cleared.about)
        assertNull(AlbumJson.items("""{"items":[],"next":null}""").about)
    }
}
