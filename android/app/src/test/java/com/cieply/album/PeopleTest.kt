package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PeopleTest {
    @Test
    fun `the people and the pets are read with a picture and a count`() {
        val list = PeopleJson.people(
            """{"people":[{"id":"p1","name":"Grandma Jo","kind":"HUMAN","detail":"grandmother","photos":12,"picture":{"thumb":"/api/photos/a/thumb?v=1","medium":"/api/photos/a/medium?v=1"},"page":"/people/p1"},
                          {"id":"p2","name":"Sam","kind":"HUMAN","detail":"","photos":1,"picture":null,"page":"/people/p2"}],
               "pets":[{"id":"d1","name":"Biscuit","kind":"PET","detail":"dog","photos":3,"picture":null,"page":"/people/d1"}]}""",
        )
        assertEquals(listOf("Grandma Jo", "Sam"), list.people.map { it.name })
        assertEquals("/api/photos/a/thumb?v=1", list.people[0].picture)
        assertEquals(12, list.people[0].photos)
        assertNull(list.people[1].picture)
        assertEquals("", list.people[1].detail)
        assertTrue(list.pets[0].pet)
        assertFalse(list.people[0].pet)
    }

    @Test
    fun `who is on a photo is read, with where they are when it is known`() {
        val found = PeopleJson.photoPeople(
            """{"photo":{"id":"x","width":1200,"height":800,"medium":"/api/photos/x/medium?v=2"},"canEdit":true,
               "tags":[{"personId":"p1","name":"Grandma Jo","kind":"HUMAN","box":[0.3,0.2,0.16,0.22],"hand":true},
                       {"personId":"d1","name":"Biscuit","kind":"PET","box":null,"hand":true}],
               "people":[{"id":"p1","name":"Grandma Jo"}],"pets":[{"id":"d1","name":"Biscuit"}]}""",
        )
        assertEquals("x", found.photoId)
        assertEquals(1200, found.width)
        assertTrue(found.canEdit)
        assertEquals(listOf(0.3, 0.2, 0.16, 0.22), found.tags[0].box)
        assertNull(found.tags[1].box)
        assertEquals("PET", found.tags[1].kind)
        assertEquals(listOf("Grandma Jo"), found.people.map { it.name })
        assertEquals(listOf("d1"), found.pets.map { it.id })
    }

    @Test
    fun `somebody who may not change the photo is offered nobody, and a picture of unknown size still reads`() {
        val found = PeopleJson.photoPeople("""{"photo":{"id":"x","width":null,"height":null,"medium":"/m"},"canEdit":false,"tags":[],"people":[],"pets":[]}""")
        assertFalse(found.canEdit)
        assertNull(found.width)
        assertNull(found.height)
        assertTrue(found.people.isEmpty())
    }

    @Test
    fun `a new tag's box stays on the picture however close to the edge it was tapped`() {
        assertEquals(listOf(0.42, 0.39, 0.16, 0.22), PeopleJson.boxAround(0.5, 0.5).map { Math.round(it * 100) / 100.0 })
        val corner = PeopleJson.boxAround(0.0, 1.0)
        assertEquals(0.0, corner[0], 1e-9)
        assertEquals(1 - PeopleJson.BOX_H, corner[1], 1e-9)
        val other = PeopleJson.boxAround(1.0, 0.0)
        assertEquals(1 - PeopleJson.BOX_W, other[0], 1e-9)
        assertEquals(0.0, other[1], 1e-9)
    }

    @Test
    fun `tagging asks for somebody known by id, somebody new by name, and a pet without a box`() {
        val known = JSONObject(PeopleJson.addRequest("x", "p1", null, listOf(0.1, 0.2, 0.16, 0.22)))
        assertEquals("add", known.getString("action"))
        assertEquals("p1", known.getString("personId"))
        assertFalse(known.has("name"))
        assertEquals(4, known.getJSONArray("box").length())

        val fresh = JSONObject(PeopleJson.addRequest("x", null, "  Grandma Jo ", listOf(0.1, 0.2, 0.16, 0.22)))
        assertEquals("Grandma Jo", fresh.getString("name"))
        assertFalse(fresh.has("personId"))

        val pet = JSONObject(PeopleJson.addRequest("x", "d1", null, null))
        assertFalse(pet.has("box"))

        val off = JSONObject(PeopleJson.removeRequest("x", "p1"))
        assertEquals("remove", off.getString("action"))
        assertEquals("p1", off.getString("personId"))
    }

    @Test
    fun `a person's photos page through like a collection's`() {
        val page = AlbumJson.items("""{"person":{"id":"p1","name":"Jo"},"items":[{"id":"a","kind":"PHOTO","thumb":"/t","medium":"/m","day":"2025-08-11","mine":true,"page":"/photos/a"}],"total":101,"next":100}""")
        assertEquals("100", page.next)
        assertTrue(page.items[0].mine)
        assertEquals("1 photo", PeopleJson.photoCount(1))
        assertEquals("3 photos", PeopleJson.photoCount(3))
    }

    @Test
    fun `somebody's photos are asked for a page at a time, the first without a place to start from`() {
        assertEquals("/api/v1/album/people/p%2F1", PeopleJson.personPath("p/1", null))
        assertEquals("/api/v1/album/people/p1?from=100", PeopleJson.personPath("p1", "100"))
    }

    @Test
    fun `somebody tagged without a place is put on the whole picture`() {
        val o = JSONObject(PeopleJson.addRequest("x", "p1", null, PeopleJson.WHOLE))
        val box = o.getJSONArray("box")
        assertEquals(listOf(0.0, 0.0, 1.0, 1.0), (0 until 4).map { box.getDouble(it) })
    }

    @Test
    fun `a photo in a grid is said by what it is, its day and its words`() {
        assertEquals("Photo, Tue, Aug 12, 2025, Lunch", PeopleJson.tileWords(AlbumItem("a", "/t", "2025-08-12", false, true, caption = "Lunch", title = "T")))
        assertEquals("Video", PeopleJson.tileWords(AlbumItem("a", "/t", null, true, true)))
        // Photos with no words are told apart by where they are in the grid and where they were taken.
        assertEquals("Photo 3 of 30, Tue, Aug 12, 2025, Wellfleet", PeopleJson.tileWords(AlbumItem("a", "/t", "2025-08-12", false, true, place = "Wellfleet"), 2, 30))
        assertEquals("Photo, Tue, Aug 12, 2025", PeopleJson.tileWords(AlbumItem("a", "/t", "2025-08-12", false, true), 0, 1))
    }

    @Test
    fun `the next page starts earlier by as many photos as went to the trash`() {
        assertEquals("98", PeopleJson.nextAfterRemoving("100", 2))
        assertEquals("100", PeopleJson.nextAfterRemoving("100", 0))
        assertEquals("0", PeopleJson.nextAfterRemoving("1", 5))
        // A place that is not a number cannot be moved: the list is fetched afresh instead.
        assertNull(PeopleJson.nextAfterRemoving("abc", 1))
    }
}
