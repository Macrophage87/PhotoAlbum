package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AutoPickTest {
    private val day = AutoPick.SETTLE_SECONDS

    @Test
    fun queuesOnlyWhatIsNewSinceSwitchingOn() {
        val state = AutoPick.start(1000)
        val (fresh, next) = AutoPick.plan(state, listOf(Found("old", 999), Found("a", 1000), Found("b", 1200)), emptySet(), emptySet())
        assertEquals(listOf("a", "b"), fresh.map { it.key })
        assertEquals(1200, next.seen)
        assertEquals(setOf("a", "b"), next.handled.keys)
    }

    @Test
    fun neverQueuesWhatTheAlbumHasOrWhatIsAlreadyOnTheQueue() {
        val state = AutoPick.start(1000)
        val (fresh, _) = AutoPick.plan(state, listOf(Found("sent", 1100), Found("queued", 1100), Found("new", 1100)), setOf("sent"), setOf("queued"))
        assertEquals(listOf("new"), fresh.map { it.key })
    }

    @Test
    fun neverQueuesTheSameFileTwiceEvenAfterItsLineIsGone() {
        val (first, state) = AutoPick.plan(AutoPick.start(1000), listOf(Found("a", 1100)), emptySet(), emptySet())
        assertEquals(1, first.size)
        // The member cleared the line, or decided against a big video: it is not queued again.
        val (again, _) = AutoPick.plan(state, listOf(Found("a", 1100), Found("b", 1300)), emptySet(), emptySet())
        assertEquals(listOf("b"), again.map { it.key })
    }

    @Test
    fun aVideoFinishedLateIsStillFoundWithinADay() {
        val (_, state) = AutoPick.plan(AutoPick.start(1000), listOf(Found("photo", 1000 + 2 * day)), emptySet(), emptySet())
        assertEquals(1000 + day, state.lookFrom)
        val (fresh, _) = AutoPick.plan(state, listOf(Found("video", 1000 + day + 5)), emptySet(), emptySet())
        assertEquals(listOf("video"), fresh.map { it.key })
    }

    @Test
    fun forgetsWhatNoLookCanReachAgain() {
        val (_, a) = AutoPick.plan(AutoPick.start(1000), listOf(Found("early", 1100)), emptySet(), emptySet())
        val (_, b) = AutoPick.plan(a, listOf(Found("late", 1100 + 2 * day)), emptySet(), emptySet())
        assertEquals(setOf("late"), b.handled.keys)
        // And "early" is now older than any look reaches, so it is not queued again either.
        val (fresh, _) = AutoPick.plan(b, listOf(Found("early", 1100)), emptySet(), emptySet())
        assertTrue(fresh.isEmpty())
    }

    @Test
    fun keepsItsPlaceAcrossARestart() {
        val (_, state) = AutoPick.plan(AutoPick.start(1000), listOf(Found("a|1|2", 1100)), emptySet(), emptySet())
        assertEquals(state, AutoPick.read(AutoPick.write(state)))
        assertNull(AutoPick.read(null))
        assertNull(AutoPick.read("not json"))
    }

    @Test
    fun takesOnlyTheCamerasFolders() {
        assertTrue(AutoPick.isCameraFolder("DCIM/Camera/"))
        assertTrue(AutoPick.isCameraFolder("DCIM/100ANDRO/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/Screenshots/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/Screen recordings/"))
        assertFalse(AutoPick.isCameraFolder("Pictures/Screenshots/"))
        assertFalse(AutoPick.isCameraFolder("Pictures/WhatsApp/"))
        assertFalse(AutoPick.isCameraFolder("Download/"))
        assertFalse(AutoPick.isCameraFolder("Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/.Trash/"))
        assertFalse(AutoPick.isCameraFolder(null))
    }
}
