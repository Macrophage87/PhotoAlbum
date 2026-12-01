package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WrongTripTest {
    @Test
    fun `the questions are read with the trip they look like, or none`() {
        val notes = WrongTripJson.notes(
            """{"notes":[{"key":"day:2025-08-03","text":"34 photos from August 3, 2025 look like they are from Italy 2025, not this trip.","likely":{"id":"t2","title":"Italy 2025"}},
               {"key":"day:2023-04-02","text":"9 photos may not belong on this trip.","likely":null}]}""",
        )
        assertEquals(listOf("day:2025-08-03", "day:2023-04-02"), notes.map { it.key })
        assertEquals("Italy 2025", notes[0].likelyTitle)
        assertEquals("t2", notes[0].likelyId)
        assertNull(notes[1].likelyId)
        assertTrue(WrongTripJson.notes("""{"notes":[]}""").isEmpty())
    }

    @Test
    fun `a move is said with what stayed, and carries its undo`() {
        val r = WrongTripJson.moved("""{"moved":2,"activities":0,"routes":0,"notes":["1 photo was added by somebody else."],"undo":"tok","to":{"slug":"italy","title":"Italy 2025"}}""")
        assertEquals("Moved 2 photos to Italy 2025. 1 photo was added by somebody else.", r.text)
        assertEquals("tok", r.undo)
        assertEquals(WrongTripMoved("Moved 1 photo to photos without a trip.", null), WrongTripJson.moved("""{"moved":1,"notes":[],"undo":null,"to":null}"""))
        // Activities and routes that went are named, so a move of only those is not "Moved 0 photos".
        assertEquals("Moved 1 activity and 2 routes to Italy 2025.", WrongTripJson.moved("""{"moved":0,"activities":1,"routes":2,"notes":[],"undo":"t","to":{"slug":"italy","title":"Italy 2025"}}""").text)
        assertEquals("Moved 4 photos, 2 activities and 1 route to Italy 2025.", WrongTripJson.moved("""{"moved":4,"activities":2,"routes":1,"notes":[],"undo":"t","to":{"slug":"italy","title":"Italy 2025"}}""").text)
        assertEquals("Nothing was moved.", WrongTripJson.moved("""{"moved":0,"notes":[],"undo":null,"to":null}""").text)
        assertEquals(3, WrongTripJson.back("""{"back":3}"""))
        assertEquals(listOf("Move 3 photos to Italy 2025?"), WrongTripJson.lines("""{"lines":["Move 3 photos to Italy 2025?"]}"""))
    }

    @Test
    fun `requests say which trip, or none`() {
        val move = JSONObject(WrongTripJson.request("move", "scotland", "day:2025-08-03", null))
        assertEquals("move", move.getString("action"))
        assertTrue(move.isNull("tripId"))
        assertEquals("t2", JSONObject(WrongTripJson.request("preview", "scotland", "day:2025-08-03", "t2")).getString("tripId"))
        assertEquals("keep", JSONObject(WrongTripJson.keepRequest("scotland", "day:2025-08-03")).getString("action"))
        assertEquals("tok", JSONObject(WrongTripJson.undoRequest("tok")).getString("undo"))
    }
}
