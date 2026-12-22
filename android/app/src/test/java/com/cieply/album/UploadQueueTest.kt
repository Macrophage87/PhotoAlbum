package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class UploadQueueTest {
    @get:Rule
    val folder = TemporaryFolder()

    private fun item(n: Int, state: ItemState = ItemState.WAITING) = QueueItem(
        id = "id$n",
        uri = "content://media/external/images/media/$n",
        video = false,
        name = "IMG_$n.jpg",
        key = Helpers.fileKey("IMG_$n.jpg", 1000L + n, 1700000000L + n),
        bytes = 1000L + n,
        lastModifiedMs = (1700000000L + n) * 1000,
        state = state,
    )

    @Test
    fun `the queue survives being written and read`() {
        val file = QueueFile(listOf(item(1), item(2, ItemState.FAILED).copy(message = "Too big", attempts = 2), item(3, ItemState.SENT).copy(photoId = "p3")), setOf("a|1|2"))
        assertEquals(file, QueueJson.read(QueueJson.write(file)))
    }

    @Test
    fun `one chosen from Google Photos is kept as such, with its note, and an older queue reads as not`() {
        val picked = item(1).copy(uri = "content://media/picker/0/com.android.providers.media.photopicker/media/1", picked = true, note = GOOGLE_PHOTOS_NO_PLACE)
        val read = QueueJson.read(QueueJson.write(QueueFile(listOf(picked, item(2)), emptySet())))
        assertTrue(read.items[0].picked)
        assertEquals(GOOGLE_PHOTOS_NO_PLACE, read.items[0].note)
        assertFalse(read.items[1].picked)
        val older = QueueJson.write(QueueFile(listOf(item(3)), emptySet())).replace(",\"picked\":false", "")
        assertFalse(older.contains("picked"))
        assertFalse(QueueJson.read(older).items.single().picked)
    }

    @Test
    fun `one that was mid-flight when the app stopped waits again`() {
        val read = QueueJson.read(QueueJson.write(QueueFile(listOf(item(1, ItemState.SENDING)), emptySet())))
        assertEquals(ItemState.WAITING, read.items.single().state)
    }

    @Test
    fun `a file that will not read is an empty queue`() {
        assertEquals(QueueFile(emptyList(), emptySet()), QueueJson.read("not json"))
        assertEquals(QueueFile(emptyList(), emptySet()), QueueJson.read(null))
    }

    @Test
    fun `files are sent in turn, remembered once the album has them, and kept across a restart`() {
        val file = File(folder.root, "queue.json")
        val queue = UploadQueue.on(file)
        assertEquals(2, queue.add(listOf(item(1), item(2))))
        // Chosen again while still waiting: not queued twice.
        assertEquals(0, queue.add(listOf(item(1).copy(id = "again"))))

        val first = queue.claimNext()!!
        assertEquals("id1", first.id)
        assertEquals(1, first.attempts)
        queue.finish(first.id, ItemState.SENT, photoId = "p1")
        val second = queue.claimNext()!!
        queue.finish(second.id, ItemState.FAILED, "The album does not take this kind of file.")
        assertNull(queue.claimNext())

        val reopened = UploadQueue.on(file).state.value
        assertEquals(listOf(ItemState.SENT, ItemState.FAILED), reopened.items.map { it.state })
        assertEquals("p1", reopened.items[0].photoId)
        assertEquals(setOf(item(1).key), reopened.sent)
    }

    @Test
    fun `a failure can be tried again, and what is done can be cleared without forgetting it`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1), item(2)))
        queue.finish(queue.claimNext()!!.id, ItemState.ALREADY, "Added by someone else in the family.", "p9")
        queue.finish(queue.claimNext()!!.id, ItemState.FAILED, "No")

        assertEquals(1, queue.retryFailed())
        assertEquals(2, queue.claimNext()!!.attempts)
        queue.releaseSending()
        queue.clearFinished()
        val now = queue.state.value
        assertEquals(listOf("id2"), now.items.map { it.id })
        assertEquals(ItemState.WAITING, now.items.single().state)
        assertTrue(item(1).key in now.sent)

        queue.clear()
        assertEquals(QueueFile(emptyList(), emptySet()), queue.state.value)
    }

    @Test
    fun `sending a failed file again replaces its old line`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1)))
        queue.finish(queue.claimNext()!!.id, ItemState.FAILED, "No")
        assertEquals(1, queue.add(listOf(item(1).copy(id = "second"))))
        assertEquals(listOf("second"), queue.state.value.items.map { it.id })
    }

    @Test
    fun `the trip chosen and the day taken are kept with each file`() {
        val chosen = item(1).copy(tripId = "t1", tripTitle = "Acadia", takenMs = 1754990000000)
        val file = QueueFile(listOf(chosen, item(2)), emptySet())
        val read = QueueJson.read(QueueJson.write(file))
        assertEquals(file, read)
        assertNull(read.items[1].tripId)
    }

    @Test
    fun `the activity and collection chosen are kept, and a queue written before there were any still reads`() {
        val chosen = item(1).copy(tripId = "t1", tripTitle = "Acadia", outingId = "a1", outingTitle = "Walk", collectionId = "c1", collectionTitle = "Best")
        val read = QueueJson.read(QueueJson.write(QueueFile(listOf(chosen), emptySet())))
        assertEquals(chosen, read.items[0])
        val old = QueueJson.read("""{"items":[{"id":"x","uri":"content://x","name":"a.jpg","key":"k","state":"WAITING","tripId":"t1","tripTitle":"Acadia"}],"sent":[]}""")
        assertEquals("t1", old.items[0].tripId)
        assertNull(old.items[0].outingId)
        assertNull(old.items[0].collectionId)
    }

    @Test
    fun `a video too big waits for its YouTube link, and counts as in the album once linked`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1), item(2)))
        val big = queue.claimNext()!!
        queue.finish(big.id, ItemState.TOO_BIG, "This video is 240 seconds long.")
        // Not sent, so not ticked in the library yet, and not swept away with what is done.
        assertTrue(item(1).key !in queue.state.value.sent)
        queue.clearFinished()
        assertEquals(ItemState.TOO_BIG, queue.state.value.items.first { it.id == big.id }.state)

        queue.finish(big.id, ItemState.LINKED, "Falls", "p7")
        val linked = queue.state.value
        assertTrue(item(1).key in linked.sent)
        assertEquals("p7", linked.items.first { it.id == big.id }.photoId)

        // One the member leaves out simply goes.
        val other = queue.claimNext()!!
        queue.finish(other.id, ItemState.TOO_BIG, "Too long")
        queue.remove(other.id)
        assertEquals(listOf(big.id), queue.state.value.items.map { it.id })
        assertTrue(item(2).key !in queue.state.value.sent)
    }

    @Test
    fun `what was found by itself is kept as such, and passed over while it waits for Wi-Fi`() {
        val file = File(folder.root, "queue.json")
        val queue = UploadQueue.on(file)
        queue.add(listOf(item(1).copy(auto = true), item(2), item(3).copy(auto = true)))
        assertEquals(listOf(true, false, true), UploadQueue.on(file).state.value.items.map { it.auto })
        // A queue written before there was such a thing reads as chosen by hand.
        assertEquals(false, QueueJson.read("""{"items":[{"id":"x","uri":"content://x","name":"a.jpg","key":"k","state":"WAITING"}],"sent":[]}""").items[0].auto)

        // Off Wi-Fi only the member's own goes.
        assertEquals("id2", queue.claimNext(includeAuto = false)!!.id)
        assertNull(queue.claimNext(includeAuto = false))
        // On Wi-Fi the rest go, in turn.
        assertEquals("id1", queue.claimNext(includeAuto = true)!!.id)
        assertEquals("id3", queue.claimNext()!!.id)
        assertNull(queue.claimNext())
    }

    @Test
    fun `what is held for Wi-Fi says so, and only that`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1).copy(auto = true), item(2), item(3).copy(auto = true), item(4).copy(auto = true)))
        queue.finish(queue.claimNext()!!.id, ItemState.FAILED, "No")
        assertEquals(2, queue.noteHeld("Waiting for Wi-Fi."))
        val now = queue.state.value.items.associate { it.id to it.message }
        assertEquals(mapOf("id1" to "No", "id2" to null, "id3" to "Waiting for Wi-Fi.", "id4" to "Waiting for Wi-Fi."), now)
        // Said again, nothing changes; and the note goes when the file is taken to be sent.
        assertEquals(2, queue.noteHeld("Waiting for Wi-Fi."))
        assertEquals("id2", queue.claimNext()!!.id)
        assertNull(queue.claimNext()!!.message)
        assertEquals(1, queue.noteHeld("Waiting for Wi-Fi."))
        // With none held there is nothing to say.
        val empty = UploadQueue.on(File(folder.root, "other.json"))
        empty.add(listOf(item(1)))
        assertEquals(0, empty.noteHeld("Waiting for Wi-Fi."))
        assertNull(empty.state.value.items.single().message)
    }

    @Test
    fun `one found by itself and then chosen by the member becomes the member's own`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1).copy(auto = true), item(2).copy(auto = true)))
        queue.noteHeld("Waiting for Wi-Fi.")
        // Chosen by hand, for a trip: it takes the place of the one that was waiting, and no longer waits for Wi-Fi.
        assertEquals(1, queue.add(listOf(item(1).copy(id = "mine", tripId = "t1", tripTitle = "Acadia"))))
        val now = queue.state.value.items
        assertEquals(listOf("id2", "mine"), now.map { it.id })
        val mine = now.first { it.id == "mine" }
        assertEquals(false, mine.auto)
        assertEquals("t1", mine.tripId)
        assertNull(mine.message)
        assertEquals("mine", queue.claimNext(includeAuto = false)!!.id)
        assertNull(queue.claimNext(includeAuto = false))

        // The other way about nothing changes: found by itself while the member's own is waiting, it is not added twice.
        val other = UploadQueue.on(File(folder.root, "other.json"))
        other.add(listOf(item(1)))
        assertEquals(0, other.add(listOf(item(1).copy(id = "found", auto = true))))
        assertEquals(false, other.state.value.items.single().auto)
        // Nor does one found by itself take over from one being sent.
        val sending = UploadQueue.on(File(folder.root, "sending.json"))
        sending.add(listOf(item(1).copy(auto = true)))
        sending.claimNext()
        assertEquals(0, sending.add(listOf(item(1).copy(id = "mine"))))
    }

    @Test
    fun `a file that keeps breaking off is counted, across a restart, and goes behind the others until it is tried afresh`() {
        val file = File(folder.root, "queue.json")
        val queue = UploadQueue.on(file)
        queue.add(listOf(item(1), item(2)))
        val first = queue.claimNext()!!
        assertEquals(1, queue.stumbled(first.id))
        // To the back: the one behind it goes next rather than waiting on its luck.
        assertEquals(listOf("id2", "id1"), queue.state.value.items.map { it.id })
        assertEquals(ItemState.WAITING, queue.state.value.items[1].state)
        assertEquals("id2", queue.claimNext()!!.id)
        assertEquals(2, queue.stumbled(first.id))
        val reopened = UploadQueue.on(file)
        assertEquals(3, reopened.stumbled(first.id))
        reopened.finish(first.id, ItemState.FAILED, "Broke off")
        // Tried again by the member, the count starts over.
        assertEquals(1, reopened.retryFailed())
        assertEquals(0, reopened.state.value.items.first { it.id == "id1" }.stumbles)
        assertEquals(0, reopened.stumbled("nobody"))
    }

    @Test
    fun `one Android stops part way goes to the back without counting against it, and says what helps after a few times`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1).copy(video = true), item(2), item(3)))
        val video = queue.claimNext()!!
        assertEquals(1, queue.cutOff(video.id))
        assertEquals(listOf("id2", "id3", "id1"), queue.state.value.items.map { it.id })
        assertEquals("id2", queue.claimNext()!!.id)
        assertNull(queue.state.value.items.first { it.id == "id1" }.note)
        queue.cutOff(video.id)
        assertEquals(UploadRules.CUTOFFS_BEFORE_NOTE, queue.cutOff(video.id))
        val after = queue.state.value.items.first { it.id == "id1" }
        assertEquals(ItemState.WAITING, after.state)
        assertEquals(0, after.stumbles)
        assertEquals(UploadRules.CUT_OFF_NOTE, after.note)
        // Once the album has it, the note that Android kept stopping it is over with; any other note stays.
        queue.finish(queue.claimNext()!!.id, ItemState.SENT, photoId = "p3")
        queue.finish(queue.claimNext()!!.id, ItemState.SENT, photoId = "p1")
        assertNull(queue.state.value.items.first { it.id == "id1" }.note)
    }

    @Test
    fun `a note other than being stopped part way stays once the file is in the album`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1).copy(tripId = "t1", tripTitle = "Italy")))
        val first = queue.claimNext()!!
        assertTrue(queue.refile(first.id, "trip-missing"))
        queue.finish(queue.claimNext()!!.id, ItemState.SENT, photoId = "p1")
        assertTrue(queue.state.value.items.single().note!!.contains("Italy"))
    }

    @Test
    fun `waiting lines can be stopped and failed ones cleared, but not one being sent`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1), item(2), item(3), item(4)))
        val sending = queue.claimNext()!!
        queue.finish(queue.claimNext()!!.id, ItemState.FAILED, "Wrong kind of file")
        assertEquals(0, queue.drop(setOf(sending.id)))
        assertEquals(1, queue.drop(setOf("id3")))
        assertEquals(1, queue.dropFailed())
        assertEquals(1, queue.dropWaiting())
        assertEquals(listOf(sending.id), queue.state.value.items.map { it.id })
    }

    @Test
    fun `a trip deleted meanwhile is taken off, once, and the file waits to go by its date`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1).copy(tripId = "t1", tripTitle = "Cornwall", outingId = "o1", outingTitle = "Walk", collectionId = "c1", collectionTitle = "Best")))
        val one = queue.claimNext()!!
        assertTrue(queue.refile(one.id, "trip-missing"))
        val after = queue.state.value.items.single()
        assertEquals(ItemState.WAITING, after.state)
        assertNull(after.tripId)
        assertNull(after.outingId)
        assertEquals("c1", after.collectionId)
        assertTrue(after.note!!.contains("Cornwall"))
        // Nothing left of that kind to take off: not tried the same way again.
        assertFalse(queue.refile(one.id, "trip-missing"))
        assertFalse(queue.refile(one.id, "something else"))
    }

    @Test
    fun `what the album says later is written on the lines, and the tick goes when it could not read one or it was taken out`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1), item(2), item(3), item(4)))
        for (n in 1..4) queue.finish(queue.claimNext()!!.id, ItemState.SENT, photoId = "p$n", albumStatus = "PENDING")
        assertEquals(4, queue.state.value.sent.size)
        queue.noteAlbum(
            mapOf(
                "p1" to AlbumState("p1", "READY", null, false, "Cornwall", "cornwall", "t1"),
                "p2" to AlbumState("p2", "FAILED", "Not an image", false, null, null),
                "p3" to AlbumState("p3", "READY", null, true, null, null),
                "p4" to AlbumState("p4", "PROCESSING", null, false, null, null),
            ),
            setOf("p1", "p2", "p3", "p4"),
        )
        val byId = queue.state.value.items.associateBy { it.photoId }
        assertTrue(byId["p1"]!!.settled)
        assertEquals("Cornwall", byId["p1"]!!.placedIn)
        assertEquals(ItemState.FAILED, byId["p2"]!!.state)
        assertTrue(byId["p2"]!!.message!!.contains("Not an image"))
        // Taken out of the album: forgotten, so it can be chosen again.
        assertNull(byId["p3"])
        assertFalse(byId["p4"]!!.settled)
        assertEquals(setOf(item(1).key, item(4).key), queue.state.value.sent)
        // Chosen again by the member, a file the album still has can be ticked off by hand too.
        queue.forgetSent(item(1).key)
        assertEquals(setOf(item(4).key), queue.state.value.sent)
        // The new fields are kept across a restart.
        assertEquals(queue.state.value, QueueJson.read(QueueJson.write(queue.state.value)))
    }

    @Test
    fun `a photo the album folded into the same picture it had stays in the album, under that photo, with its own words`() {
        val queue = UploadQueue.on(File(folder.root, "queue.json"))
        queue.add(listOf(item(1), item(2)))
        for (n in 1..2) queue.finish(queue.claimNext()!!.id, ItemState.SENT, photoId = "p$n", albumStatus = "PENDING")
        // While it is on its way and being read, nothing says it was matched.
        assertTrue(queue.state.value.items.all { it.merged == null })
        queue.noteAlbum(
            mapOf(
                "p1" to AlbumState("p1", "READY", null, false, null, null, mergedInto = "old", mergedDetails = listOf("date", "place", "original")),
                "p2" to AlbumState("p2", "READY", null, false, null, null, mergedInto = "old", mergedDetails = emptyList()),
            ),
            setOf("p1", "p2"),
        )
        val lines = queue.state.value.items.associateBy { it.name }
        val first = lines[item(1).name]!!
        assertEquals("old", first.photoId)
        assertEquals("Added its date and place.", first.merged)
        assertTrue(first.settled)
        assertEquals(ItemState.SENT, first.state)
        assertEquals("It already had its date and place.", lines[item(2).name]!!.merged)
        // The phone's own tick: both files are in the album, so neither is offered as new again.
        assertEquals(setOf(item(1).key, item(2).key), queue.state.value.sent)
        assertEquals(queue.state.value, QueueJson.read(QueueJson.write(queue.state.value)))
    }
}
