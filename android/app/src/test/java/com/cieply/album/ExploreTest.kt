package com.cieply.album

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ExploreTest {
    private fun item(id: String, day: String?) = AlbumItem(id, "/t/$id", day, video = false, mine = false)

    @Test
    fun `a filter goes into the address as the website reads it`() {
        assertEquals("", Exploring.query(BrowseFilter()))
        assertEquals(
            "q=low+tide&person=a&person=b&year=2024&kind=VIDEO&uploader=u1&order=oldest",
            Exploring.query(BrowseFilter(words = " low tide ", people = setOf("b", "a"), year = 2024, kind = "VIDEO", uploader = "u1"), "order" to "oldest", "from" to null),
        )
        assertEquals("cursor=abc%3D", Exploring.query(BrowseFilter(), "cursor" to "abc="))
    }

    @Test
    fun `a filter is active once anything is asked`() {
        assertFalse(BrowseFilter().active)
        assertFalse(BrowseFilter(words = "  ").active)
        assertTrue(BrowseFilter(year = 2020).active)
        assertTrue(BrowseFilter(people = setOf("p")).active)
    }

    @Test
    fun `items are cut by day, month or year, with the undated last`() {
        val items = listOf(item("a", "2025-08-12"), item("x", null), item("b", "2025-08-12"), item("c", "2025-07-01"), item("d", "2024-12-31"))
        assertEquals(listOf("2025-08-12", "2025-07-01", "2024-12-31", ""), Exploring.groups(items, Grouping.DAY, byDate = false).map { it.first })
        assertEquals(listOf("a", "b"), Exploring.groups(items, Grouping.DAY, byDate = false)[0].second.map { it.id })
        assertEquals(listOf("2025-08", "2025-07", "2024-12", ""), Exploring.groups(items, Grouping.MONTH, byDate = false).map { it.first })
        assertEquals(listOf("2025", "2024", ""), Exploring.groups(items, Grouping.YEAR, byDate = false).map { it.first })
        assertEquals(listOf("" to items), Exploring.groups(items, Grouping.IN_ORDER, byDate = true))
        assertEquals(emptyList<Pair<String, List<AlbumItem>>>(), Exploring.groups(emptyList(), Grouping.DAY, byDate = false))
    }

    @Test
    fun `a ranked list is put in date order before it is cut by day`() {
        val items = listOf(item("old", "2020-01-01"), item("new", "2025-01-01"), item("old2", "2020-01-01"))
        assertEquals(listOf("2025-01-01", "2020-01-01"), Exploring.groups(items, Grouping.DAY, byDate = true).map { it.first })
        assertEquals(listOf("old", "old2"), Exploring.groups(items, Grouping.DAY, byDate = true)[1].second.map { it.id })
    }

    @Test
    fun `each part is headed plainly`() {
        assertEquals("August 2025", Exploring.groupLabel("2025-08", Grouping.MONTH))
        assertEquals("2025", Exploring.groupLabel("2025", Grouping.YEAR))
        assertEquals("Tue, Aug 12, 2025", Exploring.groupLabel("2025-08-12", Grouping.DAY))
        assertEquals("No date", Exploring.groupLabel("", Grouping.DAY))
    }

    @Test
    fun `the filters offered are read, pets apart`() {
        val c = Exploring.choices(
            """{"people":[{"id":"p1","name":"Ada","kind":"HUMAN"},{"id":"p2","name":"Biscuit","kind":"PET"}],
               "uploaders":[{"id":"u1","name":"Pat"}],"years":[2025,2023]}""",
        )
        assertEquals(listOf(Who("p1", "Ada", false), Who("p2", "Biscuit", true)), c.people)
        assertEquals(listOf(Choice("u1", "Pat")), c.uploaders)
        assertEquals(listOf(2025, 2023), c.years)
        assertEquals(FilterChoices(emptyList(), emptyList(), emptyList()), Exploring.choices("{}"))
    }

    @Test
    fun `what is asked is said in words`() {
        val c = FilterChoices(listOf(Who("p1", "Ada", false), Who("p2", "Ben", false)), listOf(Choice("u1", "Pat")), listOf(2024))
        assertEquals("", Exploring.filterLine(BrowseFilter(words = "tide"), c))
        assertEquals("Showing photos and videos with Ada and Ben, from 2024.", Exploring.filterLine(BrowseFilter(people = setOf("p2", "p1"), year = 2024), c))
        assertEquals("Showing videos added by Pat.", Exploring.filterLine(BrowseFilter(kind = "VIDEO", uploader = "u1"), c))
    }

    @Test
    fun `an album-wide page is read as album items`() {
        val page = AlbumJson.items(
            """{"items":[{"id":"p1","kind":"PHOTO","day":"2024-08-11","thumb":"/api/photos/p1/thumb","medium":"/api/photos/p1/medium","caption":"Low tide","page":"/photos/p1","send":null,"video":null,"youtubeId":null,"snippet":"Low [[tide]]"}],"total":1,"next":100}""",
        )
        assertEquals(listOf("p1"), page.items.map { it.id })
        assertEquals("2024-08-11", page.items[0].day)
        assertEquals("100", page.next)
    }
}
