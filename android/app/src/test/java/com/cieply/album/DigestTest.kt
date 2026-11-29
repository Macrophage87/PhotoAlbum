package com.cieply.album

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DigestTest {
    @Test
    fun `the weekly email's switch is read from the album's answer`() {
        assertTrue(DigestJson.weeklyDigest("""{"weeklyDigest":true}"""))
        assertFalse(DigestJson.weeklyDigest("""{"weeklyDigest":false}"""))
        assertFalse(DigestJson.weeklyDigest("""{}"""))
    }

    @Test
    fun `turning it on asks with a true`() {
        assertEquals(true, JSONObject(DigestJson.request(true)).getBoolean("weeklyDigest"))
        assertEquals(false, JSONObject(DigestJson.request(false)).getBoolean("weeklyDigest"))
    }
}
