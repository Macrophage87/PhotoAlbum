package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoDetailsTest {
    private val body = """{"photo":{"id":"p1","kind":"PHOTO","title":null,"caption":"Lunch","description":"A boat",
        "taken":"Mon, Aug 11, 2025 · 9:00 AM","takenFrom":"from the camera",
        "place":{"name":null,"lat":41.5,"lng":-70.6,"estimated":true,"guess":"Menemsha harbour","note":"from the sign","setBy":null},
        "uploadedBy":"Pat","camera":"Pixel 8","lens":null,"exposure":"1/500s · f/1.8","size":"4032 × 3024 · 2.0 MB","fileName":"beach.heic",
        "trip":{"slug":"coast","title":"Coast"},"activity":"Walk","collections":[{"slug":"best","title":"Best"}],
        "favourite":{"mine":true,"count":3},"canEdit":true,"canEditTitle":false,"canTrash":true,"trashed":false,
        "save":{"url":"/api/photos/p1/original?v=1","fileName":"beach.heic","mime":"image/heic"},"page":"/photos/p1"},
        "trashReasons":[{"value":"BLURRY","label":"Blurry, dark or out of focus","hint":null},{"value":"OTHER","label":"Something else","hint":null}]}"""

    @Test
    fun `an item's details are read as the album sends them`() {
        val answer = PhotoJson.answer(body)
        val p = answer.photo
        assertNull(p.title)
        assertEquals("Lunch", p.caption)
        assertEquals("Coast", p.trip)
        assertEquals(listOf("Best"), p.collections)
        assertEquals(Heart(true, 3), p.heart)
        assertTrue(p.canEdit)
        assertFalse(p.canEditTitle)
        assertEquals(SaveFile("/api/photos/p1/original?v=1", "beach.heic", "image/heic"), p.save)
        assertEquals("Menemsha harbour", p.place?.guess)
        assertEquals(listOf("BLURRY", "OTHER"), answer.reasons.map { it.value })
    }

    @Test
    fun `missing pieces are read as nothing`() {
        val p = PhotoJson.answer("""{"photo":{"id":"p2","place":null,"save":null,"trip":null,"favourite":null}}""").photo
        assertNull(p.place)
        assertNull(p.save)
        assertNull(p.trip)
        assertEquals(Heart(false, 0), p.heart)
        assertEquals("a family member", p.uploadedBy)
    }

    @Test
    fun `a caption is sent with the title only where it may change`() {
        assertFalse(JSONObject(PhotoJson.wordsRequest(" Lunch ", null)).has("title"))
        assertEquals("Lunch", JSONObject(PhotoJson.wordsRequest(" Lunch ", null)).getString("caption"))
        assertEquals("Boat", JSONObject(PhotoJson.wordsRequest("", " Boat ")).getString("title"))
        assertEquals("note", JSONObject(PhotoJson.trashRequest("OTHER", " note ")).getString("note"))
    }

    @Test
    fun `notes and the helper's description are read apart, and nothing is assumed of an older album`() {
        val p = PhotoJson.answer("""{"photo":{"id":"p3","notes":"Grandma's 80th","helperDescription":"A family at lunch.","canEditDescription":true}}""").photo
        assertEquals("Grandma's 80th", p.notes)
        assertEquals("A family at lunch.", p.helperDescription)
        assertTrue(p.canEditDescription)
        val old = PhotoJson.answer(body).photo
        assertNull(old.notes)
        assertNull(old.helperDescription)
        assertFalse(old.canEditDescription)
        assertEquals("A boat", old.description)
    }

    @Test
    fun `notes and a description are sent only when given`() {
        val plain = JSONObject(PhotoJson.wordsRequest("Lunch", null))
        assertFalse(plain.has("notes"))
        assertFalse(plain.has("description"))
        val all = JSONObject(PhotoJson.wordsRequest("Lunch", null, " Grandma's 80th ", " A family at lunch. "))
        assertEquals("Grandma's 80th", all.getString("notes"))
        assertEquals("A family at lunch.", all.getString("description"))
        // Emptied notes are sent, so the album clears them.
        assertEquals("", JSONObject(PhotoJson.wordsRequest("Lunch", null, "  ")).getString("notes"))
    }

    @Test
    fun `the heart and the place are said in words`() {
        assertEquals("Nobody has marked it yet.", PhotoJson.heartLine(Heart(false, 0)))
        assertEquals("Marked by you.", PhotoJson.heartLine(Heart(true, 1)))
        assertEquals("Marked by you and 2 more of the family.", PhotoJson.heartLine(Heart(true, 3)))
        assertEquals("Marked by 2 of the family.", PhotoJson.heartLine(Heart(false, 2)))
        assertEquals("41.50000, -70.60000", PhotoJson.placeLine(PhotoPlace(null, 41.5, -70.6, false, null, null, null)))
        assertEquals("Menemsha", PhotoJson.placeLine(PhotoPlace("Menemsha", 41.5, -70.6, false, null, null, null)))
    }

    @Test
    fun `the viewer takes the album's new words for the same item only`() {
        val item = AlbumItem("p1", "/t", null, false, true, caption = "Old", title = "T")
        val details = PhotoJson.answer(body).photo
        assertEquals("Lunch", withDetails(item, details).caption)
        assertEquals(details.title ?: details.suggestedTitle, withDetails(item, details).title)
        // With no title of its own, the helper's is kept for the viewer's heading; the photo's own wins when there is one.
        val suggested = details.copy(title = null, suggestedTitle = "Grandma at the harbor")
        assertEquals("Grandma at the harbor", withDetails(item, suggested).title)
        assertEquals("Harbor", withDetails(item, suggested.copy(title = "Harbor")).title)
        assertNull(withDetails(item, suggested.copy(suggestedTitle = null)).title)
        assertEquals("Old", withDetails(item.copy(id = "p9"), details).caption)
        assertEquals(item, withDetails(item, null))
    }

    @Test
    fun `the helper's title is read apart from the photo's own, and is never what is sent`() {
        val p = PhotoJson.answer("""{"photo":{"id":"p3","title":null,"suggestedTitle":"Grandma at the harbor","canEdit":true,"canEditTitle":true}}""").photo
        assertNull(p.title)
        assertEquals("Grandma at the harbor", p.suggestedTitle)
        // The box starts from the photo's own title, so an untouched box sends an empty title, not the suggestion.
        assertEquals("", JSONObject(PhotoJson.wordsRequest("Lunch", p.title ?: "")).getString("title"))
        assertNull(PhotoJson.answer("""{"photo":{"id":"p4","title":"Boat"}}""").photo.suggestedTitle)
        assertTrue(PhotoJson.titleHint("Grandma at the harbor").contains("Grandma at the harbor"))
        assertEquals("Shown when the item is listed or shared.", PhotoJson.titleHint(null))
    }
}
