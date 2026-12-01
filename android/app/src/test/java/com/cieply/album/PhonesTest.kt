package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.json.JSONObject
import org.junit.Test
import java.time.ZoneId

class PhonesTest {
    private val body = """{"phones":[
        {"id":"abc","name":"Galaxy S24","createdAt":"2026-11-03T10:00:00.000Z","lastUsedAt":"2026-11-29T20:50:20.000Z","thisPhone":true},
        {"id":"def","name":"Pixel","createdAt":"2025-01-02T23:30:00.000Z","lastUsedAt":"bad","thisPhone":false}
    ]}"""

    @Test
    fun readsTheListOfPhones() {
        val phones = PhonesJson.phones(body)
        assertEquals(listOf("Galaxy S24", "Pixel"), phones.map { it.name })
        assertTrue(phones[0].thisPhone)
        assertFalse(phones[1].thisPhone)
    }

    @Test
    fun saysWhenEachWasSignedInAndLastUsed() {
        val phones = PhonesJson.phones(body)
        val utc = ZoneId.of("UTC")
        assertEquals("Signed in Tue, Nov 3, 2026 · last used Sun, Nov 29, 2026", PhonesJson.detail(phones[0], utc))
        assertEquals("Signed in Thu, Jan 2, 2025", PhonesJson.detail(phones[1], utc))
        assertEquals("Signed in Fri, Jan 3, 2025", PhonesJson.detail(phones[1], ZoneId.of("Europe/Warsaw")))
    }

    @Test
    fun readsTheAnswerToASignOut() {
        val mine = PhonesJson.after("""{"signedOut":true,"phones":[]}""")
        assertTrue(mine.signedOut)
        assertTrue(mine.phones.isEmpty())
        val other = PhonesJson.after(body)
        assertFalse(other.signedOut)
        assertEquals(2, other.phones.size)
        assertEquals("abc", JSONObject(PhonesJson.request("abc")).getString("id"))
    }
}
