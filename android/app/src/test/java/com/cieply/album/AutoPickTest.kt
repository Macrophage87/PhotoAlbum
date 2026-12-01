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
        // However the phone writes the folder's name.
        assertTrue(AutoPick.isCameraFolder("dcim/camera/"))
        assertTrue(AutoPick.isCameraFolder("/DCIM/Camera/"))
        assertTrue(AutoPick.isCameraFolder(" DCIM/Camera"))
        assertFalse(AutoPick.isCameraFolder("dcim/SCREENSHOTS/"))
        assertFalse(AutoPick.isCameraFolder("DCIM"))
        assertFalse(AutoPick.isCameraFolder(""))
    }

    @Test
    fun leavesOutOtherAppsFoldersUnderDcim() {
        assertTrue(AutoPick.isCameraFolder("DCIM/Camera/Burst/"))
        assertTrue(AutoPick.isCameraFolder("DCIM/100MEDIA/"))
        assertTrue(AutoPick.isCameraFolder("DCIM/101MSDCF/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/Facebook/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/Snapchat/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/Restored/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/CamScanner/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/"))
        assertFalse(AutoPick.isCameraFolder("DCIM/Camera/.hidden/"))
    }

    @Test
    fun theSameFileFoundTwiceInOneLookIsQueuedOnce() {
        val (fresh, next) = AutoPick.plan(AutoPick.start(1000), listOf(Found("a", 1100), Found("a", 1100), Found("b", 1050)), emptySet(), emptySet())
        assertEquals(listOf("b", "a"), fresh.map { it.key })
        assertEquals(setOf("a", "b"), next.handled.keys)
        // The same library entry under two keys (its size was read part way through a change) is one file too.
        val (one, _) = AutoPick.plan(AutoPick.start(1000), listOf(Found("a|1|1", 1100, "#7@1100"), Found("a|2|2", 1100, "#7@1100")), emptySet(), emptySet())
        assertEquals(1, one.size)
    }

    @Test
    fun aLookReachesBackExactlyADayAndNoFurther() {
        val (_, state) = AutoPick.plan(AutoPick.start(1000), listOf(Found("newest", 1000 + 3 * day)), emptySet(), emptySet())
        val edge = state.seen - day
        assertEquals(edge, state.lookFrom)
        val (fresh, next) = AutoPick.plan(state, listOf(Found("at", edge), Found("older", edge - 1)), emptySet(), emptySet())
        assertEquals(listOf("at"), fresh.map { it.key })
        // What is remembered reaches back just as far.
        assertEquals(setOf("newest", "at"), next.handled.keys)
    }

    @Test
    fun aPhotoEditedOrFinishedLateIsNotQueuedAgain() {
        // Queued as the camera wrote it; then edited in place, which changes its size and its "changed" time but
        // not which entry of the library it is.
        val (first, state) = AutoPick.plan(AutoPick.start(1000), listOf(Found("IMG_1.jpg|500|1100", 1100, AutoPick.entryId(7, 1100))), emptySet(), emptySet())
        assertEquals(1, first.size)
        assertEquals(setOf("#7@1100"), state.handled.keys)
        val (again, after) = AutoPick.plan(state, listOf(Found("IMG_1.jpg|650|1900", 1100, AutoPick.entryId(7, 1100))), setOf("IMG_1.jpg|500|1100"), emptySet())
        assertTrue(again.isEmpty())
        assertEquals(state.handled, after.handled)
        // Another photo that happens to have the same name and size is still a different entry.
        val (other, _) = AutoPick.plan(state, listOf(Found("IMG_1.jpg|500|1100", 1200, AutoPick.entryId(8, 1200))), emptySet(), emptySet())
        assertEquals(1, other.size)
    }

    @Test
    fun whatAnOlderVersionRememberedStillCounts() {
        // Before, a file was remembered by its name, size and "changed" time.
        val old = AutoPick.read("{\"since\":1000,\"seen\":1100,\"handled\":{\"IMG_1.jpg|500|1100\":1100}}")!!
        val (fresh, next) = AutoPick.plan(
            old,
            listOf(Found("IMG_1.jpg|500|1100", 1100, AutoPick.entryId(7, 1100)), Found("IMG_2.jpg|600|1150", 1150, AutoPick.entryId(8, 1150))),
            emptySet(),
            emptySet(),
        )
        assertEquals(listOf("IMG_2.jpg|600|1150"), fresh.map { it.key })
        assertEquals(setOf("IMG_1.jpg|500|1100", "#8@1150"), next.handled.keys)
        assertEquals(next, AutoPick.read(AutoPick.write(next)))
    }

    @Test
    fun aFileStillBeingWrittenIsLeftForTheNextLook() {
        assertFalse(AutoPick.settled(1000, 1000))
        assertFalse(AutoPick.settled(1000, 1000 + AutoPick.QUIET_SECONDS - 1))
        assertTrue(AutoPick.settled(1000, 1000 + AutoPick.QUIET_SECONDS))
        // No "changed" time, or one in the future, is not waited for.
        assertTrue(AutoPick.settled(null, 1000))
        assertTrue(AutoPick.settled(5000, 1000))
    }

    @Test
    fun whatIsKeptThatWillNotReadDoesNotStopTheApp() {
        assertNull(AutoPick.read("{}"))
        assertNull(AutoPick.read(""))
        assertNull(AutoPick.read("[]"))
        assertNull(AutoPick.read("{\"since\":\"soon\",\"seen\":5}"))
        // No list of what was dealt with reads as none; one entry that is not a number is left out.
        assertEquals(AutoState(1, 2, emptyMap()), AutoPick.read("{\"since\":1,\"seen\":2}"))
        assertEquals(AutoState(1, 2, emptyMap()), AutoPick.read("{\"since\":1,\"seen\":2,\"handled\":[]}"))
        assertEquals(AutoState(1, 2, mapOf("good" to 9L)), AutoPick.read("{\"since\":1,\"seen\":2,\"handled\":{\"bad\":\"x\",\"good\":9}}"))
    }

    @Test
    fun whatTheMemberChoseByHandIsRememberedSoAnEditedCopyIsNotAddedAgain() {
        val state = AutoPick.start(1000)
        // One already in the album and one on the queue, both chosen by hand: neither is queued, and both are remembered.
        val (fresh, next) = AutoPick.plan(
            state,
            listOf(Found("a.jpg|10|1100", 1100, "#1@1100"), Found("b.jpg|10|1100", 1100, "#2@1100"), Found("c.jpg|10|1100", 1100, "#3@1100")),
            setOf("a.jpg|10|1100"),
            setOf("b.jpg|10|1100"),
        )
        assertEquals(listOf("#3@1100"), fresh.map { it.id })
        assertEquals(setOf("#1@1100", "#2@1100", "#3@1100"), next.handled.keys)
        // Edited afterwards they are other files to the queue, but the same photos: left alone.
        val (again, _) = AutoPick.plan(next, listOf(Found("a.jpg|12|1500", 1100, "#1@1100"), Found("b.jpg|12|1500", 1100, "#2@1100")), emptySet(), emptySet())
        assertTrue(again.isEmpty())
        // What was in the album from before it was switched on is out of reach, and not remembered.
        val (_, old) = AutoPick.plan(state, listOf(Found("old.jpg|10|900", 900, "#9@900")), setOf("old.jpg|10|900"), emptySet())
        assertTrue(old.handled.isEmpty())
    }
}
