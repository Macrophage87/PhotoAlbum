package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadRulesTest {
    @Test
    fun `trying again after trouble waits a little longer each time, and never more than five minutes`() {
        assertEquals(listOf(30L, 60L, 120L, 240L, 300L, 300L), (1..6).map { UploadRules.retryDelaySeconds(it) })
        assertEquals(300L, UploadRules.retryDelaySeconds(500))
        assertEquals(30L, UploadRules.retryDelaySeconds(0))
    }

    @Test
    fun `what is waiting says why`() {
        fun reason(chosen: Int = 1, auto: Int = 0, sending: Boolean = false, online: Boolean = true, metered: Boolean = false, wifiOnly: Boolean = false, autoData: Boolean = false, trouble: Boolean = false, update: Boolean = false) =
            UploadRules.waitReason(chosen, auto, sending, online, metered, wifiOnly, autoData, trouble, update)
        assertEquals(WaitReason.NONE, reason(chosen = 0))
        assertEquals(WaitReason.NO_INTERNET, reason(online = false))
        assertEquals(WaitReason.WIFI_ONLY, reason(metered = true, wifiOnly = true))
        assertEquals(WaitReason.STARTING, reason(metered = true))
        assertEquals(WaitReason.AUTO_WIFI, reason(chosen = 0, auto = 3, metered = true))
        assertEquals(WaitReason.STARTING, reason(chosen = 0, auto = 3, metered = true, autoData = true))
        assertEquals(WaitReason.ALBUM_TROUBLE, reason(trouble = true))
        assertEquals(WaitReason.IN_TURN, reason(sending = true, trouble = true))
        assertEquals(WaitReason.UPDATE_NEEDED, reason(update = true, online = false))
        // A full album is said before anything else that is not the member's to fix, and names who can make room.
        assertEquals(WaitReason.ALBUM_FULL, UploadRules.waitReason(1, 0, false, true, false, false, false, true, false, full = true))
        assertEquals(WaitReason.IN_TURN, UploadRules.waitReason(1, 0, true, true, false, false, false, false, false, full = true))
        assertTrue(UploadRules.waitWords(WaitReason.ALBUM_FULL, "Stephen")!!.contains("until Stephen makes room"))
        for (r in WaitReason.values()) if (r != WaitReason.NONE) assertTrue(UploadRules.waitWords(r)!!.isNotBlank())
        assertNull(UploadRules.waitWords(WaitReason.NONE))
    }

    @Test
    fun `the album's answer about what it took is read, with or without the newer fields`() {
        val body = """{"photos":[
            {"id":"a","status":"READY","error":null,"trip":{"id":"t1","slug":"cornwall","title":"Cornwall"},"trashed":false},
            {"id":"b","status":"FAILED","error":"Not an image","trip":null},
            {"id":"c","status":"READY","error":null,"trip":null,"trashed":true}
        ]}"""
        val read = UploadRules.statuses(body)
        assertEquals(AlbumState("a", "READY", null, false, "Cornwall", "cornwall", "t1"), read["a"])
        assertEquals("Not an image", read["b"]!!.error)
        assertFalse(read["b"]!!.trashed)
        assertTrue(read["c"]!!.trashed)
    }

    @Test
    fun `reads a photo the album folded into the same picture, and says what it added`() {
        val body = """{"photos":[{"id":"new","status":"READY","error":null,"trashed":false,"trip":null,"merged":{"into":"old","outcome":"details-added","details":["date","place"]}},{"id":"plain","status":"READY","error":null,"trashed":false,"trip":null}]}"""
        val read = UploadRules.statuses(body)
        assertEquals("old", read["new"]!!.mergedInto)
        assertEquals(listOf("date", "place"), read["new"]!!.mergedDetails)
        assertNull(read["plain"]!!.mergedInto)
        assertNull(read["plain"]!!.mergedDetails)
        assertEquals("Added its date and place.", UploadRules.mergedLine(listOf("date", "place", "camera")))
        assertEquals("Added its date.", UploadRules.mergedLine(listOf("date")))
        assertEquals("Added its place.", UploadRules.mergedLine(listOf("place")))
        assertEquals("Added its details.", UploadRules.mergedLine(listOf("name")))
        assertEquals("It already had its date and place.", UploadRules.mergedLine(emptyList()))
    }

    @Test
    fun `a file whose collection has gone keeps its trip`() {
        val item = QueueItem("i", "content://x", false, "a.jpg", "k", 1, 1, tripId = "t", tripTitle = "Cornwall", collectionId = "c", collectionTitle = "Best")
        val after = UploadRules.withoutMissing(item, "collection-missing")!!
        assertEquals("t", after.tripId)
        assertNull(after.collectionId)
        assertTrue(after.note!!.contains("Best"))
        assertNull(UploadRules.withoutMissing(after, "collection-missing"))
        assertTrue(UploadRules.unreadable("Not an image.").contains("(Not an image)"))
    }

    @Test
    fun `every line the album took is asked about, in groups it answers at once`() {
        fun line(n: Int, state: ItemState) = QueueItem(id = "i$n", uri = "u$n", video = false, name = "n$n", key = "k$n", bytes = null, lastModifiedMs = null, state = state, photoId = "p$n")
        val items = (1..450).map { line(it, ItemState.SENT) } + line(451, ItemState.ALREADY) + line(452, ItemState.FAILED) + line(453, ItemState.WAITING).copy(photoId = null)
        val batches = UploadRules.statusBatches(items)
        assertEquals(listOf(200, 200, 51), batches.map { it.size })
        assertEquals((1..451).map { "p$it" }, batches.flatten())
        assertTrue(UploadRules.statusBatches(emptyList()).isEmpty())
    }
}
