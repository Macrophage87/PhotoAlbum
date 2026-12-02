package com.cieply.album.screens

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.printToString
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.cieply.album.AlbumApi
import com.cieply.album.FillInCandidate
import com.cieply.album.FillInContent
import com.cieply.album.FillInRules
import com.cieply.album.FillInTally
import com.cieply.album.FillStage
import com.cieply.album.MissingDetails
import com.cieply.album.PhoneShot
import com.cieply.album.AlbumAdmin
import com.cieply.album.Contact
import com.cieply.album.HelpScreen
import com.cieply.album.Kept
import com.cieply.album.AlbumItem
import com.cieply.album.AlbumTheme
import com.cieply.album.BrowseScreen
import com.cieply.album.CommentsDialog
import com.cieply.album.NewOutingDialog
import com.cieply.album.NewTripDialog
import com.cieply.album.OutingKind
import com.cieply.album.Trip
import com.cieply.album.ExploreKind
import com.cieply.album.ExploreScreen
import com.cieply.album.HomeScreen
import com.cieply.album.Limits
import com.cieply.album.Member
import com.cieply.album.MenuScreen
import com.cieply.album.Tab
import com.cieply.album.TabFrame
import com.cieply.album.MoreScreen
import com.cieply.album.PeopleScreen
import com.cieply.album.PlaceScreen
import com.cieply.album.RemoteScreen
import com.cieply.album.SetupScreen
import com.cieply.album.Show
import com.cieply.album.ShowPlayer
import com.cieply.album.ShowsScreen
import com.cieply.album.TvMapPanel
import com.cieply.album.TokenStore
import com.cieply.album.UpdateScreen
import com.cieply.album.Viewer
import com.github.takahirom.roborazzi.captureScreenRoboImage
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Draws the app's main screens to pictures, on the build machine, against a pretend album (FakeAlbum): what a change
 * to the app's looks is judged by, before and after. Run with `./gradlew testDebugUnitTest -Pscreenshots`; the
 * pictures land in app/build/screenshots, each with what a screen reader would be told beside it (the .txt).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h892dp-xhdpi")
class ScreenshotsTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private lateinit var album: FakeAlbum
    private lateinit var api: AlbumApi

    private val anna = Member("anna@example.com", "Anna", Limits(50_000_000, 200_000_000, 60, setOf("image/jpeg"), setOf("video/mp4")))
    private val capeCod = Show("trip", "cape-cod-2026", "Cape Cod, summer 2026", "Aug 8 – 21, 2026", 412, id = "t0", cover = "/pic/100/thumb.jpg", description = "Two weeks at the cottage in Wellfleet with everybody.", startDate = "2026-08-08", endDate = "2026-08-21", timezone = "America/New_York")

    @Before
    fun start() {
        album = FakeAlbum()
        api = AlbumApi(album.url, "pretend")
        AlbumApi.current = "pretend"
        AlbumApi.signedOut.value = false
        // Lists kept from one screen for the next (Navigation.kt) are not carried from one test to the next.
        Kept.clear()
        // The app's spinners never stop turning, so the clock is moved by hand.
        rule.mainClock.autoAdvance = false
    }

    @After
    fun stop() {
        album.close()
    }

    /** The app as the phone shows it; `fontScale` is the "Font size" setting, 1 being the phone's usual. */
    private fun show(fontScale: Float = 1f, dark: Boolean = false, content: @Composable () -> Unit) {
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                AlbumTheme(dark = dark) { Surface(Modifier.fillMaxSize()) { content() } }
            }
        }
        settle()
    }

    /**
     * A dialog with a box to type in. On the build machine (not on a phone) Compose never reports such a window as
     * settled, whatever is in the box and whether or not it has the keyboard: a plain dialog holding a plain box does
     * the same. So the dialog is put up without waiting for that report, given time to draw, and photographed; what a
     * screen reader is told cannot be read here, because reading it waits for the same report.
     */
    private fun showDialog(fontScale: Float = 1f, content: @Composable () -> Unit) {
        neverSettles = true
        rule.runOnUiThread {
            rule.activity.setContent {
                val density = LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                    AlbumTheme(dark = false) { Surface(Modifier.fillMaxSize()) { content() } }
                }
            }
        }
        settle()
    }

    private var neverSettles = false

    /** Lets the pretend album answer and the screen draw what it said. */
    private fun settle() {
        repeat(40) {
            Thread.sleep(50)
            shadowOf(android.os.Looper.getMainLooper()).idle()
            rule.mainClock.advanceTimeBy(100)
        }
    }

    private fun tap(text: String) {
        rule.onAllNodesWithText(text, substring = true).onFirst().performClick()
        settle()
    }

    /** Writes the screen as it now is: a .png, a smaller .jpg, and what a screen reader is told. */
    private fun capture(name: String) {
        val folder = File("build/screenshots").apply { mkdirs() }
        val png = File(folder, "$name.png")
        captureScreenRoboImage(png.path)
        BitmapFactory.decodeFile(png.path)?.let { bitmap ->
            File(folder, "$name.jpg").outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 80, it) }
        }
        val said = if (neverSettles) "(A dialog with a box to type in: what a screen reader is told cannot be read on the build machine.)" else {
            val roots = rule.onAllNodes(isRoot())
            (0 until roots.fetchSemanticsNodes().size).joinToString("\n----\n") { roots[it].printToString(maxDepth = Int.MAX_VALUE) }
        }
        File(folder, "$name.txt").writeText(said)
    }

    private val photos = (0 until 12).map { AlbumItem("ph-$it", "/pic/$it/thumb.jpg", "2026-08-1${it % 9}", false, true, medium = "/pic/$it/medium.jpg", caption = "Sunset from the dunes", place = "Wellfleet, Massachusetts", page = "/photos/ph-$it") }

    @Composable
    private fun Home() = HomeScreen(api, album.url, anna, onMember = {}, onUpload = {}, onQueue = {}, onSlideshow = {}, onBrowse = {}, onPeople = {}, onOpen = {}, frame = { TabFrame(Tab.HOME, {}, it) })

    @Composable
    private fun Photos() = ExploreScreen(api, album.url, ExploreKind.TIMELINE, onBack = {}, frame = { TabFrame(Tab.PHOTOS, {}, it) }, onMap = {})

    @Composable
    private fun Trips() = BrowseScreen(api, onOpen = {}, frame = { TabFrame(Tab.TRIPS, {}, it) })

    @Composable
    private fun More() = MenuScreen(waiting = null, onExplore = {}, onPeople = {}, onMap = {}, onUpload = {}, onQueue = {}, onRecord = {}, onOutings = {}, onSlideshow = {}, onSettings = {}, frame = { TabFrame(Tab.MORE, {}, it) })

    private val capeCodTrip = com.cieply.album.Trip("t0", "Cape Cod, summer 2026", "2026-08-08", "2026-08-21", "America/New_York")

    /** "Show only some photos" from a trip's "Add from this phone": the trip's days offered and chosen. */
    @Test
    fun pickFilter() {
        show { com.cieply.album.PickFilterPage(api, com.cieply.album.PickFilters.tripDays(capeCodTrip)!!, capeCodTrip, onApply = {}, onBack = {}) }
        capture("pick-filter")
    }

    /** The same with a place looked up and chosen, and the letters made large. */
    @Test
    fun pickFilterPlaceLargeText() {
        val near = com.cieply.album.NamedPlace("Wellfleet, Barnstable County, Massachusetts, United States", 41.9376, -70.0328)
        show(fontScale = 1.5f) { com.cieply.album.PickFilterPage(api, com.cieply.album.PickFilter(near = near, miles = 5), null, onApply = {}, onBack = {}) }
        capture("pick-filter-place-large-text")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun pickFilterTablet() {
        show { com.cieply.album.PickFilterPage(api, com.cieply.album.PickFilters.NONE, capeCodTrip, onApply = {}, onBack = {}) }
        rule.onAllNodes(androidx.compose.ui.test.hasSetTextAction()).onFirst().performTextInput("Wellfleet")
        settle()
        tap("Look it up")
        capture("tablet-pick-filter")
    }

    @Test
    fun home() {
        show { Home() }
        capture("home")
    }

    @Test
    fun homeLargeText() {
        show(fontScale = 1.5f) { Home() }
        capture("home-large-text")
    }

    @Test
    fun homeDark() {
        show(dark = true) { Home() }
        capture("home-dark")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun homeTablet() {
        show { Home() }
        capture("tablet-home")
    }

    @Test
    fun timeline() {
        show { Photos() }
        capture("timeline")
    }

    @Test
    fun timelineLargeText() {
        show(fontScale = 1.5f) { Photos() }
        capture("timeline-large-text")
    }

    @Test
    fun timelineDark() {
        show(dark = true) { Photos() }
        capture("timeline-dark")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun timelineTablet() {
        show { Photos() }
        capture("tablet-timeline")
    }

    @Test
    fun timelineFilters() {
        show { Photos() }
        tap("Filter")
        capture("timeline-filters")
    }

    @Test
    fun search() {
        show { ExploreScreen(api, album.url, ExploreKind.SEARCH, onBack = {}, words = "beach") }
        capture("search")
    }

    @Test
    fun favourites() {
        show { ExploreScreen(api, album.url, ExploreKind.FAVOURITES, onBack = {}) }
        capture("favourites")
    }

    @Test
    fun browse() {
        show { Trips() }
        capture("browse")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun browseTablet() {
        show { Trips() }
        capture("tablet-browse")
    }

    @Test
    fun more() {
        show { More() }
        capture("more")
    }

    @Test
    fun trip() {
        show { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        capture("trip")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun tripTablet() {
        show { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        capture("tablet-trip")
    }

    @Test
    fun tripDark() {
        show(dark = true) { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        capture("trip-dark")
    }

    @Test
    fun tripHugeText() {
        show(fontScale = 2f) { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        capture("trip-huge-text")
    }

    @Test
    fun timelineHugeText() {
        show(fontScale = 2f) { Photos() }
        capture("timeline-huge-text")
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-xhdpi")
    fun homeLandscape() {
        show { Home() }
        capture("landscape-home")
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-xhdpi")
    fun photoLandscape() {
        show { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        capture("landscape-photo")
    }

    @Test
    fun photo() {
        show { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        capture("photo")
    }

    @Test
    fun photoLargeText() {
        show(fontScale = 1.5f) { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        capture("photo-large-text")
    }

    @Test
    fun photoHugeText() {
        show(fontScale = 2f) { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        capture("photo-huge-text")
    }

    @Test
    fun photoBigger() {
        show { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        rule.onNodeWithContentDescription("Make the photo bigger").performClick()
        settle()
        capture("photo-bigger")
    }

    @Test
    fun photoFullScreen() {
        show { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        rule.onNodeWithContentDescription("Full screen", substring = true).performClick()
        settle()
        capture("photo-full-screen")
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-xhdpi")
    fun photoLandscapeFullScreen() {
        show { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        rule.onNodeWithContentDescription("Full screen", substring = true).performClick()
        settle()
        capture("landscape-photo-full-screen")
    }

    /** A photo the album will not give: what is said instead of a black page, with Try again. */
    @Test
    fun photoNotFetched() {
        val missing = photos.mapIndexed { i, p -> if (i == 3) p.copy(thumb = "/gone/3/thumb.jpg", medium = "/gone/3/medium.jpg") else p }
        show { Viewer(api, album.url, missing, 3, "Cape Cod, summer 2026", onClose = {}) }
        capture("photo-not-fetched")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun photoTablet() {
        show { Viewer(api, album.url, photos, 3, "Cape Cod, summer 2026", onClose = {}) }
        capture("tablet-photo")
    }

    @Test
    fun people() {
        show { PeopleScreen(api, album.url, onBack = {}) }
        capture("people")
    }

    @Test
    fun settings() {
        show { MoreScreen(api, onBack = {}, onSignOut = {}) }
        capture("settings")
    }

    @Test
    fun settingsDark() {
        show(dark = true) { MoreScreen(api, onBack = {}, onSignOut = {}) }
        capture("settings-dark")
    }

    @Test
    fun tvShows() {
        show { ShowsScreen(api, onBack = {}, onChoose = {}) }
        capture("tv-shows")
    }

    // The TV remote for a trip. With no Google Play services here it says this phone cannot cast; the rest of it
    // (the photo up next, the three buttons, the settings, the days and the photos) is what a phone with them shows.
    @Test
    fun remote() {
        show { RemoteScreen(api, album.url, capeCod, onBack = {}) }
        capture("tv-remote")
    }

    @Test
    fun remoteLargeText() {
        show(fontScale = 1.5f) { RemoteScreen(api, album.url, capeCod, onBack = {}) }
        capture("tv-remote-large-text")
    }

    @Test
    fun remoteHugeText() {
        show(fontScale = 2f) { RemoteScreen(api, album.url, capeCod, onBack = {}) }
        capture("tv-remote-huge-text")
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp-xhdpi")
    fun remoteSmallPhone() {
        show { RemoteScreen(api, album.url, capeCod, onBack = {}) }
        capture("tv-remote-small-phone")
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-xhdpi")
    fun remoteLandscape() {
        show { RemoteScreen(api, album.url, capeCod, onBack = {}) }
        capture("landscape-tv-remote")
    }

    // What a map screen shows above the map while a TV is connected that can show maps, in each of its four states.
    @Test
    fun tvMapPanel() {
        show { TvMapStates() }
        capture("tv-map-panel")
    }

    @Test
    fun tvMapPanelLargeText() {
        show(fontScale = 2f) { TvMapStates() }
        capture("tv-map-panel-huge-text")
    }

    @Composable
    private fun TvMapStates() {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(24.dp)) {
            for (state in ShowPlayer.TvMap.entries) TvMapPanel("Living Room TV", state, onShow = {}, onBack = {})
        }
    }

    @Test
    fun updateTheApp() {
        show { UpdateScreen() }
        capture("update-the-app")
    }

    private val fillInFound = FillStage.Found(
        listOf(
            FillInCandidate(MissingDetails("p1", 4032, 3024, "PXL_20250812_133000.jpg", 2_000_000, true, true, null), PhoneShot("content://media/1", "PXL_20250812_133000.jpg", 4032, 3024, 3_100_000, null), true),
            FillInCandidate(MissingDetails("p2", 4032, 3024, "image.jpg", 1_500_000, true, true, null), PhoneShot("content://media/2", "PXL_20250813_101500.jpg", 3024, 4032, 2_900_000, null), false),
        ),
        missing = 23,
    )

    @Test
    fun fillInMissingDetails() {
        show { FillInContent(fillInFound, notice = null, wifiOnly = true, placesAllowed = true, onBack = {}, onLook = {}, onSend = {}, onStop = {}) }
        capture("fill-in-found")
    }

    @Test
    fun fillInSending() {
        show { FillInContent(FillStage.Sending(9, 14, FillInTally(filled = 6, filledBoth = 6, notSame = 2)), notice = null, wifiOnly = true, placesAllowed = true, onBack = {}, onLook = {}, onSend = {}, onStop = {}) }
        capture("fill-in-sending")
    }

    @Test
    fun fillInDone() {
        show { FillInContent(FillStage.Done(FillInRules.report(FillInTally(filled = 14, filledBoth = 14, notSame = 3), stopped = false)), notice = null, wifiOnly = true, placesAllowed = true, onBack = {}, onLook = {}, onSend = {}, onStop = {}) }
        capture("fill-in-done")
    }

    @Test
    fun fillInLargeText() {
        show(fontScale = 2f) { FillInContent(fillInFound, notice = "This phone is set to add photos on Wi-Fi only. Connect to Wi-Fi, then try again.", wifiOnly = true, placesAllowed = false, onBack = {}, onLook = {}, onSend = {}, onStop = {}) }
        capture("fill-in-large-text")
    }

    @Test
    fun signIn() {

        show { SetupScreen(TokenStore(rule.activity), handedBack = null, onHandled = {}, onSignedIn = { _, _ -> }) }
        capture("sign-in")
    }

    // Large font and tablet cases for the screens the large-text and tablet fixes touched.

    private val capeCodTrip = Trip("t0", "Cape Cod, summer 2026", "2026-08-08", "2026-08-21", "America/New_York")
    private val nineKinds = listOf("WALK" to "Walk", "HIKE" to "Hike", "RIDE" to "Ride", "RUN" to "Run", "SWIM" to "Swim", "BOAT" to "Boat", "MEAL" to "Meal", "VISIT" to "Visit", "OTHER" to "Other").map { OutingKind(it.first, it.second) }

    @Test
    fun tripLargeText() {
        show(fontScale = 1.5f) { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        capture("trip-large-text")
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp-land-xhdpi")
    fun tripWideTablet() {
        show { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        capture("tablet-wide-trip")
    }

    @Test
    fun tripShare() {
        show { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        tap("Share")
        capture("trip-share")
    }

    @Test
    fun tripShareHugeText() {
        show(fontScale = 2f) { PlaceScreen(api, album.url, capeCod, onBack = {}, onTv = {}, onAdd = {}) }
        tap("Share")
        capture("trip-share-huge-text")
    }

    @Test
    fun newActivityHugeText() {
        showDialog(fontScale = 2f) { NewOutingDialog(api, capeCodTrip, nineKinds, null, onMade = {}, onClose = {}) }
        capture("new-activity-huge-text")
    }

    @Test
    fun newActivity() {
        showDialog { NewOutingDialog(api, capeCodTrip, nineKinds, null, onMade = {}, onClose = {}) }
        capture("new-activity")
    }

    @Test
    fun newTripHugeText() {
        showDialog(fontScale = 2f) { NewTripDialog(api, null, onMade = {}, onClose = {}) }
        capture("new-trip-huge-text")
    }

    @Test
    fun timelineLookingHugeText() {
        show(fontScale = 2f) { ExploreScreen(api, album.url, ExploreKind.TIMELINE, onBack = {}, words = "beach") }
        capture("timeline-looking-huge-text")
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp-land-xhdpi")
    fun timelineWideTablet() {
        show { Photos() }
        capture("tablet-wide-timeline")
    }

    @Test
    fun commentsLargeText() {
        show(fontScale = 1.5f) { CommentsDialog(api, photos[0], onClose = {}) }
        capture("comments-large-text")
    }

    @Test
    fun peopleLargeText() {
        show(fontScale = 1.5f) { PeopleScreen(api, album.url, onBack = {}) }
        capture("people-large-text")
    }

    @Test
    @Config(qualifiers = "w840dp-h1200dp-xhdpi")
    fun peopleTablet() {
        show { PeopleScreen(api, album.url, onBack = {}) }
        capture("tablet-people")
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp-land-xhdpi")
    fun browseWideTablet() {
        show { Trips() }
        capture("tablet-wide-browse")
    }

    @Test
    fun signInWaitingForTheEmail() {
        val store = TokenStore(rule.activity)
        store.savePending(TokenStore.Pending(album.url, "pretend-secret", System.currentTimeMillis()))
        try {
            show { SetupScreen(store, handedBack = null, onHandled = {}, onSignedIn = { _, _ -> }) }
            capture("sign-in-waiting")
        } finally {
            store.clearPending()
        }
    }

    @Test
    fun help() {
        AlbumAdmin.who.value = Contact("Stephen Smith", "stephen@example.com")
        try {
            show { HelpScreen(api, album.url, onBack = {}) }
            capture("help")
        } finally {
            AlbumAdmin.who.value = null
        }
    }

    @Test
    fun helpDarkAndLargeText() {
        show(fontScale = 1.6f, dark = true) { HelpScreen(api, album.url, onBack = {}) }
        capture("help-dark-large")
        AlbumAdmin.who.value = null
    }
}
