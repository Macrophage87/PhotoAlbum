package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class CommentsTest {
    @Test
    fun `a photo's comments are read oldest first with who may change them`() {
        val t = CommentJson.thread(
            """{"photoId":"p1","canAdd":true,"comments":[
                 {"id":"c1","body":"That's Aunt Rose","author":"Pat","mine":true,"canChange":true,"createdAt":"2025-08-12T10:00:00.000Z","editedAt":null},
                 {"id":"c2","body":"Ice cream after","author":"A former member","mine":false,"canChange":false,"createdAt":"2025-08-13T23:30:00.000Z","editedAt":"2025-08-14T08:00:00.000Z"}]}""",
        )
        assertEquals("p1", t.photoId)
        assertTrue(t.canAdd)
        assertEquals(listOf("c1", "c2"), t.comments.map { it.id })
        assertTrue(t.comments[0].canChange)
        assertNull(t.comments[0].editedAt)
        assertFalse(t.comments[1].canChange)
        assertEquals("2025-08-14T08:00:00.000Z", t.comments[1].editedAt)
    }

    @Test
    fun `a photo in the trash takes no new comments, and an empty answer reads as none`() {
        val t = CommentJson.thread("""{"photoId":"p1","canAdd":false}""")
        assertFalse(t.canAdd)
        assertTrue(t.comments.isEmpty())
    }

    @Test
    fun `the byline says who, the day it was written here, and whether it was changed`() {
        val utc = ZoneId.of("UTC")
        val c = Comment("c1", "x", "Pat", true, true, "2025-08-12T10:00:00.000Z", null)
        assertEquals("Pat · 12 Aug 2025", CommentJson.byline(c, utc))
        assertEquals("Pat · 13 Aug 2025 · edited", CommentJson.byline(c.copy(createdAt = "2025-08-12T23:30:00Z", editedAt = "2025-08-14T08:00:00Z"), ZoneId.of("Asia/Tokyo")))
        assertEquals("Pat", CommentJson.byline(c.copy(createdAt = ""), utc))
    }

    @Test
    fun `what is sent is the words, trimmed, or a delete`() {
        assertEquals("Hello there", JSONObject(CommentJson.textRequest("  Hello there \n")).getString("body"))
        assertTrue(JSONObject(CommentJson.deleteRequest()).getBoolean("delete"))
        assertEquals("/api/v1/album/photos/abc/comments", CommentJson.path("abc"))
        assertEquals("/api/v1/album/photos/abc/comments/c%2F1", CommentJson.path("abc", "c/1"))
    }
}
