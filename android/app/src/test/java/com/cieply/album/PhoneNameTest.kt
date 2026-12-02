package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Test

class PhoneNameTest {
    @Test
    fun namesAPhoneByItsMakerAndTheNameItIsSoldUnder() {
        assertEquals("Samsung Galaxy A54 5G", PhoneName.of("samsung", "SM-A546B", "Galaxy A54 5G"))
        assertEquals("Google Pixel 8", PhoneName.of("Google", "Pixel 8", "Pixel 8"))
        assertEquals("Google Pixel 8", PhoneName.of("Google", "Pixel 8", null))
        assertEquals("Samsung SM-A546B", PhoneName.of("samsung", "SM-A546B", null))
        assertEquals("OnePlus 12", PhoneName.of("OnePlus", "OnePlus 12", ""))
    }

    @Test
    fun keepsANameTheMemberGaveThePhone() {
        assertEquals("Nana's phone (Samsung SM-A546B)", PhoneName.of("samsung", "SM-A546B", "Nana's phone"))
        assertEquals("Samsung tablet", PhoneName.of("samsung", "SM-X200", "Samsung tablet"))
    }

    @Test
    fun alwaysSaysSomething() {
        assertEquals("Phone", PhoneName.of(null, null, null))
        assertEquals(60, PhoneName.of("samsung", "SM-A546B", "x".repeat(200)).length)
    }
}
