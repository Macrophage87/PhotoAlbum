package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

class PickFilterTest {
    private val newYork = ZoneId.of("America/New_York")
    private fun at(text: String, zone: ZoneId = newYork) = ZonedDateTime.of(java.time.LocalDateTime.parse(text), zone).toInstant().toEpochMilli()

    @Test
    fun `nothing narrowed shows everything`() {
        assertFalse(PickFilters.NONE.active)
        assertTrue(PickFilters.onDays(PickFilters.NONE, 0L, newYork))
        assertTrue(PickFilters.nearEnough(PickFilters.NONE, null))
        assertEquals("Showing: all photos and videos", PickFilters.summary(PickFilters.NONE))
    }

    @Test
    fun `a trip's days include its first and last day whole`() {
        val trip = Trip("t", "Maine", "2025-08-12", "2025-08-20")
        val f = PickFilters.tripDays(trip)!!
        assertEquals(Days.TRIP, f.days)
        assertTrue(PickFilters.onDays(f, at("2025-08-12T00:01"), newYork))
        assertTrue(PickFilters.onDays(f, at("2025-08-20T23:59"), newYork))
        assertFalse(PickFilters.onDays(f, at("2025-08-11T23:59"), newYork))
        assertFalse(PickFilters.onDays(f, at("2025-08-21T00:00"), newYork))
        assertEquals("Showing: The trip's days, Aug 12 – 20, 2025", PickFilters.summary(f))
    }

    @Test
    fun `a trip's days are counted on the trip's clock when it has one`() {
        val trip = Trip("t", "Paris", "2025-06-01", "2025-06-03", timezone = "Europe/Paris")
        val f = PickFilters.tripDays(trip)!!
        // 7 PM on May 31 in New York is 1 AM on June 1 in Paris: on the trip.
        assertTrue(PickFilters.onDays(f, at("2025-05-31T19:00"), newYork))
        // A zone the phone does not know falls back to the phone's own.
        val odd = PickFilters.tripDays(trip.copy(timezone = "Nowhere/Land"))!!
        assertFalse(PickFilters.onDays(odd, at("2025-05-31T19:00"), newYork))
    }

    @Test
    fun `a trip without readable dates offers no days`() {
        assertNull(PickFilters.tripDays(null))
        assertNull(PickFilters.tripDays(Trip("t", "x", "", "")))
        val oneDay = PickFilters.tripDays(Trip("t", "x", "2025-01-02", ""))!!
        assertEquals(oneDay.from, oneDay.to)
    }

    @Test
    fun `the recent choices count today in`() {
        val today = LocalDate.of(2026, 12, 2)
        assertEquals(today, PickFilters.recent(Days.TODAY, today).from)
        assertEquals(LocalDate.of(2026, 11, 26), PickFilters.recent(Days.WEEK, today).from)
        assertEquals(LocalDate.of(2026, 11, 3), PickFilters.recent(Days.MONTH, today).from)
        assertEquals(today, PickFilters.recent(Days.MONTH, today).to)
        assertFalse(PickFilters.recent(Days.ANY, today, PickFilters.recent(Days.WEEK, today)).active)
    }

    @Test
    fun `days chosen on the calendar may be picked either way round and keep the place`() {
        val place = NamedPlace("Jordan Pond, Maine", 44.326, -68.253)
        val f = PickFilters.chosen(LocalDate.of(2025, 9, 3), LocalDate.of(2025, 8, 28), PickFilter(near = place, miles = 5))
        assertEquals(LocalDate.of(2025, 8, 28), f.from)
        assertEquals(LocalDate.of(2025, 9, 3), f.to)
        assertEquals(place, f.near)
        assertEquals(5, f.miles)
        assertEquals("Showing: Aug 28 – Sep 3, 2025, within 5 miles of Jordan Pond", PickFilters.summary(f))
    }

    @Test
    fun `days are written briefly`() {
        val d = { s: String -> LocalDate.parse(s) }
        assertEquals("Aug 12, 2025", PickFilters.daysText(d("2025-08-12"), d("2025-08-12")))
        assertEquals("Aug 12 – 20, 2025", PickFilters.daysText(d("2025-08-12"), d("2025-08-20")))
        assertEquals("Aug 28 – Sep 3, 2025", PickFilters.daysText(d("2025-08-28"), d("2025-09-03")))
        assertEquals("Dec 28, 2025 – Jan 3, 2026", PickFilters.daysText(d("2025-12-28"), d("2026-01-03")))
        assertEquals("Any day", PickFilters.daysText(null, null))
    }

    @Test
    fun `near a place keeps what is within the distance and leaves out what has no place`() {
        val pond = NamedPlace("Jordan Pond", 44.326, -68.253)
        val f = PickFilter(near = pond, miles = 5)
        // Ellsworth is about 17 miles away; the pond's own car park a few hundred yards.
        assertTrue(PickFilters.nearEnough(f, LatLng(44.3205, -68.2535)))
        assertFalse(PickFilters.nearEnough(f, LatLng(44.5434, -68.4195)))
        assertTrue(PickFilters.nearEnough(f.copy(miles = 25), LatLng(44.5434, -68.4195)))
        assertFalse(PickFilters.nearEnough(f, null))
        assertEquals("Showing: within 1 mile of Jordan Pond", PickFilters.summary(PickFilter(near = pond, miles = 1)))
    }

    @Test
    fun `distance along the ground is right`() {
        // London to Paris is about 344 km.
        val km = PickFilters.metres(LatLng(51.5074, -0.1278), LatLng(48.8566, 2.3522)) / 1000
        assertTrue("was $km", km in 340.0..348.0)
    }

    @Test
    fun `the album's place lookup answer is read and bad hits are dropped`() {
        val body = """{"hits":[{"label":"Jordan Pond, Hancock County, Maine","lat":44.326,"lng":-68.253},{"label":"","lat":1,"lng":2},{"label":"Bad","lat":"x","lng":2},{"label":"Far","lat":91,"lng":0}]}"""
        val found = PickFilters.places(body)
        assertEquals(listOf(NamedPlace("Jordan Pond, Hancock County, Maine", 44.326, -68.253)), found)
        assertEquals("Jordan Pond", PickFilters.shortName(found[0].label))
        assertEquals(emptyList<NamedPlace>(), PickFilters.places("""{"hits":[],"disabled":true}"""))
        assertTrue(PickFilters.lookupOff("""{"hits":[],"disabled":true}"""))
        assertFalse(PickFilters.lookupOff("""{"hits":[]}"""))
        assertFalse(PickFilters.lookupOff("not json"))
    }

    @Test
    fun `remembered places are written and read back`() {
        val line = PickFilters.placeLine("IMG_1.jpg|123|456", LatLng(44.326, -68.253))
        assertEquals("IMG_1.jpg|123|456" to LatLng(44.326, -68.253), PickFilters.readPlaceLine(line))
        assertEquals("IMG_2.jpg|9|9" to null, PickFilters.readPlaceLine(PickFilters.placeLine("IMG_2.jpg|9|9", null)))
        // A name with a tab in it cannot break the line apart.
        assertEquals("a b|1|1" to null, PickFilters.readPlaceLine(PickFilters.placeLine("a\tb|1|1", null)))
        assertNull(PickFilters.readPlaceLine("cut sho"))
        assertNull(PickFilters.readPlaceLine("key\tx\ty"))
        assertNull(PickFilters.readPlaceLine(""))
    }
}
