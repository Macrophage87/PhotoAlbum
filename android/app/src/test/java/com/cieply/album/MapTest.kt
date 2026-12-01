package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MapTest {
    private val whole = """{
        "photos":{"points":[["p1",-68.05,44.05,"2025-08-11",0,1,2],["p2",-70,45,null,1,0,null]],"cells":[],"complete":true,"version":"v"},
        "version":"v","total":2,
        "rings":{"day":{"groups":[],"colours":[]},"activity":{"groups":[],"colours":[]},"uploader":null},
        "tracks":{"type":"FeatureCollection","features":[
            {"type":"Feature","geometry":{"type":"LineString","coordinates":[[-68,44],[-68.1,44.1]]},
             "properties":{"trackId":"t1","activityId":null,"activityTitle":"Walk","source":"GPX","name":"walk.gpx","color":"#2e7d32","distanceM":5200}},
            {"type":"Feature","geometry":{"type":"LineString","coordinates":[]},"properties":{"trackId":"t2","source":"GOOGLE","color":"#2563eb"}}
        ]},
        "bounds":[[-70,44],[-68,45]],
        "trips":[],
        "basemap":{"styleUrl":null,"style":{"version":8,"sources":{"basemap":{"type":"raster","tiles":["https://tile.openstreetmap.org/{z}/{x}/{y}.png"]}},"layers":[]}},
        "colours":{"track":"#c1272d","marker":"#14213d","cluster":"#0b3d91"}
    }"""

    @Test
    fun `a whole map is read with its pins, lines, bounds, basemap and colours`() {
        val m = MapJson.map(whole)
        assertEquals(listOf(MapPin("p1", -68.05, 44.05), MapPin("p2", -70.0, 45.0)), m.photos.pins)
        assertTrue(m.photos.complete)
        assertEquals(2, m.total)
        assertEquals(listOf(-70.0, 44.0, -68.0, 45.0), m.bounds)
        assertNull(m.styleUrl)
        assertTrue(m.styleJson!!.contains("tile.openstreetmap.org"))
        assertEquals(MapColours("#c1272d", "#14213d", "#0b3d91"), m.colours)
        // The line with no points is left out, and nulls are dropped from what is kept.
        assertEquals(1, m.trackCount)
        val kept = JSONObject(m.tracksJson).getJSONArray("features").getJSONObject(0).getJSONObject("properties")
        assertEquals("t1", kept.getString("trackId"))
        assertFalse(kept.has("activityId"))
    }

    @Test
    fun `an empty map has no bounds and falls back to the website's colours`() {
        val m = MapJson.map("""{"photos":{"points":[],"cells":[],"complete":true},"total":0,"tracks":{"type":"FeatureCollection","features":[]},"bounds":null}""")
        assertNull(m.bounds)
        assertEquals(0, m.trackCount)
        assertNull(m.styleUrl)
        assertNull(m.styleJson)
        assertEquals("#2563eb", m.colours.marker)
    }

    @Test
    fun `a style address is kept as an address`() {
        val m = MapJson.map("""{"photos":{},"total":0,"tracks":{"features":[]},"basemap":{"styleUrl":"https://tiles.example.com/style.json","style":null}}""")
        assertEquals("https://tiles.example.com/style.json", m.styleUrl)
        assertNull(m.styleJson)
    }

    @Test
    fun `a view of a big map is read with the album's own groups`() {
        val v = MapJson.view("""{"points":[["p1",1.5,2.5,null,0,0,0]],"cells":[{"at":[10,20],"n":1234,"box":[9,19,11,21],"rings":{}}],"complete":false,"version":"v"}""")
        assertFalse(v.complete)
        assertEquals(listOf(MapPin("p1", 1.5, 2.5)), v.pins)
        assertEquals(listOf(MapCell(10.0, 20.0, 1234, 9.0, 19.0, 11.0, 21.0)), v.cells)
        val cell = JSONObject(MapJson.cellsJson(v.cells)).getJSONArray("features").getJSONObject(0)
        assertEquals("1.2k", cell.getJSONObject("properties").getString("label"))
        assertEquals(10.0, cell.getJSONObject("geometry").getJSONArray("coordinates").getDouble(0), 0.0)
    }

    @Test
    fun `pins become points in longitude then latitude`() {
        val f = JSONObject(MapJson.pinsJson(listOf(MapPin("a", -68.0, 44.0)))).getJSONArray("features").getJSONObject(0)
        assertEquals("a", f.getJSONObject("properties").getString("id"))
        val at = f.getJSONObject("geometry").getJSONArray("coordinates")
        assertEquals(-68.0, at.getDouble(0), 0.0)
        assertEquals(44.0, at.getDouble(1), 0.0)
    }

    @Test
    fun `each map has its own address`() {
        assertEquals("/api/v1/album/map", MapJson.path(MapOf("album")))
        assertEquals("/api/v1/album/trips/coast/map", MapJson.path(MapOf("trip", "coast", "Coast")))
        assertEquals("/api/v1/album/collections/best%20of/map", MapJson.path(MapOf("collection", "best of")))
    }

    @Test
    fun `a view across the date line is counted on round the globe`() {
        assertEquals("bbox=-10.000000,40.000000,10.000000,50.000000&zoom=5.00", MapJson.viewQuery(-10.0, 40.0, 10.0, 50.0, 5.0))
        assertEquals("bbox=170.000000,-90.000000,190.000000,90.000000&zoom=3.50", MapJson.viewQuery(170.0, -95.0, -170.0, 95.0, 3.5))
    }

    @Test
    fun `tapped photos are described in the order they were tapped, with their trip and activity`() {
        val items = MapJson.details(
            """{"photos":[
                {"id":"b","thumbUrl":"/api/photos/b/thumb?v=1","mediumUrl":"/api/photos/b/medium?v=1","caption":null,"activityTitle":null,"uploadedBy":"Pat","trip":null},
                {"id":"a","thumbUrl":"/api/photos/a/thumb?v=2","mediumUrl":"/api/photos/a/medium?v=2","caption":"The lighthouse","activityTitle":"Walk","uploadedBy":"Pat","trip":{"slug":"coast","title":"Coast"}}
            ]}""",
            listOf("a", "gone", "b"),
        )
        assertEquals(listOf("a", "b"), items.map { it.id })
        assertEquals("/api/photos/a/medium?v=2", items[0].medium)
        assertEquals("The lighthouse", items[0].caption)
        assertEquals("Coast · Walk", items[0].place)
        assertEquals("/photos/a", items[0].page)
        assertNull(items[1].caption)
        assertNull(items[1].place)
    }

    @Test
    fun `counts and tracks are said plainly`() {
        assertEquals("999", MapJson.countLabel(999))
        assertEquals("12k", MapJson.countLabel(12_400))
        assertEquals("Walk · 3.2 miles (5.2 km)", MapJson.trackLabel("Walk", "walk.gpx", 5200.0))
        assertEquals("walk.gpx", MapJson.trackLabel(null, "walk.gpx", null))
        assertEquals("1 photo", MapJson.summary(0, 1))
        assertEquals("1 route · 2 photos", MapJson.summary(1, 2))
    }

    @Test
    fun `the photos in the part of the map showing are found, across the date line too`() {
        val pins = listOf(MapPin("a", -70.6, 41.5), MapPin("b", 2.3, 48.8), MapPin("c", 179.5, -17.0), MapPin("d", -179.5, -17.5))
        assertEquals(listOf("a"), MapJson.pinsInView(pins, -80.0, 30.0, -60.0, 50.0).map { it.id })
        // A view across the date line: its east edge is west of its west edge, or counted on past 180.
        assertEquals(listOf("c", "d"), MapJson.pinsInView(pins, 170.0, -30.0, -170.0, 0.0).map { it.id })
        assertEquals(listOf("c", "d"), MapJson.pinsInView(pins, 170.0, -30.0, 190.0, 0.0).map { it.id })
        // The whole world, and a view too far north.
        assertEquals(4, MapJson.pinsInView(pins, -200.0, -85.0, 200.0, 85.0).size)
        assertTrue(MapJson.pinsInView(pins, -180.0, 60.0, 180.0, 85.0).isEmpty())
    }

    @Test
    fun `what cannot be shown from the photos button is said in words`() {
        assertNull(MapJson.inViewNote(12, 0))
        assertTrue(MapJson.inViewNote(0, 0)!!.startsWith("There are no photos in this part of the map."))
        assertTrue(MapJson.inViewNote(0, 3)!!.contains("Zoom in"))
        assertTrue(MapJson.inViewNote(75, 0)!!.startsWith("Showing the first 60 of the 75 photos"))
        assertTrue(MapJson.inViewNote(5, 2)!!.contains("numbered circles"))
        assertEquals(
            "Map of Coast, showing 1 route · 2 photos. To see the photos, use the Photos on this map button above. To zoom, use the Zoom in and Zoom out buttons.",
            MapJson.mapWords("Map of Coast", 1, 2),
        )
        // With no photos there is no such button, so it is not spoken of.
        assertEquals("Map of Coast, showing 1 route · 0 photos. To zoom, use the Zoom in and Zoom out buttons.", MapJson.mapWords("Map of Coast", 1, 0))
    }

    @Test
    fun `an activity's map draws its own route and opens on it`() {
        val two = """{"photos":{"points":[],"cells":[],"complete":true},"total":0,
            "tracks":{"type":"FeatureCollection","features":[
              {"type":"Feature","geometry":{"type":"LineString","coordinates":[[-68,44],[-68.1,44.2]]},"properties":{"activityId":"a1"}},
              {"type":"Feature","geometry":{"type":"LineString","coordinates":[[-70,40],[-71,41]]},"properties":{"activityId":"a2"}}
            ]},"bounds":[[-71,40],[-68,44.2]]}"""
        val trip = MapJson.map(two)
        assertEquals(2, trip.trackCount)
        val one = MapJson.focus(trip, "a1")
        assertEquals(1, one.trackCount)
        assertEquals(listOf(-68.1, 44.0, -68.0, 44.2), one.bounds)
        assertTrue(one.tracksJson.contains("a1"))
        assertFalse(one.tracksJson.contains("a2"))
        // An activity with no route of its own, or no activity asked for: the trip's map as it stands.
        assertEquals(trip, MapJson.focus(trip, "nobody"))
        assertEquals(trip, MapJson.focus(trip, null))
    }
}
