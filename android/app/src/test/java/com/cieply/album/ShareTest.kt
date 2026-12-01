package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareTest {
    @Test
    fun `who can see a trip is read with its link and choices`() {
        val s = AlbumJson.sharing(
            """{"kind":"trip","title":"Coast","visibility":"LINK","link":"https://album.example.com/share/abc","canChange":true,
               "choices":[{"value":"PRIVATE","label":"Family only","help":"Only family.","warnings":[]},
                          {"value":"PUBLIC","label":"Public","help":"Anyone.","warnings":["2 photos would become public"]}],
               "stillExposed":["1 photo is also in a public collection"]}""",
        )
        assertEquals("trip", s.kind)
        assertEquals("LINK", s.visibility)
        assertEquals("https://album.example.com/share/abc", s.link)
        assertTrue(s.canChange)
        assertEquals(listOf("PRIVATE", "PUBLIC"), s.choices.map { it.value })
        assertEquals(listOf("2 photos would become public"), s.choices[1].warnings)
        assertEquals(1, s.stillExposed.size)
    }

    @Test
    fun `a private one has no link`() {
        val s = AlbumJson.sharing("""{"kind":"activity","title":"Walk","visibility":"PRIVATE","link":null,"canChange":false,"choices":[]}""")
        assertNull(s.link)
        assertFalse(s.canChange)
        assertTrue(s.stillExposed.isEmpty())
    }

    @Test
    fun `a change says only what is asked`() {
        val a = JSONObject(AlbumJson.shareRequest("trip", "coast", null, "LINK", false))
        assertEquals("LINK", a.getString("visibility"))
        assertFalse(a.has("newLink"))
        assertFalse(a.has("activityId"))
        val b = JSONObject(AlbumJson.shareRequest("activity", "coast", "act1", null, true))
        assertTrue(b.getBoolean("newLink"))
        assertEquals("act1", b.getString("activityId"))
        assertFalse(b.has("visibility"))
    }

    @Test
    fun `an item carries what it is sent on as`() {
        val page = AlbumJson.items(
            """{"items":[
                {"id":"p","kind":"PHOTO","thumb":"/t","medium":"/m","send":"/api/photos/p/edited?v=1&view=share","video":null,"youtubeId":null,"day":null},
                {"id":"q","kind":"PHOTO","thumb":"/t2","medium":"/m2","send":null,"video":null,"youtubeId":null,"day":null},
                {"id":"c","kind":"VIDEO","thumb":"/t3","medium":"/m3","send":null,"video":"/api/photos/c/video?v=1","youtubeId":null,"day":null},
                {"id":"y","kind":"EXTERNAL_VIDEO","thumb":"/t4","medium":"/m4","send":null,"video":null,"youtubeId":"dQw","day":null}
            ],"next":null}""",
        )
        assertEquals("/api/photos/p/edited?v=1&view=share", page.items[0].send)
        assertEquals("/m2", page.items[1].send)
        assertEquals("/api/photos/c/video?v=1", page.items[2].clip)
        assertNull(page.items[2].send)
        assertEquals("dQw", page.items[3].youtubeId)
    }

    @Test
    fun `a big picture is read at the smallest power of two that brings its long side within the size sent`() {
        assertEquals(1, Helpers.sampleSize(4000, 3000))
        assertEquals(1, Helpers.sampleSize(4096, 3000))
        // One pixel over is already halved: read whole, a 50-megapixel photo would not fit in the phone's memory.
        assertEquals(2, Helpers.sampleSize(4097, 3000))
        assertEquals(2, Helpers.sampleSize(8000, 6000))
        assertEquals(2, Helpers.sampleSize(8192, 6000))
        assertEquals(4, Helpers.sampleSize(6000, 8200))
        assertEquals(4, Helpers.sampleSize(3000, 16384))
        assertEquals(8, Helpers.sampleSize(16400, 3000))
        assertEquals(2, Helpers.sampleSize(1000, 800, edge = 500))
    }

    @Test
    fun `a picture whose size could not be read is not shrunk`() {
        assertEquals(1, Helpers.sampleSize(0, 0))
        assertEquals(1, Helpers.sampleSize(-1, -1))
    }

    @Test
    fun `files are sent under a readable name`() {
        assertEquals("Coast-of-Maine-01.jpg", Helpers.outgoingName("Coast of Maine!", 0, "jpg"))
        assertEquals("Family-album-12.mp4", Helpers.outgoingName("  ", 11, "mp4"))
        assertEquals("Family-album-01.jpg", Helpers.outgoingName(null, 0, "jpg"))
    }

    @Test
    fun `a long title is cut to forty characters in the name`() {
        assertEquals("A".repeat(40) + "-01.jpg", Helpers.outgoingName("A".repeat(55), 0, "jpg"))
        assertEquals("A".repeat(40) + "-100.jpg", Helpers.outgoingName("A".repeat(40), 99, "jpg"))
    }

    @Test
    fun `letters a file name may not carry are left out of the name`() {
        assertEquals("t-Krakw-03.jpg", Helpers.outgoingName("Été à Kraków", 2, "jpg"))
        // Nothing usable left: the album's own name stands in.
        assertEquals("Family-album-01.jpg", Helpers.outgoingName("日本の夏", 0, "jpg"))
        assertEquals("Family-album-01.mp4", Helpers.outgoingName("../../", 0, "mp4"))
    }

    @Test
    fun `a link goes with its title`() {
        assertEquals("Coast\nhttps://x/share/a", Helpers.linkMessage("Coast", "https://x/share/a"))
        assertEquals("https://x/share/a", Helpers.linkMessage("", "https://x/share/a"))
    }

    @Test
    fun `the phone's own address is found inside a Google Photos one`() {
        assertEquals(
            "content://media/external/images/media/12345",
            Helpers.embeddedMediaUri("content://com.google.android.apps.photos.contentprovider/-1/1/content%3A%2F%2Fmedia%2Fexternal%2Fimages%2Fmedia%2F12345/ORIGINAL/NONE/image%2Fjpeg/123"),
        )
        assertNull(Helpers.embeddedMediaUri("content://com.google.android.apps.photos.contentprovider/0/1/mediakey%3A%2Flocal%3Aabc/ORIGINAL/NONE/1"))
        assertTrue(Helpers.canSendShared("com.android.providers.media.documents"))
        assertFalse(Helpers.canSendShared("com.whatsapp.provider.media"))
    }
}
