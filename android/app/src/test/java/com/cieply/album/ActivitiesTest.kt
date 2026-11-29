package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivitiesTest {
    private val page = """
        {"activity":{"id":"a1","title":"Walk","type":"HIKE","label":"Hike","start":"2025-08-11T08:00","end":"2025-08-11T11:00",
                     "timezone":"America/New_York","description":null,"participants":["u1"],"page":"/trips/coast/activities/a1"},
         "trip":{"id":"t1","slug":"coast","title":"Coast"},
         "stats":[{"label":"Distance","value":"5.00 mi"},{"label":"Moving time","value":"2h 00m"}],
         "track":{"id":"k1","line":[[44.3,-68.2],[44.31,-68.21]]},
         "items":[{"id":"p1","kind":"PHOTO","thumb":"/api/photos/p1/thumb","medium":"/api/photos/p1/medium","day":"2025-08-11","mine":true}],
         "canEdit":true,
         "types":[{"type":"HIKE","label":"Hike"},{"type":"BIKE","label":"Bike ride"}],
         "members":[{"id":"u1","label":"Pat"},{"id":"u2","label":"Sam"}]}
    """.trimIndent()

    @Test
    fun `an activity's page is read with its figures, route, photos and who may change it`() {
        val p = ActivityJson.page(page)
        assertEquals("Walk", p.title)
        assertEquals("Hike", p.label)
        assertNull(p.description)
        assertEquals(listOf("u1"), p.participants)
        assertEquals("coast", p.tripSlug)
        assertEquals(listOf(ActivityStat("Distance", "5.00 mi"), ActivityStat("Moving time", "2h 00m")), p.stats)
        assertTrue(p.hasTrack)
        assertEquals(listOf(Pair(44.3, -68.2), Pair(44.31, -68.21)), p.line)
        assertEquals(listOf("p1"), p.items.map { it.id })
        assertTrue(p.items[0].mine)
        assertTrue(p.canEdit)
        assertEquals(listOf("HIKE", "BIKE"), p.kinds.map { it.type })
        assertEquals(listOf("Pat", "Sam"), p.members.map { it.label })
        assertEquals(Outing("a1", "Walk", "Hike", "2025-08-11T08:00", "2025-08-11T11:00"), p.outing)
    }

    @Test
    fun `an activity without a track or photos reads as having none`() {
        val p = ActivityJson.page(
            """{"activity":{"id":"a","title":"Lunch","type":"FOOD","label":"Food","start":"2025-08-11T12:00","end":"2025-08-11T13:00","description":"Fish."},
                "trip":{"id":"t","slug":"s","title":"S"},"stats":[],"track":null,"items":[],"canEdit":false,"types":[],"members":[]}""",
        )
        assertFalse(p.hasTrack)
        assertTrue(p.line.isEmpty())
        assertTrue(p.items.isEmpty())
        assertEquals("Fish.", p.description)
        assertFalse(p.canEdit)
    }

    @Test
    fun `a change is sent with its words trimmed and who was there`() {
        val o = JSONObject(ActivityJson.saveRequest("  Walk ", "HIKE", "2025-08-11T08:00", "2025-08-11T11:00", " Up. ", listOf("u1", "u2")))
        assertEquals("Walk", o.getString("title"))
        assertEquals("Up.", o.getString("description"))
        assertEquals(2, o.getJSONArray("participants").length())
        assertTrue(JSONObject(ActivityJson.deleteRequest(true)).getBoolean("deleteTrack"))
    }

    @Test
    fun `an import's answers are read as it goes and as it ends`() {
        assertEquals("job-1", ActivityJson.importStarted("""{"jobId":"job-1","importKey":"imports/x.gpx"}"""))
        val going = ActivityJson.importState("""{"state":"active","summary":null,"error":null}""")
        assertFalse(going.finished)
        assertNull(going.summary)
        val done = ActivityJson.importState(
            """{"state":"completed","error":null,"summary":{"kind":"gpx","pointsRead":2408,"skipped":["One track had no times"],
                "tracks":[{"trackId":"k","activityId":"a9","name":"Morning walk","pointCount":1204,"distanceM":4989.0,"type":"HIKE"},
                          {"trackId":"g","activityId":null,"name":"Google trace","pointCount":30,"distanceM":0,"type":null}]}}""",
        )
        assertTrue(done.finished)
        val s = done.summary
        assertNotNull(s)
        s!!
        assertEquals("a9", s.tracks[0].activityId)
        assertNull(s.tracks[1].activityId)
        assertEquals("Morning walk · 1,204 points · 3.10 mi", ActivityText.importedLine(s.tracks[0]))
        assertEquals("Google trace · 30 points", ActivityText.importedLine(s.tracks[1]))
        assertEquals("GPX · 2,408 points read · 2 routes added", ActivityText.importHeadline(s))
        assertEquals(listOf("One track had no times"), s.skipped)
        val failed = ActivityJson.importState("""{"state":"failed","summary":null,"error":"Could not tell what kind of file it is."}""")
        assertTrue(failed.finished)
        assertEquals("Could not tell what kind of file it is.", failed.error)
    }

    @Test
    fun `when it happened is said as the website says it`() {
        assertEquals("Mon, Aug 11, 2025, 8:00 AM – 11:30 AM", ActivityText.whenLine("2025-08-11T08:00", "2025-08-11T11:30"))
        assertEquals("Mon, Aug 11, 2025, 10:00 PM – Tue, Aug 12, 2025, 1:00 AM", ActivityText.whenLine("2025-08-11T22:00", "2025-08-12T01:00"))
    }

    @Test
    fun `distances are in miles as on the website`() {
        assertEquals("5.00 mi", ActivityText.miles(8046.72))
        assertEquals("12.4 mi", ActivityText.miles(20000.0))
    }

    @Test
    fun `only files the album is known not to read are stopped before sending`() {
        // a TCX file is made into GPX on the phone (TrackFiles.prepare), so it is no longer turned away
        assertNull(ActivityText.fileProblem("ride.tcx"))
        assertNotNull(ActivityText.fileProblem("places.KML"))
        assertNotNull(ActivityText.fileProblem("IMG_1.JPG"))
        assertNull(ActivityText.fileProblem("walk.gpx"))
        assertNull(ActivityText.fileProblem("ride.FIT"))
        assertNull(ActivityText.fileProblem("Timeline.json"))
        assertNull(ActivityText.fileProblem("track"))
    }

    @Test
    fun `the route is fitted in its box, north up, keeping its shape`() {
        // A line due east: it spans the width and sits in the middle of the height.
        val east = ActivityText.fit(listOf(Pair(0.0, 0.0), Pair(0.0, 1.0)), 100f, 50f, 10f)
        assertEquals(10f, east[0].first, 0.01f)
        assertEquals(90f, east[1].first, 0.01f)
        assertEquals(25f, east[0].second, 0.01f)
        // North is up: the northern end is drawn higher (a smaller y).
        val north = ActivityText.fit(listOf(Pair(0.0, 0.0), Pair(1.0, 0.0)), 100f, 100f, 10f)
        assertTrue(north[1].second < north[0].second)
        assertEquals(10f, north[1].second, 0.01f)
        // At 60° north a degree of longitude is half as wide as one of latitude.
        val square = ActivityText.fit(listOf(Pair(60.0, 0.0), Pair(61.0, 2.0)), 200f, 200f, 0f)
        val w = square[1].first - square[0].first
        val h = square[0].second - square[1].second
        assertEquals(1.0f, w / h, 0.03f)
        assertTrue(ActivityText.fit(emptyList(), 100f, 100f, 10f).isEmpty())
        // A single spot is drawn in the middle rather than divided by nothing.
        val spot = ActivityText.fit(listOf(Pair(1.0, 1.0), Pair(1.0, 1.0)), 100f, 100f, 10f)
        assertEquals(50f, spot[0].first, 0.01f)
        assertEquals(50f, spot[0].second, 0.01f)
    }
}
