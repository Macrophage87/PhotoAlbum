package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ArrangeTest {
    @Test
    fun `a trip's settings are read with its days, zone, family and cover`() {
        val a = ArrangeJson.arrangement(
            """{"kind":"trip","slug":"coast","id":"t1","title":"Coast","canChange":true,"canDelete":false,"description":"Sea air.",
               "startDate":"2025-08-10","endDate":"2025-08-16","timezone":"Europe/London","zones":["UTC","Europe/London"],
               "participants":["u2"],"members":[{"id":"u1","label":"Pat"},{"id":"u2","label":"Sam"}],
               "cover":{"id":"p1","thumb":"/api/photos/p1/thumb?v=1","medium":"/api/photos/p1/medium?v=1"},"coverChosen":true,
               "photos":12,"deleteWarning":"Delete \"Coast\"? The photos are kept."}""",
        )
        assertEquals("trip", a.kind)
        assertTrue(a.canChange)
        assertFalse(a.canDelete)
        assertEquals("Sea air.", a.description)
        assertEquals("2025-08-16", a.endDate)
        assertEquals(listOf("UTC", "Europe/London"), a.zones)
        assertEquals(listOf("u2"), a.participants)
        assertEquals(FamilyMember("u2", "Sam"), a.members[1])
        assertEquals("/api/photos/p1/thumb?v=1", a.coverThumb)
        assertTrue(a.coverChosen)
        assertEquals(12, a.photos)
        assertTrue(a.deleteWarning.contains("kept"))
    }

    @Test
    fun `somebody else's is read as not theirs to change`() {
        val a = ArrangeJson.arrangement("""{"kind":"collection","slug":"best","id":"c1","title":"Best","canChange":false}""")
        assertFalse(a.canChange)
        assertNull(a.coverThumb)
        assertEquals("", a.description)
        assertTrue(a.members.isEmpty())
    }

    @Test
    fun `a trip's details are sent with its days and who was there, a collection's with its words only`() {
        val trip = JSONObject(ArrangeJson.detailsRequest("trip", "coast", " Coast ", "Sea air. ", "2025-08-10", "2025-08-16", "UTC", listOf()))
        assertEquals("Coast", trip.getString("title"))
        assertEquals("Sea air.", trip.getString("description"))
        assertEquals("2025-08-10", trip.getString("startDate"))
        assertEquals(0, trip.getJSONArray("participants").length())
        val collection = JSONObject(ArrangeJson.detailsRequest("collection", "best", "Best", "", "2025-08-10", null, "UTC", listOf("u1")))
        assertFalse(collection.has("startDate"))
        assertFalse(collection.has("participants"))
        assertEquals("", collection.getString("description"))
    }

    @Test
    fun `forgetting a cover sends a null`() {
        assertTrue(JSONObject(ArrangeJson.coverRequest("trip", "coast", null)).isNull("photoId"))
        assertEquals("p1", JSONObject(ArrangeJson.coverRequest("trip", "coast", "p1")).getString("photoId"))
    }

    @Test
    fun `a saved order and the answers to taking out and adding are read`() {
        val o = ArrangeJson.order("""{"items":[{"itemId":"i1","id":"p1","thumb":"/t1","day":"2025-08-12","ready":true},{"itemId":"i2","id":"p2","thumb":"/t2","day":null}],"arranged":true}""")
        assertEquals(listOf("i1", "i2"), o.items.map { it.itemId })
        assertNull(o.items[1].day)
        assertTrue(o.arranged)
        assertEquals(TakenOut(2, 1), ArrangeJson.takenOut("""{"removed":2,"notYours":1}"""))
        assertEquals(listOf("3 photos would become public"), ArrangeJson.warnings("""{"warnings":["3 photos would become public"]}"""))
        // That they look like another trip's is said first.
        assertEquals(listOf("They look like Italy's.", "3 photos would become public"), ArrangeJson.warnings("""{"warnings":["3 photos would become public"],"mismatch":["They look like Italy's."]}"""))
        val covers = ArrangeJson.covers("""{"photos":[{"id":"p1","thumb":"/t1","title":null}],"next":null,"total":1}""")
        assertNull(covers.next)
        assertNull(covers.photos[0].title)
        assertEquals("i9", JSONObject(ArrangeJson.orderRequest("best", listOf("i9"))).getJSONArray("itemIds").getString(0))
        assertTrue(JSONObject(ArrangeJson.byDateRequest("best")).getBoolean("byDate"))
    }

    @Test
    fun `moving a photo up or down changes only its place`() {
        assertEquals(listOf("b", "a", "c"), Arranging.moved(listOf("a", "b", "c"), 1, 0))
        assertEquals(listOf("a", "c", "b"), Arranging.moved(listOf("a", "b", "c"), 1, 2))
        assertEquals(listOf("a", "b", "c"), Arranging.moved(listOf("a", "b", "c"), 0, -1))
        assertEquals(listOf("a", "b", "c"), Arranging.moved(listOf("a", "b", "c"), 2, 3))
        // Straight to the top, and straight to the bottom.
        assertEquals(listOf("c", "a", "b"), Arranging.moved(listOf("a", "b", "c"), 2, 0))
        assertEquals(listOf("b", "c", "a"), Arranging.moved(listOf("a", "b", "c"), 0, 2))
    }

    @Test
    fun `lines say who was there and what was taken out`() {
        assertEquals("Everyone", Arranging.whoLine(0))
        assertEquals("1 of the family", Arranging.whoLine(1))
        assertEquals("3 of the family", Arranging.whoLine(3))
        assertEquals("2 taken out. They are still in the album, on no trip, and can be put on a trip again. 1 not yours to change.", Arranging.takenOutLine("trip", TakenOut(2, 1)))
        assertEquals("1 taken out. It is still in the album.", Arranging.takenOutLine("collection", TakenOut(1, 0)))
    }

    @Test
    fun `the page is shown again as just saved`() {
        val show = Show("trip", "coast", "Coast", "Aug 10 to 16, 2025", 3, id = "t1", cover = "/old", startDate = "2025-08-10", endDate = "2025-08-16")
        val a = PlaceSettings("trip", "seaside", "t1", "Seaside", true, description = "", startDate = "2025-08-09", endDate = "2025-08-16", coverThumb = "/new")
        val again = Arranging.showFor(show, a)
        assertEquals("seaside", again.slug)
        assertEquals("Seaside", again.title)
        assertNull(again.description)
        assertEquals("Aug 9 to 16, 2025", again.detail)
        assertEquals("/new", again.cover)
        assertEquals(3, again.items)
        val same = PlaceSettings("trip", "coast", "t1", "Coast", true, startDate = "2025-08-10", endDate = "2025-08-16", coverThumb = "/old")
        assertEquals(show, Arranging.showFor(show, same))
    }

    @Test
    fun `taking out that fails part of the way says how many were done and how many are left`() {
        val ids = (1..5).map { "p$it" }
        var calls = 0
        val r = takeOutInParts(ids, size = 2) { some ->
            calls++
            if (calls == 3) throw AlbumException("The album is busy. Try again in a minute.")
            TakenOut(some.size, 0)
        }
        assertEquals(4, r.removed)
        assertEquals(1, r.left)
        assertTrue(!r.problem.isNullOrBlank())
        assertEquals(
            "4 taken out. They are still in the album. The last 1 was not taken out. The album is busy. Choose it again to finish.",
            Arranging.takenOutLine("collection", TakenOut(4, 0, left = 1, problem = "The album is busy.")),
        )
        assertEquals(
            "2 taken out. They are still in the album, on no trip, and can be put on a trip again. The other 3 were not taken out. The album could not be reached. Choose them again to finish.",
            Arranging.takenOutLine("trip", TakenOut(2, 0, left = 3)),
        )
        // All done: nothing left to say.
        assertEquals(TakenOut(5, 0), takeOutInParts(ids, size = 2) { TakenOut(it.size, 0) })
    }

    @Test
    fun `taking out that fails before anything was done simply fails`() {
        try {
            takeOutInParts(listOf("p1", "p2"), size = 1) { throw AlbumException("No.") }
            org.junit.Assert.fail("It should have failed")
        } catch (e: AlbumException) {
            assertEquals("No.", e.message)
        }
    }

    @Test
    fun `leaving with changes not saved is asked about in words`() {
        assertEquals("You changed this trip's details and have not saved them.", Arranging.unsavedLine("trip"))
        assertEquals("You changed this collection's details and have not saved them.", Arranging.unsavedLine("collection"))
    }

    @Test
    fun `the settings are named for what they are of`() {
        assertEquals("Trip settings", Arranging.settingsName("trip"))
        assertEquals("Collection settings", Arranging.settingsName("collection"))
    }

    @Test
    fun `an order is only asked about on leaving when photos were moved`() {
        val items = listOf(OrderItem("i1", "p1", "/t1", null), OrderItem("i2", "p2", "/t2", null))
        val fetched = items.map { it.itemId }
        assertFalse(Arranging.orderChanged(fetched, items))
        assertTrue(Arranging.orderChanged(fetched, Arranging.moved(items, 0, 1)))
        // Moved and moved back is the order the album has.
        assertFalse(Arranging.orderChanged(fetched, Arranging.moved(Arranging.moved(items, 0, 1), 1, 0)))
        // Nothing fetched yet: nothing to save.
        assertFalse(Arranging.orderChanged(emptyList(), null))
    }

    @Test
    fun `the add page chooses from the album for one place at a time, an activity with its trip`() {
        val trip = Trip("t1", "Coast", "2025-08-10", "2025-08-16")
        val walk = Outing("a1", "Cliff walk", "Walk", "2025-08-11T08:00", "2025-08-11T10:00")
        val best = CollectionName("c1", "Best")
        assertNull(AddTarget.of(Filing()))
        assertNull(AddTarget.of(Filing(trip = trip, collection = best)))
        assertEquals(AddTarget("trip", "t1", "Coast", tripId = "t1"), AddTarget.of(Filing(trip = trip)))
        val onWalk = AddTarget.of(Filing(trip = trip, outing = walk))!!
        assertEquals(AddTarget("activity", "a1", "Cliff walk", tripId = "t1"), onWalk)
        assertEquals("the activity Cliff walk", onWalk.where)
        assertEquals("kind=activity&id=a1", onWalk.query())
        assertEquals("kind=collection&id=c1", AddTarget.of(Filing(collection = best))!!.query())
        // Opened from a trip's own page, it is named by its address as before.
        val show = Show("trip", "coast walk", "Coast", "", 3, id = "t1")
        assertEquals("kind=trip&slug=coast+walk", AddTarget.of(show).query())
        val body = JSONObject(ArrangeJson.addRequest(onWalk, listOf("p1", "p2")))
        assertEquals("activity", body.getString("kind"))
        assertEquals("a1", body.getString("id"))
        assertFalse(body.has("slug"))
        assertEquals(2, body.getJSONArray("photoIds").length())
    }
}
