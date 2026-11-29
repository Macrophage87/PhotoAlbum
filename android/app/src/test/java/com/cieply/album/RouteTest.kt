package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class RouteTest {
    private val t0 = 1_754_906_400_000L // 2025-08-11T10:00:00Z

    @Test
    fun `distance along the ground is what a map would say`() {
        // One degree of latitude is about 111.2 km everywhere.
        val a = Fix(t0, 44.0, -68.0)
        val b = Fix(t0 + 1000, 45.0, -68.0)
        assertEquals(111_195.0, Route.metres(a, b), 50.0)
        assertEquals(0.0, Route.metres(a, a), 0.0)
    }

    @Test
    fun `no distance is counted across a pause`() {
        val first = listOf(Fix(t0, 44.0, -68.0), Fix(t0 + 60_000, 44.001, -68.0))
        val second = listOf(Fix(t0 + 600_000, 44.1, -68.0), Fix(t0 + 660_000, 44.101, -68.0))
        val d = Route.distanceM(listOf(first, second))
        assertEquals(2 * 111.2, d, 1.0)
    }

    @Test
    fun `a vague fix is dropped, and so is a jump across town`() {
        val f = FixFilter()
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0, 44.0, -68.0, accuracy = 8f)))
        assertEquals(FixFilter.Verdict.INACCURATE, f.judge(Fix(t0 + 2000, 44.0001, -68.0, accuracy = 120f)))
        // Five kilometres in two seconds.
        assertEquals(FixFilter.Verdict.JUMP, f.judge(Fix(t0 + 4000, 44.045, -68.0, accuracy = 8f)))
        // Back where it was walking: kept, and the jump forgotten.
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 6000, 44.0001, -68.0, accuracy = 8f)))
        assertEquals(FixFilter.Verdict.OLD, f.judge(Fix(t0 + 6000, 44.0002, -68.0, accuracy = 8f)))
    }

    @Test
    fun `standing still adds no points, but a long wait does`() {
        val f = FixFilter()
        f.judge(Fix(t0, 44.0, -68.0, accuracy = 5f))
        assertEquals(FixFilter.Verdict.STILL, f.judge(Fix(t0 + 2000, 44.00001, -68.0, accuracy = 5f)))
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 40_000, 44.00001, -68.0, accuracy = 5f)))
    }

    @Test
    fun `jumps that agree with each other are believed`() {
        val f = FixFilter()
        f.judge(Fix(t0, 44.0, -68.0, accuracy = 5f))
        // Ten kilometres away, then steadily on from there: the first fix was the wrong one.
        val verdicts = (1..4).map { f.judge(Fix(t0 + it * 2000L, 44.09 + it * 0.00002, -68.0, accuracy = 5f)) }
        assertEquals(listOf(FixFilter.Verdict.JUMP, FixFilter.Verdict.JUMP, FixFilter.Verdict.JUMP, FixFilter.Verdict.KEEP), verdicts)
    }

    @Test
    fun `a fast drive is not taken for jumps`() {
        val f = FixFilter()
        f.judge(Fix(t0, 44.0, -68.0, accuracy = 5f))
        // About 30 metres a second, a motorway's speed.
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 5000, 44.00135, -68.0, accuracy = 5f)))
    }

    @Test
    fun `the file is read back with its pauses, and a line cut short is skipped`() {
        val text = listOf(
            Route.startLine(t0),
            Route.fixLine(Fix(t0 + 1000, 44.1234567, -68.7654321, 12.5, 4f)),
            Route.fixLine(Fix(t0 + 61_000, 44.124, -68.765, null, null)),
            Route.pauseLine(t0 + 120_000),
            Route.fixLine(Fix(t0 + 130_000, 50.0, 1.0)), // while paused: not part of the route
            Route.resumeLine(t0 + 300_000),
            Route.fixLine(Fix(t0 + 301_000, 44.2, -68.7)),
            "p ${t0 + 302_000} 44.2",
        ).joinToString("\n")
        val r = Route.read(text)!!
        assertEquals(RecordingState.RECORDING, r.state)
        assertEquals(2, r.segments.size)
        assertEquals(3, r.points)
        assertEquals(44.1234567, r.segments[0][0].lat, 1e-9)
        assertEquals(12.5, r.segments[0][0].ele!!, 1e-9)
        assertNull(r.segments[0][1].ele)
        assertEquals(120_000L, r.activeMs)
        assertEquals(120_000L + 60_000L, r.activeMsAt(t0 + 360_000))

        val stopped = Route.read(text + "\n" + Route.stopLine(t0 + 400_000))!!
        assertEquals(RecordingState.STOPPED, stopped.state)
        assertEquals(220_000L, stopped.activeMs)
        assertEquals(t0 + 400_000, stopped.endedAt)
        assertEquals(220_000L, stopped.activeMsAt(t0 + 999_999))
        assertNull(Route.read(""))
    }

    @Test
    fun `the GPX is what the album's import reads`() {
        val gpx = Route.gpx("Walk & talk <on> the \"shore\"", "HIKE", listOf(listOf(Fix(t0, 44.3, -68.2, 10.0)), emptyList(), listOf(Fix(t0 + 1500, 44.31, -68.21))))
        assertTrue(gpx.contains("<name>Walk &amp; talk &lt;on&gt; the &quot;shore&quot;</name>"))
        assertTrue(gpx.contains("<type>hiking</type>"))
        assertTrue(gpx.contains("<trkpt lat=\"44.3000000\" lon=\"-68.2000000\"><ele>10.0</ele><time>2025-08-11T10:00:00Z</time></trkpt>"))
        assertTrue(gpx.contains("<time>2025-08-11T10:00:01.500Z</time>"))
        assertEquals(2, Regex("<trkseg>").findAll(gpx).count())
        assertTrue(!Route.gpx("x", "FOOD", emptyList()).contains("<type>"))
    }

    @Test
    fun `distance, time and names are said plainly`() {
        assertEquals("2.04 miles (3.28 km)", Route.distanceLine(3283.0))
        assertEquals("12.4 miles (20.0 km)", Route.distanceLine(20_000.0))
        assertEquals("1 hour 5 minutes", Route.durationLine(65 * 60_000L))
        assertEquals("2 hours", Route.durationLine(2 * 3_600_000L))
        assertEquals("1 minute", Route.durationLine(61_000L))
        assertEquals("40 seconds", Route.durationLine(40_000L))
        val utc = ZoneId.of("UTC")
        assertEquals("Bike ride on 11 Aug", Route.title("Bike ride", t0, utc))
        assertEquals("route-2025-08-11-1000.gpx", Route.fileName(t0, utc))
        assertTrue(Route.overCap(Route.CAP_MS))
    }
}
