package com.cieply.album

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class TrackFilesTest {
    // ---- A small FIT file, written the way a watch writes one ----

    private class FitWriter(val bigEndian: Boolean = false) {
        val data = ByteArrayOutputStream()

        /** A definition: local type, global message, and (field, size, base type) for each field. */
        fun define(local: Int, global: Int, fields: List<Triple<Int, Int, Int>>, dev: List<Int> = emptyList()) {
            data.write(0x40 or (if (dev.isNotEmpty()) 0x20 else 0) or local)
            data.write(0)
            data.write(if (bigEndian) 1 else 0)
            if (bigEndian) { data.write(global shr 8); data.write(global and 0xFF) } else { data.write(global and 0xFF); data.write(global shr 8) }
            data.write(fields.size)
            for ((num, size, type) in fields) { data.write(num); data.write(size); data.write(type) }
            if (dev.isNotEmpty()) {
                data.write(dev.size)
                for ((i, size) in dev.withIndex()) { data.write(i); data.write(size); data.write(0) }
            }
        }

        fun message(header: Int, vararg bytes: Int) {
            data.write(header)
            for (b in bytes) data.write(b and 0xFF)
        }

        fun file(): ByteArray {
            val body = data.toByteArray()
            val out = ByteArray(14 + body.size + 2)
            out[0] = 14; out[1] = 0x20
            out[4] = (body.size and 0xFF).toByte(); out[5] = ((body.size shr 8) and 0xFF).toByte()
            ".FIT".toByteArray().copyInto(out, 8)
            body.copyInto(out, 14)
            val crc = Fit.crc(out, 0, 14 + body.size)
            out[14 + body.size] = (crc and 0xFF).toByte()
            out[15 + body.size] = (crc shr 8).toByte()
            return out
        }
    }

    // record: timestamp (uint32), lat (sint32), lon (sint32), heart_rate (uint8), cadence (uint8), power (uint16)
    private val recordFields = listOf(Triple(253, 4, 0x86), Triple(0, 4, 0x85), Triple(1, 4, 0x85), Triple(3, 1, 0x02), Triple(4, 1, 0x02), Triple(7, 2, 0x84))
    private val recordBytes = intArrayOf(1, 2, 3, 4, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x01, 120, 85, 0xC8, 0x00)

    private fun crcOk(file: ByteArray): Boolean {
        val end = file.size - 2
        val crc = Fit.crc(file, 0, end)
        return file[end] == (crc and 0xFF).toByte() && file[end + 1] == (crc shr 8).toByte()
    }

    @Test
    fun `heart rate, cadence and power are blanked in a FIT record, and the place and time are left`() {
        val w = FitWriter()
        w.define(0, 20, recordFields)
        w.message(0x00, *recordBytes)
        val before = w.file()
        val after = Fit.strip(before)
        val record = after.copyOfRange(14 + 1 + 5 + recordFields.size * 3 + 1, after.size - 2)
        // time and place, as they were
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x01), record.copyOfRange(0, 12))
        // heart rate and cadence 0xFF, power 0xFFFF: FIT's "no value"
        assertArrayEquals(byteArrayOf(-1, -1, -1, -1), record.copyOfRange(12, 16))
        assertTrue(crcOk(after))
        assertFalse(before.contentEquals(after))
        assertEquals(before.size, after.size)
    }

    @Test
    fun `a big-endian file, compressed timestamps and developer fields are followed`() {
        val w = FitWriter(bigEndian = true)
        // session: sport (enum, kept) and avg_heart_rate (uint8) and max power (uint16, big endian), with a developer field of 2 bytes
        w.define(1, 18, listOf(Triple(5, 1, 0x00), Triple(16, 1, 0x02), Triple(21, 2, 0x84)), dev = listOf(2))
        w.message(0x01, 2, 140, 0x01, 0x2C, 0xAB, 0xCD)
        w.define(0, 20, listOf(Triple(3, 1, 0x02), Triple(0, 4, 0x85)))
        // compressed timestamp header for local type 0
        w.message(0x80 or (0 shl 5) or 5, 99, 0, 0, 0, 7)
        val after = Fit.strip(w.file())
        val text = after.toList()
        // the session's sport stays 2 (cycling); heart rate and power are gone; the developer bytes are as they were
        val sessionAt = 14 + 1 + 5 + 9 + 1 + 3 + 1
        assertEquals(listOf<Byte>(2, -1, -1, -1, 0xAB.toByte(), 0xCD.toByte()), text.subList(sessionAt, sessionAt + 6))
        // the record's heart rate is gone and its latitude kept
        val recordAt = sessionAt + 6 + 1 + 5 + 6 + 1
        assertEquals(listOf<Byte>(-1, 0, 0, 0, 7), text.subList(recordAt, recordAt + 5))
        assertTrue(crcOk(after))
    }

    @Test
    fun `a signed field's no value is written the right way round`() {
        val le = ByteArray(2)
        Fit.fill(le, 0, 2, 0x83, bigEndian = false)
        assertArrayEquals(byteArrayOf(-1, 0x7F), le)
        val be = ByteArray(2)
        Fit.fill(be, 0, 2, 0x83, bigEndian = true)
        assertArrayEquals(byteArrayOf(0x7F, -1), be)
        val arr = ByteArray(4)
        Fit.fill(arr, 0, 4, 0x84, bigEndian = false)
        assertArrayEquals(byteArrayOf(-1, -1, -1, -1), arr)
    }

    @Test
    fun `a whole heart rate variability message is blanked`() {
        val w = FitWriter()
        w.define(2, 78, listOf(Triple(0, 4, 0x84)))
        w.message(0x02, 0x10, 0x03, 0x20, 0x03)
        val after = Fit.strip(w.file())
        assertArrayEquals(byteArrayOf(-1, -1, -1, -1), after.copyOfRange(after.size - 6, after.size - 2))
    }

    @Test
    fun `a damaged FIT file is refused rather than sent as it is`() {
        val w = FitWriter()
        w.define(0, 20, recordFields)
        w.message(0x00, *recordBytes)
        val file = w.file()
        try {
            Fit.strip(file.copyOf(file.size - 6))
            fail("a cut-off file should not be read")
        } catch (e: TrackFileException) {
            assertTrue(e.message!!.contains("not sent"))
        }
        try {
            // a data message for a local type never defined
            val bad = FitWriter().apply { message(0x03, 1, 2) }.file()
            Fit.strip(bad)
            fail("an undefined message should not be read")
        } catch (e: TrackFileException) {
            // as expected
        }
    }

    // ---- GPX and TCX ----

    private val gpx = """<?xml version="1.0"?><gpx xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>Ride</name><trkseg>
        <trkpt lat="44.3" lon="-68.2"><ele>12</ele><time>2025-08-11T10:00:00Z</time><extensions><power>210</power><gpxtpx:TrackPointExtension><gpxtpx:atemp>21</gpxtpx:atemp><gpxtpx:hr>142</gpxtpx:hr><gpxtpx:cad>88</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
        </trkseg></trk></gpx>"""

    @Test
    fun `heart rate, cadence and power come out of a GPX file, and nothing else does`() {
        val out = Gpx.strip(gpx)
        assertFalse(out.contains("hr>"))
        assertFalse(out.contains("cad>"))
        assertFalse(out.contains("power"))
        assertTrue(out.contains("<gpxtpx:atemp>21</gpxtpx:atemp>"))
        assertTrue(out.contains("<ele>12</ele><time>2025-08-11T10:00:00Z</time>"))
        assertTrue(out.contains("<name>Ride</name>"))
    }

    private val tcx = """<?xml version="1.0" encoding="UTF-8"?>
        <TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Id>2025-08-11T10:00:00Z</Id>
        <Lap StartTime="2025-08-11T10:00:00Z"><Track>
          <Trackpoint><Time>2025-08-11T10:00:00Z</Time><Position><LatitudeDegrees>44.3</LatitudeDegrees><LongitudeDegrees>-68.2</LongitudeDegrees></Position><AltitudeMeters>12.5</AltitudeMeters><HeartRateBpm><Value>140</Value></HeartRateBpm><Cadence>85</Cadence></Trackpoint>
          <Trackpoint><Time>2025-08-11T10:00:05Z</Time><HeartRateBpm><Value>141</Value></HeartRateBpm></Trackpoint>
          <Trackpoint><Time>2025-08-11T10:00:10Z</Time><Position><LatitudeDegrees>44.31</LatitudeDegrees><LongitudeDegrees>-68.21</LongitudeDegrees></Position></Trackpoint>
        </Track></Lap><Creator><Name>Edge 530</Name></Creator></Activity></Activities></TrainingCenterDatabase>"""

    @Test
    fun `a TCX file becomes GPX with its places and times, its sport, and no heart rate`() {
        val out = Tcx.toGpx(tcx, "Morning & ride", keepHealth = false)
        assertTrue(out.contains("<name>Morning &amp; ride</name><type>Biking</type>"))
        assertEquals(2, Regex("<trkpt ").findAll(out).count())
        assertTrue(out.contains("<trkpt lat=\"44.3\" lon=\"-68.2\"><ele>12.5</ele><time>2025-08-11T10:00:00Z</time></trkpt>"))
        assertFalse(out.contains("hr"))
        assertFalse(out.contains("Edge 530"))
    }

    @Test
    fun `a TCX file keeps heart rate and cadence when the member chose to send them`() {
        val out = Tcx.toGpx(tcx, "ride", keepHealth = true)
        assertTrue(out.contains("<gpxtpx:hr>140</gpxtpx:hr><gpxtpx:cad>85</gpxtpx:cad>"))
    }

    @Test
    fun `a TCX file with no places is refused`() {
        try {
            Tcx.toGpx("<TrainingCenterDatabase><Activities></Activities></TrainingCenterDatabase>", "x", false)
            fail("nothing to send")
        } catch (e: TrackFileException) {
            // as expected
        }
    }

    // ---- What a file is ----

    @Test
    fun `files are told apart by their contents, then their names, then their types`() {
        val fit = FitWriter().apply { define(0, 20, recordFields) }.file()
        assertEquals(TrackKind.FIT, TrackFiles.detect("ride.bin", "application/octet-stream", fit))
        assertEquals(TrackKind.GPX, TrackFiles.detect(null, null, "﻿  <?xml version=\"1.0\"?>\n<gpx version=\"1.1\">".toByteArray()))
        assertEquals(TrackKind.TCX, TrackFiles.detect("x", null, "<?xml version=\"1.0\"?><TrainingCenterDatabase xmlns=\"x\">".toByteArray()))
        assertEquals(TrackKind.FIT, TrackFiles.detect("Ride.FIT", "application/octet-stream", ByteArray(3)))
        assertEquals(TrackKind.TCX, TrackFiles.detect("ride.tcx", null, ByteArray(0)))
        assertEquals(TrackKind.GPX, TrackFiles.detect("ride", "application/gpx+xml", ByteArray(0)))
        assertEquals(TrackKind.TCX, TrackFiles.detect(null, "application/vnd.garmin.tcx+xml", ByteArray(0)))
        assertNull(TrackFiles.detect("holiday.jpg", "image/jpeg", byteArrayOf(-1, -40, -1)))
        assertNull(TrackFiles.detect("notes.xml", "text/xml", "<notes/>".toByteArray()))
    }

    @Test
    fun `the track inside Garmin's download is found`() {
        val fit = FitWriter().apply { define(0, 20, recordFields); message(0, *recordBytes) }.file()
        val zip = ByteArrayOutputStream().also { bytes ->
            ZipOutputStream(bytes).use { z ->
                z.putNextEntry(ZipEntry("readme.txt")); z.write("hello".toByteArray()); z.closeEntry()
                z.putNextEntry(ZipEntry("1234567_ACTIVITY.fit")); z.write(fit); z.closeEntry()
            }
        }.toByteArray()
        assertTrue(TrackFiles.isZip(zip))
        val (name, bytes) = TrackFiles.unzipTrack(zip)!!
        assertEquals("1234567_ACTIVITY.fit", name)
        assertArrayEquals(fit, bytes)
        assertFalse(TrackFiles.isZip(fit))
    }

    @Test
    fun `what is sent is named for its kind, stripped unless asked`() {
        val p = TrackFiles.prepare(TrackKind.GPX, "ride.GPX", gpx.toByteArray(), keepHealth = false)
        assertEquals("ride.gpx", p.fileName)
        assertEquals("gpx", p.hint)
        assertFalse(String(p.bytes).contains("hr>"))
        assertTrue(String(TrackFiles.prepare(TrackKind.GPX, "ride.gpx", gpx.toByteArray(), keepHealth = true).bytes).contains("<gpxtpx:hr>142"))
        val t = TrackFiles.prepare(TrackKind.TCX, "ride.tcx", tcx.toByteArray(), keepHealth = false)
        assertEquals("ride.gpx", t.fileName)
        assertEquals("gpx", t.hint)
        val fit = FitWriter().apply { define(0, 20, recordFields); message(0, *recordBytes) }.file()
        assertEquals("fit", TrackFiles.prepare(TrackKind.FIT, "1_ACTIVITY.fit", fit, keepHealth = false).hint)
        assertArrayEquals(fit, TrackFiles.prepare(TrackKind.FIT, "1_ACTIVITY.fit", fit, keepHealth = true).bytes)
    }

    // ---- Garmin's answers ----

    @Test
    fun `Garmin's token is read as plain text or as JSON`() {
        assertEquals("eyJabc.def.ghi", TrackFiles.garminToken("eyJabc.def.ghi\n"))
        assertEquals("eyJx", TrackFiles.garminToken("{\"access_token\":\"eyJx\",\"expires_in\":86400}"))
        assertEquals("eyJy", TrackFiles.garminToken("\"eyJy\""))
        try {
            TrackFiles.garminToken("<html>no</html> sorry")
            fail("not a token")
        } catch (e: TrackFileException) {
            // as expected
        }
    }

    @Test
    fun `Garmin's list of outings is read in either of its shapes`() {
        val list = TrackFiles.garminActivities(
            """[{"activityId":17000000001,"activityName":"Bar Harbor Cycling","startTimeLocal":"2025-08-12 09:15:02","activityType":{"typeKey":"road_biking"},"distance":37650.5,"duration":5400.0,"hasPolyline":true},
                {"activityId":17000000002,"activityName":null,"startTimeLocal":"2025-08-12 18:00:00","activityType":{"typeKey":"strength_training"},"distance":0.0,"hasPolyline":false},
                {"activityName":"no id","startTimeLocal":"2025-08-12 18:00:00"}]""",
        )
        assertEquals(2, list.size)
        val ride = list[0]
        assertEquals("17000000001", ride.id)
        assertEquals("Bar Harbor Cycling", ride.name)
        assertEquals("2025-08-12", ride.day)
        assertEquals("2025-08-12T09:15", ride.start)
        assertEquals("Road biking", ride.kind)
        assertEquals(37650.5, ride.distanceM!!, 0.01)
        assertEquals(true, ride.hasTrack)
        assertEquals("Strength training", list[1].name)

        val other = TrackFiles.garminActivities(
            """{"activities":[{"summaryId":"abc","activityType":"WALKING","startTimeInSeconds":1754990100,"startTimeOffsetInSeconds":-14400,"distanceInMeters":3200,"durationInSeconds":2400}]}""",
        )
        assertEquals(1, other.size)
        assertEquals("abc", other[0].id)
        assertEquals("2025-08-12T05:15", other[0].start)
        assertEquals("Walking", other[0].kind)
        assertNull(other[0].hasTrack)
    }

    @Test
    fun `the kept list reads back as it was`() {
        val a = GarminActivity("1", "Walk", "2025-08-12", "2025-08-12T09:15", "hiking", "Hiking", 1609.344, 600.0, true)
        assertEquals(listOf(a), TrackFiles.garminActivities(TrackFiles.saveActivities(listOf(a))))
        val b = a.copy(id = "2", distanceM = null, durationS = null, hasTrack = null)
        assertEquals(listOf(b), TrackFiles.garminActivities(TrackFiles.saveActivities(listOf(b))))
    }

    @Test
    fun `an outing already sent or set aside, or with no route, is not offered again`() {
        val a = GarminActivity("1", "Walk", "2025-08-12", "2025-08-12T09:15", "hiking", "Hiking", 1000.0, 600.0, true)
        val b = a.copy(id = "2", start = "2025-08-13T09:15", day = "2025-08-13")
        val indoor = a.copy(id = "3", hasTrack = false)
        val unknown = a.copy(id = "4", start = "2025-08-11T08:00", day = "2025-08-11", hasTrack = null)
        val offered = TrackFiles.toFile(listOf(a, b, indoor, unknown, b), setOf(TrackFiles.garminKey("1")))
        assertEquals(listOf("2", "4"), offered.map { it.id })
        assertEquals(TrackFiles.fileKey("same".toByteArray()), TrackFiles.fileKey("same".toByteArray()))
        assertFalse(TrackFiles.fileKey("same".toByteArray()) == TrackFiles.fileKey("other".toByteArray()))
        assertTrue(TrackFiles.fileKey(ByteArray(0)).startsWith("file:e3b0c442"))
    }

    @Test
    fun `the trip an outing's day falls on is suggested`() {
        val trips = listOf(Trip("t2", "Acadia", "2025-08-10", "2025-08-16"), Trip("t1", "Spring", "2025-04-01", "2025-04-05"), Trip("t0", "Undated", "", ""))
        assertEquals("t2", TrackFiles.tripFor(trips, "2025-08-16")?.id)
        assertEquals("t1", TrackFiles.tripFor(trips, "2025-04-01")?.id)
        assertNull(TrackFiles.tripFor(trips, "2025-05-01"))
    }

    @Test
    fun `an outing is described in a line, in miles as on the website`() {
        assertEquals("23.4 mi", TrackFiles.miles(37650.5))
        assertEquals("1.00 mi", TrackFiles.miles(1609.344))
        val a = GarminActivity("1", "Ride", "2025-08-12", "2025-08-12T09:15", "road_biking", "Road biking", 37650.5, 5400.0, true)
        assertEquals("Tuesday 12 August 2025 · 09:15 · Road biking · 23.4 mi", TrackFiles.line(a))
        assertEquals("Tuesday 12 August 2025 · 09:15 · Road biking", TrackFiles.line(a.copy(distanceM = 0.0)))
    }
    // ---- The album's answers ----

    @Test
    fun `the album's import is followed to its end`() {
        assertNull(TrackFiles.outcome(ImportState("active", null, null)))
        assertNull(TrackFiles.outcome(ImportState("created", null, null)))
        val done = TrackFiles.outcome(
            ImportState("completed", ImportSummary("fit", null, 602, listOf(ImportedTrack("Bar Harbor Cycling", "a", 600, 37650.5, true)), listOf("Second: fewer than two usable points")), null),
        )!!
        assertTrue(done.added)
        assertEquals("Added to the trip: Bar Harbor Cycling (23.4 mi). Second: fewer than two usable points", done.message)
        val copy = TrackFiles.outcome(ImportState("completed", ImportSummary("gpx", null, 2, emptyList(), listOf("Ride: already on this trip")), null))!!
        assertFalse(copy.added)
        assertTrue(copy.read)
        assertEquals("Ride: already on this trip", copy.message)
        val failed = TrackFiles.outcome(ImportState("failed", null, "Only the family member who made this, or an admin, can change it."))!!
        assertFalse(failed.added)
        assertFalse(failed.read)
        assertEquals("Only the family member who made this, or an admin, can change it.", failed.message)
        assertEquals("The import did not finish.", TrackFiles.outcome(ImportState("cancelled", null, null))!!.message)
    }
}
