package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FillInRulesTest {
    private val day = 24L * 3600 * 1000
    private fun album(id: String, name: String, w: Int = 4032, h: Int = 3024, addedMs: Long? = 100 * day) = MissingDetails(id, w, h, name, 1_000_000, true, true, addedMs)
    private fun phone(n: Int, name: String, w: Int = 4032, h: Int = 3024, takenMs: Long? = 50 * day + n) = PhoneShot("content://media/$n", name, w, h, 3_000_000, takenMs)

    @Test
    fun `a picture of the same size and name is the one sent, either way round`() {
        val found = FillInRules.candidates(
            listOf(album("a", "PXL_20250812_133000.jpg")),
            listOf(phone(1, "PXL_20250812_133000.jpg", 3024, 4032), phone(2, "PXL_20250812_133001.jpg"), phone(3, "pxl_20250812_133000.HEIC", 4000, 3000)),
        )
        assertEquals(listOf("content://media/1"), found.map { it.shot.uri })
        assertTrue(found.single().byName)
    }

    @Test
    fun `a real name no picture here has means none of them, whatever their size`() {
        assertTrue(FillInRules.candidates(listOf(album("a", "Beach.jpg")), listOf(phone(1, "PXL_1.jpg"), phone(2, "PXL_2.jpg"))).isEmpty())
    }

    @Test
    fun `a name that says nothing tries a few pictures of that size taken before it was added, newest first`() {
        val shots = (1..6).map { phone(it, "PXL_$it.jpg") } + phone(7, "PXL_late.jpg", takenMs = 200 * day) + phone(8, "PXL_small.jpg", 640, 480)
        val found = FillInRules.candidates(listOf(album("a", "image.jpg")), shots)
        assertEquals(FillInRules.MOST_PER_PHOTO, found.size)
        assertEquals(listOf("content://media/6", "content://media/5", "content://media/4"), found.map { it.shot.uri })
        assertFalse(found.any { it.byName })
    }

    @Test
    fun `each picture is sent for one photograph at most, a named match first, and no more than the most in all`() {
        val found = FillInRules.candidates(listOf(album("guess", "image.jpg"), album("named", "PXL_1.jpg")), listOf(phone(1, "PXL_1.jpg")))
        assertEquals(listOf("named"), found.map { it.missing.id })
        val many = (1..10).map { album("m$it", "PXL_$it.jpg") }
        assertEquals(4, FillInRules.candidates(many, (1..10).map { phone(it, "PXL_$it.jpg") }, most = 4).size)
        assertEquals(2, FillInRules.photosCovered(FillInRules.candidates(listOf(album("x", "photo.jpg"), album("y", "PXL_9.jpg")), (1..9).map { phone(it, "PXL_$it.jpg") })))
    }

    @Test
    fun `reads the album's list and its answers`() {
        val page = FillInRules.page("""{"items":[{"id":"a","width":4032,"height":3024,"originalName":"image.jpg","sizeBytes":12,"missingDate":true,"missingPlace":false,"mine":true,"addedAt":"2025-08-12T13:30:00.000Z"}],"total":1,"next":null}""")
        assertEquals(MissingDetails("a", 4032, 3024, "image.jpg", 12, true, false, 1755005400000), page.items.single())
        assertNull(page.next)
        assertEquals(1, page.total)
        assertEquals(FillInAnswer(FillInResult.FILLED, listOf("date", "place")), FillInRules.answer("""{"filled":true,"photoId":"a","outcome":"details-added","details":["date","place"]}"""))
        assertEquals(FillInResult.NOT_SAME, FillInRules.answer("""{"filled":false,"photoId":"a","reason":"not-same-picture"}""").result)
        assertEquals(FillInResult.ALREADY_COMPLETE, FillInRules.answer("""{"filled":false,"photoId":"a","outcome":"already-complete","details":[],"reason":"already-complete"}""").result)
    }

    @Test
    fun `says at the end what was filled in and what was left alone`() {
        var tally = FillInTally()
        repeat(14) { tally = FillInRules.count(tally, FillInAnswer(FillInResult.FILLED, listOf("date", "place"))) }
        repeat(3) { tally = FillInRules.count(tally, FillInAnswer(FillInResult.NOT_SAME, emptyList())) }
        assertEquals("Filled in the date and place on 14 photos. 3 were not the same picture and were left alone.", FillInRules.report(tally, stopped = false))
        tally = FillInRules.count(tally, FillInAnswer(FillInResult.FILLED, listOf("date")))
        tally = FillInRules.count(tally, null)
        assertEquals(
            "Stopped. Filled in missing dates or places on 15 photos. 3 were not the same picture and were left alone. 1 could not be sent. Try again later.",
            FillInRules.report(tally, stopped = true),
        )
        assertEquals("Nothing was filled in.", FillInRules.report(FillInTally(), stopped = false))
        assertTrue(FillInRules.generic("IMAGE (2).JPG"))
        assertFalse(FillInRules.generic("IMG_1234.jpg"))
    }

    @Test
    fun `a file the album will not take is not the same picture, and only a passing failure is worth trying later`() {
        assertEquals(FillInResult.GONE, FillInRules.refused(404)?.result)
        assertEquals(FillInResult.NOT_SAME, FillInRules.refused(415)?.result)
        assertEquals(FillInResult.NOT_SAME, FillInRules.refused(413)?.result)
        assertNull(FillInRules.refused(500))
        assertNull(FillInRules.refused(0))
    }
}
