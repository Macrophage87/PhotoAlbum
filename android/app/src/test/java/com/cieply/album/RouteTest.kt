package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        assertEquals("Bike ride on Aug 11", Route.title("Bike ride", t0, utc))
        assertEquals("Activity on Aug 11", Route.title(null, t0, utc))
        assertEquals("route-2025-08-11-1000.gpx", Route.fileName(t0, utc))
        assertTrue(Route.overCap(Route.CAP_MS))
    }

    @Test
    fun `a mile is one mile, and tenths take over at ten`() {
        assertEquals("1.00 mile (1.61 km)", Route.distanceLine(1609.344))
        assertEquals("0.00 miles (0.00 km)", Route.distanceLine(0.0))
        assertEquals("9.99 miles (16.1 km)", Route.distanceLine(9.99 * 1609.344))
        assertEquals("10.0 miles (16.1 km)", Route.distanceLine(10 * 1609.344))
    }

    @Test
    fun `a file with lines out of order is still read sensibly`() {
        // Stopped while paused: the pause is not counted, and it ends at the stop.
        val paused = Route.read(listOf(Route.startLine(t0), Route.pauseLine(t0 + 60_000), Route.stopLine(t0 + 600_000)).joinToString("\n"))!!
        assertEquals(RecordingState.STOPPED, paused.state)
        assertEquals(60_000L, paused.activeMs)
        assertEquals(t0 + 600_000, paused.endedAt)
        assertNull(paused.runningSince)

        // A second start does not begin again, and a resume with no pause before it does not open a new stretch.
        val odd = Route.read(
            listOf(
                Route.fixLine(Fix(t0 - 5000, 10.0, 10.0)), // before the start: not part of the route
                Route.startLine(t0),
                Route.fixLine(Fix(t0 + 1000, 44.0, -68.0)),
                Route.startLine(t0 + 30_000),
                Route.resumeLine(t0 + 40_000),
                Route.fixLine(Fix(t0 + 50_000, 44.001, -68.0)),
            ).joinToString("\n"),
        )!!
        assertEquals(t0, odd.startedAt)
        assertEquals(RecordingState.RECORDING, odd.state)
        assertEquals(t0, odd.runningSince)
        assertEquals(1, odd.segments.size)
        assertEquals(2, odd.points)
        assertEquals(44.0, odd.first!!.lat, 1e-9)
        assertEquals(t0 + 50_000, odd.lastAt)

        // Nothing but positions, never started: no recording.
        assertNull(Route.read(Route.fixLine(Fix(t0, 44.0, -68.0))))
        // Stopped with no stop time to go by is not possible, but a stop is only taken once.
        val twice = Route.read(listOf(Route.startLine(t0), Route.stopLine(t0 + 1000), Route.stopLine(t0 + 9000)).joinToString("\n"))!!
        assertEquals(t0 + 1000, twice.endedAt)
        assertEquals(1000L, twice.activeMs)
    }

    @Test
    fun `a recording cut short is closed at the last thing written down`() {
        // The phone stopped the app a minute in. Found again an hour later, the file still says "recording".
        val cut = listOf(
            Route.startLine(t0),
            Route.fixLine(Fix(t0 + 30_000, 44.0, -68.0)),
            Route.fixLine(Fix(t0 + 60_000, 44.001, -68.0)),
            "p ${t0 + 61_000} 44.0", // the line being written when it stopped
        ).joinToString("\n")
        val found = Route.read(cut)!!
        assertEquals(RecordingState.RECORDING, found.state)
        // The cut line has a time that reads, so it counts as the last moment known; no later.
        assertEquals(t0 + 61_000, found.lastAt)
        // Read as it stands, an hour of nothing would be counted.
        assertEquals(3_600_000L, found.activeMsAt(t0 + 3_600_000))

        // What Recorder.load does: a pause at that moment on a line of its own, then (taken up again) a resume.
        val later = t0 + 3_600_000
        val closed = Route.read(cut + "\n" + Route.pauseLine(found.lastAt) + "\n")!!
        assertEquals(RecordingState.PAUSED, closed.state)
        assertEquals(61_000L, closed.activeMs)
        assertEquals(61_000L, closed.activeMsAt(later))
        val resumed = Route.read(
            cut + "\n" + Route.pauseLine(found.lastAt) + "\n" + Route.resumeLine(later) + "\n" + Route.fixLine(Fix(later + 1000, 44.2, -68.0)) + "\n",
        )!!
        assertEquals(RecordingState.RECORDING, resumed.state)
        assertEquals(2, resumed.segments.size)
        assertEquals(61_000L + 5000L, resumed.activeMsAt(later + 5000))
        // No line is drawn, and no distance counted, from where it stopped to where it was taken up again.
        assertEquals(111.2, resumed.distanceM, 1.0)

        // With nothing written but the start, it is closed at the start.
        assertEquals(t0, Route.read(Route.startLine(t0))!!.lastAt)
    }

    @Test
    fun `a pause the phone made is still known when the file is read again, until it is taken up or paused by hand`() {
        val begun = Route.startLine(t0) + "\n" + Route.fixLine(Fix(t0 + 1000, 44.0, -68.0)) + "\n"
        // The member's own pause is not one to carry on from by itself.
        assertFalse(Route.read(begun + Route.pauseLine(t0 + 5000) + "\n")!!.interrupted)

        val byPhone = begun + Route.autoPauseLine(t0 + 5000) + "\n"
        val paused = Route.read(byPhone)!!
        assertEquals(RecordingState.PAUSED, paused.state)
        assertEquals(5000L, paused.activeMs)
        assertTrue(paused.interrupted)

        // Paused by hand on top of it: it stays paused, and the time is not counted twice.
        val byHand = Route.read(byPhone + Route.pauseLine(t0 + 9000) + "\n")!!
        assertEquals(RecordingState.PAUSED, byHand.state)
        assertEquals(5000L, byHand.activeMs)
        assertFalse(byHand.interrupted)

        assertFalse(Route.read(byPhone + Route.resumeLine(t0 + 9000) + "\n")!!.interrupted)
        assertFalse(Route.read(byPhone + Route.stopLine(t0 + 9000) + "\n")!!.interrupted)
        // Taken up and cut short again: known again.
        assertTrue(Route.read(byPhone + Route.resumeLine(t0 + 9000) + "\n" + Route.autoPauseLine(t0 + 12_000) + "\n")!!.interrupted)
    }

    @Test
    fun `jumps that disagree with each other are never believed`() {
        val f = FixFilter()
        f.judge(Fix(t0, 44.0, -68.0, accuracy = 5f))
        // Far to the north, then far to the south, turn about: each one starts the count again.
        val verdicts = (1..8).map { f.judge(Fix(t0 + it * 2000L, if (it % 2 == 0) 43.0 else 45.0, -68.0, accuracy = 5f)) }
        assertTrue(verdicts.all { it == FixFilter.Verdict.JUMP })
        // And a fix back by the last kept one is kept as if they had never been.
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 20_000, 44.0002, -68.0, accuracy = 5f)))
    }

    @Test
    fun `taken up again, fixes are judged from where it left off`() {
        val f = FixFilter()
        f.resumeFrom(Fix(t0, 44.0, -68.0, accuracy = 5f))
        assertEquals(FixFilter.Verdict.OLD, f.judge(Fix(t0 - 1000, 44.001, -68.0, accuracy = 5f)))
        assertEquals(FixFilter.Verdict.STILL, f.judge(Fix(t0 + 2000, 44.00001, -68.0, accuracy = 5f)))
        assertEquals(FixFilter.Verdict.JUMP, f.judge(Fix(t0 + 4000, 44.5, -68.0, accuracy = 5f)))
        // After a pause there is nothing to judge from: the first fix is kept wherever it is.
        f.resumeFrom(null)
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 6000, 44.5, -68.0, accuracy = 5f)))
    }

    @Test
    fun `a fix that is nowhere is dropped, and one with no accuracy is taken on trust`() {
        val f = FixFilter()
        assertEquals(FixFilter.Verdict.INACCURATE, f.judge(Fix(t0, Double.NaN, -68.0)))
        assertEquals(FixFilter.Verdict.INACCURATE, f.judge(Fix(t0, 44.0, Double.POSITIVE_INFINITY)))
        assertEquals(FixFilter.Verdict.INACCURATE, f.judge(Fix(t0, 90.5, -68.0)))
        assertEquals(FixFilter.Verdict.INACCURATE, f.judge(Fix(t0, 44.0, -180.5)))
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0, 44.0, -68.0)))
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 5000, 44.0005, -68.0)))
        // Exactly at the limit is still good enough; just past it is not.
        assertEquals(FixFilter.Verdict.KEEP, f.judge(Fix(t0 + 10_000, 44.001, -68.0, accuracy = 30f)))
        assertEquals(FixFilter.Verdict.INACCURATE, f.judge(Fix(t0 + 15_000, 44.0015, -68.0, accuracy = 30.1f)))
    }
}
