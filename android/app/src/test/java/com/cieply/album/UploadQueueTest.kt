package com.cieply.album

import org.junit.Assert.assertEquals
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
    fun `a file that keeps breaking off is counted, across a restart, until it is tried afresh`() {
        val file = File(folder.root, "queue.json")
        val queue = UploadQueue.on(file)
        queue.add(listOf(item(1), item(2)))
        val first = queue.claimNext()!!
        assertEquals(1, queue.stumbled(first.id))
        assertEquals(ItemState.WAITING, queue.state.value.items[0].state)
        queue.claimNext()
        assertEquals(2, queue.stumbled(first.id))
        val reopened = UploadQueue.on(file)
        reopened.claimNext()
        assertEquals(3, reopened.stumbled(first.id))
        // Set aside, the one behind it goes; tried again by the member, the count starts over.
        reopened.finish(first.id, ItemState.FAILED, "Broke off")
        assertEquals("id2", reopened.claimNext()!!.id)
        assertEquals(1, reopened.retryFailed())
        assertEquals(0, reopened.state.value.items[0].stumbles)
        assertEquals(0, reopened.stumbled("nobody"))
    }
}
