package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NavigationTest {
    private val cape = Show("trip", "cape-cod", "Cape Cod", "Aug 2026", 120, id = "t1", cover = null, description = "Sun", startDate = "2026-08-01", endDate = "2026-08-09", timezone = "America/New_York")

    private fun again(screen: Screen): Screen? = ScreenWords.write(screen)?.let { ScreenWords.read(it) }

    @Test
    fun theScreenTheMemberWasOnComesBack() {
        for (screen in listOf(Screen.Home, Screen.Menu, Screen.Browse, Screen.People, Screen.More, Screen.Help, Screen.Shows, Screen.Phones)) {
            assertEquals(screen, again(screen))
        }
        assertEquals(Screen.Explore(ExploreKind.SEARCH, "beach"), again(Screen.Explore(ExploreKind.SEARCH, "beach")))
        assertEquals(Screen.Place(cape), again(Screen.Place(cape)))
        assertEquals(Screen.Remote(cape, Screen.Place(cape)), again(Screen.Remote(cape, Screen.Place(cape))))
        assertEquals(Screen.OnMap(MapOf("trip", "cape-cod", "Cape Cod"), Screen.Place(cape)), again(Screen.OnMap(MapOf("trip", "cape-cod", "Cape Cod"), Screen.Place(cape))))
    }

    @Test
    fun aVideoForYouTubeIsStillThereAfterTheYouTubeApp() {
        val youTube = Screen.YouTube("item-7", Screen.Queue(Screen.Place(cape)))
        assertEquals(youTube, again(youTube))
        assertEquals(Screen.Pick(back = Screen.Browse), again(Screen.Pick(back = Screen.Browse)))
    }

    @Test
    fun whatAnotherAppHandedOverIsNotKept() {
        assertNull(ScreenWords.write(Screen.Setup))
        assertNull(ScreenWords.write(Screen.Incoming(emptyList())))
        assertNull(ScreenWords.write(Screen.SharedTracks(emptyList())))
        assertNull(ScreenWords.read(listOf("Nonsense")))
        assertNull(ScreenWords.read(listOf("Place", "trip")))
    }

    @Test
    fun aPlaceHasOneNameHoweverItWasReached() {
        assertEquals(keyOf(Screen.Place(cape)), keyOf(Screen.Place(cape.copy(cover = "/new-cover.jpg"))))
        assertEquals("Browse", keyOf(Screen.Browse))
        assertFalse(keyOf(Screen.Explore(ExploreKind.TIMELINE)) == keyOf(Screen.Explore(ExploreKind.SEARCH)))
    }

    @Test
    fun aFilterIsSavedAndReadBack() {
        val saver = BrowseFilterSaver
        val filter = BrowseFilter("beach", setOf("p2", "p1"), 2024, "video", "u1")
        val saved = with(saver) { androidx.compose.runtime.saveable.SaverScope { true }.save(filter) }
        assertEquals(filter, saver.restore(saved!!))
        val plain = BrowseFilter()
        assertEquals(plain, saver.restore(with(saver) { androidx.compose.runtime.saveable.SaverScope { true }.save(plain) }!!))
    }

    @Test
    fun aListIsKeptOnlyForAWhile() {
        val one = listOf(AlbumItem("p1", "/t/p1", null, video = false, mine = false))
        val kept = ExploreKept(one, null, at = 1_000L)
        assertTrue(kept.fresh(now = 1_000L + 60_000L))
        assertFalse(kept.fresh(now = 1_000L + ExploreKept.KEPT_FOR_MS))
        assertFalse(ExploreKept(one, null, at = 0L).fresh(now = ExploreKept.KEPT_FOR_MS + 1))
        // An empty list ("No favorites yet") is never drawn from memory: it is the most likely to have changed.
        assertFalse(ExploreKept(emptyList(), null, at = 1_000L).fresh(now = 1_000L + 60_000L))
    }

    @Test
    fun fillingInDetailsReopensWhereTheMemberWas() {
        assertEquals(Screen.FillIn, ScreenWords.read(ScreenWords.write(Screen.FillIn)!!))
    }

    @Test
    fun aKeptListStartsAgainWhenTheAlbumsFirstPageHasChanged() {
        fun items(vararg ids: String) = ids.map { AlbumItem(it, "/t/$it", null, video = false, mine = false) }
        assertFalse(ExploreKept.changed(items("a", "b", "c", "d"), items("a", "b")))
        assertTrue(ExploreKept.changed(items("a", "b", "c"), items("n", "a")))
        assertTrue(ExploreKept.changed(items("a", "b", "c"), items("b", "c")))
        assertTrue(ExploreKept.changed(items("a"), emptyList()))
        assertTrue(ExploreKept.changed(items("a"), items("a", "b")))
    }

    @Test
    fun aHeartOrAMoveDropsTheKeptAlbumWidePagesOnly() {
        val one = listOf(AlbumItem("p1", "/t/p1", null, video = false, mine = false))
        val key = ExploreKept.key(ExploreKind.FAVOURITES, BrowseFilter(), true, false)
        Kept.put(key, ExploreKept(one, null))
        Kept.put("place:trip:italy", one)
        Kept.forgetPhotos()
        assertNull(Kept.get<ExploreKept>(key))
        assertEquals(one, Kept.get<List<AlbumItem>>("place:trip:italy"))
        Kept.clear()
    }

    @Test
    fun aRoundOfSigningInKeepsItsSecret() {
        val pending = TokenStore.Pending("https://album.example.com", "v", askedAt = 1_000L)
        assertTrue(TokenStore.reusable(pending, "https://album.example.com", 1_000L + 5 * 60_000L))
        assertFalse(TokenStore.reusable(pending, "https://other.example.com", 1_000L + 5 * 60_000L))
        assertFalse(TokenStore.reusable(pending, "https://album.example.com", 1_000L + TokenStore.PENDING_KEPT_MS))
        assertFalse(TokenStore.reusable(pending.copy(askedAt = 0L), "https://album.example.com", 1_000L))
    }
}
