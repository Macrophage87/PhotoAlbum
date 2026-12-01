package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LayoutsTest {
    @Test
    fun `the move button keeps saying what it does, and the step still to do is said in words`() {
        assertEquals("Put them there", moveLabel(busy = false, chosen = 0))
        assertEquals("Put 3 there", moveLabel(busy = false, chosen = 3))
        assertEquals("Putting them there…", moveLabel(busy = true, chosen = 3))
        assertEquals("First tap photos to choose them.", moveStep(0, whereChosen = true))
        assertEquals("Now tap the line above to say where the photo goes.", moveStep(1, whereChosen = false))
        assertEquals("Now tap the line above to say where the 3 go.", moveStep(3, whereChosen = false))
        assertNull(moveStep(3, whereChosen = true))
    }
}
