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
    fun `a file whose collection has gone keeps its trip`() {
        val item = QueueItem("i", "content://x", false, "a.jpg", "k", 1, 1, tripId = "t", tripTitle = "Cornwall", collectionId = "c", collectionTitle = "Best")
        val after = UploadRules.withoutMissing(item, "collection-missing")!!
        assertEquals("t", after.tripId)
        assertNull(after.collectionId)
        assertTrue(after.note!!.contains("Best"))
        assertNull(UploadRules.withoutMissing(after, "collection-missing"))
        assertTrue(UploadRules.unreadable("Not an image.").contains("(Not an image)"))
    }
}
