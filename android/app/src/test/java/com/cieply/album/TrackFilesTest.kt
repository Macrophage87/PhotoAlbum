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
        // the session's sport stays 2 (cycling); heart rate and power are gone, and so are the developer bytes,
        // which could hold anything
        val sessionAt = 14 + 1 + 5 + 9 + 1 + 3 + 1
        assertEquals(listOf<Byte>(2, -1, -1, -1, -1, -1), text.subList(sessionAt, sessionAt + 6))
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

    /** The bytes of the one data message that ends a file made here, `size` bytes long. */
    private fun lastMessage(file: ByteArray, size: Int): List<Int> = file.copyOfRange(file.size - 2 - size, file.size - 2).map { it.toInt() and 0xFF }

    @Test
    fun `a session loses its times in zones, and keeps its temperature and moving time`() {
        val w = FitWriter()
        // session: avg_temperature (57, sint8), total_moving_time (59, uint32), avg_pos_vertical_speed (60, sint16),
        // time_in_hr_zone (65, two uint32), time_in_cadence_zone (67, uint32), time_in_power_zone (68, uint32),
        // avg_respiration_rate (147, uint8), min_heart_rate (64, uint8)
        w.define(0, 18, listOf(Triple(57, 1, 0x01), Triple(59, 4, 0x86), Triple(60, 2, 0x83), Triple(65, 8, 0x86), Triple(67, 4, 0x86), Triple(68, 4, 0x86), Triple(147, 1, 0x02), Triple(64, 1, 0x02)))
        w.message(0x00, 21, 1, 2, 3, 4, 5, 6, 9, 9, 9, 9, 8, 8, 8, 8, 7, 7, 7, 7, 6, 6, 6, 6, 14, 48)
        val after = Fit.strip(w.file())
        assertEquals(listOf(21, 1, 2, 3, 4, 5, 6) + List(18) { 0xFF }, lastMessage(after, 25))
        assertTrue(crcOk(after))
    }

    @Test
    fun `a lap loses its heart rate and its times in zones, by the lap's own numbers`() {
        val w = FitWriter()
        // lap: total_elapsed_time (7, uint32), avg_heart_rate (15), max_heart_rate (16), time_in_hr_zone (57, uint32),
        // time_in_power_zone (60, uint32), avg_temperature (50, sint8), total_moving_time (52, uint32)
        w.define(0, 19, listOf(Triple(7, 4, 0x86), Triple(15, 1, 0x02), Triple(16, 1, 0x02), Triple(57, 4, 0x86), Triple(60, 4, 0x86), Triple(50, 1, 0x01), Triple(52, 4, 0x86)))
        w.message(0x00, 1, 2, 3, 4, 140, 170, 9, 9, 9, 9, 8, 8, 8, 8, 21, 5, 6, 7, 8)
        val after = Fit.strip(w.file())
        assertEquals(listOf(1, 2, 3, 4) + List(10) { 0xFF } + listOf(21, 5, 6, 7, 8), lastMessage(after, 19))
        assertTrue(crcOk(after))
    }

    @Test
    fun `a message that is all health data is blanked but for its time and its index`() {
        val w = FitWriter()
        // time_in_zone (216): timestamp, message_index, time_in_hr_zone (2, uint32), resting_heart_rate (8, uint8)
        w.define(0, 216, listOf(Triple(253, 4, 0x86), Triple(254, 2, 0x84), Triple(2, 4, 0x86), Triple(8, 1, 0x02)))
        w.message(0x00, 1, 2, 3, 4, 5, 0, 9, 9, 9, 9, 52)
        val after = Fit.strip(w.file())
        assertEquals(listOf(1, 2, 3, 4, 5, 0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF), lastMessage(after, 11))
        assertTrue(crcOk(after))
    }

    @Test
    fun `a developer field is blanked with its own type's no value when the file says its type`() {
        val w = FitWriter()
        // field_description: developer_data_index 0, field_definition_number 0, fit_base_type_id sint16 (0x83)
        w.define(1, 206, listOf(Triple(0, 1, 0x02), Triple(1, 1, 0x02), Triple(2, 1, 0x02)))
        w.message(0x01, 0, 0, 0x83)
        // record: latitude, and developer field 0 of developer 0, two bytes
        w.define(0, 20, listOf(Triple(0, 4, 0x85)), dev = listOf(2))
        w.message(0x00, 1, 2, 3, 4, 0x2C, 0x01)
        val after = Fit.strip(w.file())
        // the description is left alone; the place stays; the value becomes sint16's "no value", 0x7FFF
        assertEquals(listOf(1, 2, 3, 4, 0xFF, 0x7F), lastMessage(after, 6))
        assertTrue(after.toList().windowed(4).contains(listOf<Byte>(0x01, 0, 0, 0x83.toByte())))
        assertTrue(crcOk(after))
    }

    @Test
    fun `text and odd-sized fields are blanked too`() {
        val w = FitWriter()
        // user_profile (3): friendly_name (0, string of 4), weight (4, uint16 given 3 bytes, which no reader expects)
        w.define(0, 3, listOf(Triple(0, 4, 0x07), Triple(4, 3, 0x84)))
        w.message(0x00, 'T'.code, 'o'.code, 'm'.code, 0, 1, 2, 3)
        val after = Fit.strip(w.file())
        assertEquals(listOf(0, 0, 0, 0, 0xFF, 0xFF, 0xFF), lastMessage(after, 7))
    }

    @Test
    fun `files joined end to end are each stripped, and what follows them is left`() {
        val one = FitWriter().apply { define(0, 20, recordFields); message(0x00, *recordBytes) }.file()
        val junk = byteArrayOf(1, 2, 3)
        val after = Fit.strip(one + one + junk)
        assertEquals(one.size * 2 + 3, after.size)
        val first = after.copyOfRange(0, one.size)
        val second = after.copyOfRange(one.size, one.size * 2)
        assertArrayEquals(first, second)
        assertArrayEquals(Fit.strip(one), first)
        assertTrue(crcOk(first))
        assertArrayEquals(junk, after.copyOfRange(one.size * 2, after.size))
        // twelve or more bytes that are not a FIT file's are left as well
        val longJunk = ByteArray(20) { 7 }
        assertArrayEquals(longJunk, Fit.strip(one + longJunk).copyOfRange(one.size, one.size + 20))
    }

    @Test
    fun `an old file with a twelve-byte header is read`() {
        val modern = FitWriter().apply { define(0, 20, recordFields); message(0x00, *recordBytes) }.file()
        // the same file without the header's own checksum, as the first FIT devices wrote it
        val old = ByteArray(modern.size - 2)
        modern.copyInto(old, 0, 0, 12)
        modern.copyInto(old, 12, 14, modern.size)
        old[0] = 12
        val after = Fit.strip(old)
        assertEquals(List(4) { 0xFF }, lastMessage(after, 16).takeLast(4))
        assertEquals(listOf(1, 2, 3, 4), lastMessage(after, 16).take(4))
        assertTrue(crcOk(after))
    }

    @Test
    fun `a file whose header claims more than is there is refused, however much it claims`() {
        val file = FitWriter().apply { define(0, 20, recordFields); message(0x00, *recordBytes) }.file()
        for (claimed in listOf(byteArrayOf(-1, -1, -1, 0x7F), byteArrayOf(-1, -1, -1, -1), byteArrayOf(0x40, 0, 0, 0))) {
            val bad = file.copyOf()
            claimed.copyInto(bad, 4)
            try {
                Fit.strip(bad)
                fail("a file shorter than it says should not be read")
            } catch (e: TrackFileException) {
                assertTrue(e.message!!.contains("not sent"))
            }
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

    private fun point(extension: String) = "<gpx><trk><trkseg><trkpt lat=\"44.3\" lon=\"-68.2\"><ele>12</ele><time>2025-08-11T10:00:00Z</time><extensions>$extension</extensions></trkpt></trkseg></trk></gpx>"

    @Test
    fun `health values come out of a GPX file however the app that wrote it spelled them`() {
        val spelled = listOf(
            "<gpxpx:PowerExtension><gpxpx:PowerInWatts>777</gpxpx:PowerInWatts></gpxpx:PowerExtension>",
            "<gpxtpx:hr><![CDATA[777]]></gpxtpx:hr>",
            "<gpxtpx:hr><!-- c -->777</gpxtpx:hr>",
            "<gpxtpx:hr><!-- </gpxtpx:hr> -->777</gpxtpx:hr>",
            "<gpxdata:bikepower>777</gpxdata:bikepower>",
            "<gpxdata:cadence>777</gpxdata:cadence>",
            "<ns3:hr>777</ns3:hr>",
            "<HR>777</HR>",
            "<gpxtpx:Hr >777</gpxtpx:hr >",
            "<gpxtpx:hr unit=\"bpm\">777</gpxtpx:hr>",
            "<gpxtpx:hr>\n  777\n</gpxtpx:hr>",
            "<heartrate>777</heartrate><watts>777</watts><pwr>777</pwr>",
            "<power><value>777</value></power>",
        )
        for (one in spelled) {
            val out = Gpx.strip(point(one))
            assertFalse("left in: $one -> $out", out.contains("777"))
            assertTrue(out, out.contains("<ele>12</ele><time>2025-08-11T10:00:00Z</time><extensions>"))
            assertTrue(out, out.endsWith("</extensions></trkpt></trkseg></trk></gpx>"))
        }
        assertEquals(point("<a>1</a><b>2</b>"), Gpx.strip(point("<a>1</a><gpxtpx:hr/><gpxtpx:cad /><power unit=\"W\"/><b>2</b>")))
    }

    @Test
    fun `what only looks like a health value stays in a GPX file`() {
        for (kept in listOf(
            "<hr-zone>3</hr-zone>",
            "<hr-zone/>",
            "<gpxtpx:atemp>21</gpxtpx:atemp>",
            "<powerline>yes</powerline>",
            "<cadet>1</cadet>",
            "<shr>1</shr>",
            "<desc><![CDATA[Up the hill<hr>and down]]></desc>",
            "<!-- <hr> is not used here -->",
        )) {
            assertEquals(point(kept), Gpx.strip(point(kept)))
        }
        // a tag that is never closed is no element: it goes, and nothing after it is lost
        assertEquals(point("<b>2</b>"), Gpx.strip(point("<hr><b>2</b>")))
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
        assertFalse(String(t.bytes).contains("hr"))
        assertFalse(String(t.bytes).contains("cad"))
        assertFalse(String(t.bytes).contains(">140<"))
        assertTrue(String(t.bytes).contains("<trkpt lat=\"44.3\" lon=\"-68.2\"><ele>12.5</ele>"))
        assertTrue(String(TrackFiles.prepare(TrackKind.TCX, "ride.tcx", tcx.toByteArray(), keepHealth = true).bytes).contains("<gpxtpx:hr>140</gpxtpx:hr>"))
        val fit = FitWriter().apply { define(0, 20, recordFields); message(0, *recordBytes) }.file()
        val stripped = TrackFiles.prepare(TrackKind.FIT, "1_ACTIVITY.fit", fit, keepHealth = false)
        assertEquals("fit", stripped.hint)
        assertEquals("1_ACTIVITY.fit", stripped.fileName)
        assertEquals(fit.size, stripped.bytes.size)
        assertFalse(fit.contentEquals(stripped.bytes))
        // the time and the place as they were; heart rate, cadence and power FIT's "no value"; the checksum made again
        assertEquals(listOf(1, 2, 3, 4, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x01, 0xFF, 0xFF, 0xFF, 0xFF), lastMessage(stripped.bytes, 16))
        assertTrue(crcOk(stripped.bytes))
        assertArrayEquals(fit, TrackFiles.prepare(TrackKind.FIT, "1_ACTIVITY.fit", fit, keepHealth = true).bytes)
        // a file with no name of its own is given one
        assertEquals("route.fit", TrackFiles.prepare(TrackKind.FIT, ".fit", fit, keepHealth = true).fileName)
    }

    @Test
    fun `a file health data cannot be taken out of is not made ready at all`() {
        val fit = FitWriter().apply { define(0, 20, recordFields); message(0, *recordBytes) }.file()
        try {
            TrackFiles.prepare(TrackKind.FIT, "cut.fit", fit.copyOf(fit.size - 5), keepHealth = false)
            fail("a damaged file should not be sent with its heart rate in it")
        } catch (e: TrackFileException) {
            // as expected
        }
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
    fun `Garmin's list of activities is read in either of its shapes`() {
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
    fun `an activity already sent or set aside, or with no route, is not offered again`() {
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
    fun `the trip an activity's day falls on is suggested`() {
        val trips = listOf(Trip("t2", "Acadia", "2025-08-10", "2025-08-16"), Trip("t1", "Spring", "2025-04-01", "2025-04-05"), Trip("t0", "Undated", "", ""))
        assertEquals("t2", TrackFiles.tripFor(trips, "2025-08-16")?.id)
        assertEquals("t1", TrackFiles.tripFor(trips, "2025-04-01")?.id)
        assertNull(TrackFiles.tripFor(trips, "2025-05-01"))
    }

    @Test
    fun `an activity is described in a line, in miles as on the website`() {
        assertEquals("23.4 mi", TrackFiles.miles(37650.5))
        assertEquals("1.00 mi", TrackFiles.miles(1609.344))
        val a = GarminActivity("1", "Ride", "2025-08-12", "2025-08-12T09:15", "road_biking", "Road biking", 37650.5, 5400.0, true)
        assertEquals("Tue, Aug 12, 2025 · 9:15 AM · Road biking · 23.4 mi", TrackFiles.line(a))
        assertEquals("Tue, Aug 12, 2025 · 9:15 AM · Road biking", TrackFiles.line(a.copy(distanceM = 0.0)))
        assertEquals("Tue, Aug 12, 2025 · 3:04 PM · Road biking", TrackFiles.line(a.copy(start = "2025-08-12T15:04", distanceM = null)))
        assertEquals("Activity", TrackFiles.kindLabel(""))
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
        assertEquals("The album could not finish reading the file.", TrackFiles.outcome(ImportState("cancelled", null, null))!!.message)
        // finished without saying what it made: read, so not sent again
        val quiet = TrackFiles.outcome(ImportState("completed", null, null))!!
        assertTrue(quiet.read)
        assertEquals("The album has finished reading the file. Open the trip to see what was added.", quiet.message)
    }
}
