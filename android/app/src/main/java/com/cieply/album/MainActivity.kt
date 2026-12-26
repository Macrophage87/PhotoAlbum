package com.cieply.album

import androidx.compose.ui.semantics.paneTitle
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.util.Size
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items as listItems
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics

/** Where the app is. A handful of places, and no need of a navigation library. */
internal sealed interface Screen {
    data object Setup : Screen
    data object Home : Screen

    /** The bottom bar's "More": everything the app does that has no tab of its own, and the settings. */
    data object Menu : Screen
    /** Choosing from this phone what to send. `filing` is where it goes to begin with; `back` is where Back goes. */
    data class Pick(val filing: Filing = Filing(), val back: Screen = Home) : Screen
    /**
     * What is waiting to be added and how far each has got. `back` is where Back goes: the trip the photos were chosen
     * from, say. `filing` is where the last ones chosen were put, so that "Choose more" starts from the same place.
     */
    data class Queue(val back: Screen = Home, val filing: Filing = Filing()) : Screen

    /** The way round for one video too big for the album: put it on YouTube, paste its link. */
    data class YouTube(val itemId: String, val back: Screen = Queue()) : Screen

    /** The album's trips and collections, to look through. */
    data object Browse : Screen

    /** The album's people and pets, and the photos each is in. */
    data object People : Screen

    /** One trip or one collection, and its photos. */
    data class Place(val show: Show) : Screen

    /** A map of the whole album, a trip or a collection. `back` is where Back goes. */
    data class OnMap(val of: MapOf, val back: Screen = Home) : Screen

    /** What Android allows the app, sending on Wi-Fi, trying one file, and signing out. */
    data object More : Screen

    /** The phones signed in to the app as this member, to sign one out. */
    data object Phones : Screen

    /** Plain answers, who looks after the album, and the album's guide (Help.kt). */
    data object Help : Screen

    /** Trying one file, for whoever is checking the app (Testing.kt): one step back from Settings. */
    data object Testing : Screen

    /** Filling in the album's missing dates and places from this phone's own photos (FillIn.kt): one step back from More. */
    data object FillIn : Screen

    /** Choosing a trip or a collection to show on a television. */
    data object Shows : Screen

    /** The remote control for one slideshow on a television. */
    data class Remote(val show: Show, val from: Screen = Shows) : Screen
    data class Item(val uri: Uri, val origin: Origin) : Screen

    /** Photos or videos another app shared to this one, to send to the album. */
    data class Incoming(val uris: List<Uri>) : Screen

    /**
     * One of the ways through the whole album: the timeline (the bottom bar's "Photos"), search, favorites, photos
     * without a trip, on this day.
     */
    data class Explore(val kind: ExploreKind, val words: String = "") : Screen
    /** Recording an activity's route, and adding it to a trip. */
    data object Record : Screen

    /** Garmin activities waiting to be put on a trip (Garmin.kt). */
    data object Outings : Screen

    /** Route files (GPX, FIT, TCX) another app shared to this one, to add to a trip (Garmin.kt). */
    data class SharedTracks(val uris: List<Uri>) : Screen
}

class MainActivity : ComponentActivity() {
    /** The link the album's website handed back, until the sign-in screen has dealt with it. */
    private val handedBack = mutableStateOf<String?>(null)

    /** What another app shared to this one ("Add to the family album"), until it has been looked at. */
    private val shared = mutableStateOf<List<Uri>>(emptyList())

    private fun sharedIn(intent: Intent?): List<Uri> = when (intent?.action) {
        Intent.ACTION_SEND -> listOfNotNull(androidx.core.content.IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        Intent.ACTION_SEND_MULTIPLE -> androidx.core.content.IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
        else -> emptyList()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = TokenStore(applicationContext)
        // The album's pictures are kept in the app's cache between visits, as far as the album says they may be.
        AlbumApi.keepPicturesIn(cacheDir)
        if (savedInstanceState == null) {
            // Copies made for sending to another app last time are of no more use; nothing else would delete them.
            val app = applicationContext
            Thread { Outgoing.clear(app) }.start()
            handedBack.value = intent?.dataString
            shared.value = sharedIn(intent)
            RecordingService.opened(intent)
            ShowService.opened(intent)
            // A track file is not a photo to upload, nor a sign-in link: it opens its own screen.
            if (IncomingTracks.take(intent, this)) { shared.value = emptyList(); handedBack.value = null }
        }
        setContent {
            // The status bar's and navigation bar's icons follow the phone's dark mode, also when it is switched with
            // the app open (the activity is not started again for that: see configChanges in the manifest).
            val dark = isSystemInDarkTheme()
            DisposableEffect(dark) {
                val clear = android.graphics.Color.TRANSPARENT
                enableEdgeToEdge(
                    statusBarStyle = SystemBarStyle.auto(clear, clear) { dark },
                    navigationBarStyle = SystemBarStyle.auto(clear, clear) { dark },
                )
                onDispose { }
            }
            AlbumTheme(dark) {
                // The page's colour runs under the status bar and the navigation bar too; only what is on it is kept
                // clear of them.
                Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                        App(store, handedBack.value, onHandled = { handedBack.value = null }, shared.value, onShared = { shared.value = emptyList() })
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let { handedBack.value = it }
        sharedIn(intent).takeIf { it.isNotEmpty() }?.let { shared.value = it }
        RecordingService.opened(intent)
        ShowService.opened(intent)
        if (IncomingTracks.take(intent, this)) { shared.value = emptyList(); handedBack.value = null }
    }
}

@Composable
private fun App(store: TokenStore, handedBack: String?, onHandled: () -> Unit, shared: List<Uri>, onShared: () -> Unit) {
    val context = LocalContext.current
    var signIn by remember { mutableStateOf(store.read()) }
    var member by remember { mutableStateOf<Member?>(null) }
    // The website handing the member back to finish a sign-in this phone asked for: the sign-in screen deals with it,
    // also when the phone is signed in already (signing in again after the album signed it out, say).
    val finishing = remember(handedBack) { Helpers.codeFrom(handedBack) != null && store.pending() != null }
    // Where the member is, kept also when Android ends the app while they are in another one (Navigation.kt).
    var screen by rememberSaveable(stateSaver = ScreenSaver) { mutableStateOf<Screen>(if (signIn == null || finishing) Screen.Setup else Screen.Home) }
    LaunchedEffect(finishing) { if (finishing) screen = Screen.Setup }
    // The page of the bottom bar that was open last: Back from anything opened from it returns there.
    var hub by rememberSaveable(stateSaver = ScreenSaver) { mutableStateOf<Screen>(Screen.Home) }
    val go: (Tab) -> Unit = { tab ->
        val to = when (tab) {
            Tab.HOME -> Screen.Home
            Tab.PHOTOS -> Screen.Explore(ExploreKind.TIMELINE)
            Tab.TRIPS -> Screen.Browse
            Tab.MORE -> Screen.Menu
            // Adding is not a page of its own: it opens the phone's photos, and Back returns to where it was tapped.
            Tab.ADD -> null
        }
        if (to == null) screen = Screen.Pick(back = hub) else {
            hub = to
            screen = to
        }
    }
    // The album has stopped taking this phone's sign-in (AlbumApi says so on any 401). Said again after a restart
    // from what the phone kept, so a phone signed out from the website does not open on the album while offline.
    remember {
        if (signIn != null && store.refused()) AlbumApi.signedOut.value = true
        true
    }
    val refused by AlbumApi.signedOut.collectAsState()
    // Once refused, the album's pictures kept on the phone go: nobody signed in may see them any more. What is waiting
    // to be added stays, for the member signing in again.
    LaunchedEffect(refused) {
        if (!refused) return@LaunchedEffect
        store.markRefused(true)
        pictures.evictAll()
        largePictures.evictAll()
        Kept.clear()
        withContext(Dispatchers.IO) { AlbumApi.forgetPictures() }
    }
    // Asking "are you sure?" before signing out of this phone.
    var confirmingSignOut by remember { mutableStateOf(false) }
    var signingOut by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    // Everything of one member's that this phone keeps, gone: what was waiting was for that member's album, and the
    // next to sign in may be someone else. Only signing out on purpose, or another member signing in, does this.
    val forgetMember = {
        UploadWorker.cancel(context)
        AutoUpload.turnOff(context)
        UploadQueue.get(context).clear()
        Tracks.forgetAll(context)
        // A route being recorded stops, and what was recorded is not left for the next member.
        Recorder.load(context)
        val recording = Recorder.status.value?.state
        if (recording != null && recording != RecordingState.STOPPED) RecordingService.stop(context)
        Recorder.discard(context)
        pictures.evictAll()
        largePictures.evictAll()
        Kept.clear()
        store.forgetMember()
        // "Sign in again to keep adding photos" has nothing left to say.
        Notifier.signedIn(context)
        val app = context.applicationContext
        Thread {
            Outgoing.clear(app)
            AlbumApi.forgetPictures()
        }.start()
    }
    val signedOutLocally = {
        forgetMember()
        store.clear()
        AlbumApi.current = null
        AlbumApi.signedOut.value = false
        confirmingSignOut = false
        signingOut = false
        signIn = null
        member = null
        screen = Screen.Setup
    }
    // "Sign out of this phone": the album is told first, so the sign-in stops working there too, and then the phone
    // is cleared whether or not the album could be reached.
    val signOut: () -> Unit = {
        val leaving = signIn
        if (leaving == null || refused) {
            signedOutLocally()
        } else if (!signingOut) {
            signingOut = true
            scope.launch {
                // No connection, or the album had signed it out already: the phone is cleared all the same. And the
                // album is not waited for long (a slow connection can take minutes to give up): the call is left to
                // finish or fail by itself.
                val told = async(Dispatchers.IO) {
                    try {
                        AlbumApi(leaving.baseUrl, leaving.token).signOutThisPhone()
                    } catch (e: Exception) {
                        // Nothing to say: see above.
                    }
                }
                withTimeoutOrNull(SIGN_OUT_WAIT_MS) { told.await() }
                signedOutLocally()
            }
        }
    }
    if (confirmingSignOut) {
        AlertDialog(
            onDismissRequest = { if (!signingOut) confirmingSignOut = false },
            title = { Text("Sign out of this phone?") },
            text = { Text("This phone will no longer be signed in to the album. $SIGN_OUT_CLEARS") },
            confirmButton = { Button(enabled = !signingOut, onClick = signOut) { Text(if (signingOut) "Signing out…" else "Sign out") } },
            dismissButton = { OutlinedButton(enabled = !signingOut, onClick = { confirmingSignOut = false }) { Text("Cancel") } },
        )
    }

    // A sign-in is kept but the phone's keystore could not open it just now (it can be busy just after the phone
    // starts): it is tried again for a few seconds before the sign-in screen is shown, which would be untrue.
    var unlocking by remember { mutableStateOf(signIn == null && store.hasSignIn()) }
    LaunchedEffect(unlocking) {
        if (!unlocking) return@LaunchedEffect
        repeat(UNLOCK_TRIES) {
            delay(UNLOCK_WAIT_MS)
            val kept = withContext(Dispatchers.IO) { store.read() }
            if (kept != null) {
                signIn = kept
                // Only from the sign-in screen it stood on: a screen brought back after Android ended the app stays.
                if (!finishing && screen == Screen.Setup) screen = Screen.Home
                unlocking = false
                return@LaunchedEffect
            }
        }
        unlocking = false
    }
    if (unlocking) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) { Progress("Opening the album…") }
        return
    }

    val current = signIn
    if (current == null || screen == Screen.Setup) {
        // Signing in again after the album signed this phone out: Back returns to saying so.
        if (current != null) BackHandler { screen = hub }
        SetupScreen(
            store = store,
            handedBack = handedBack,
            onHandled = onHandled,
            onBack = if (current != null) ({ screen = hub }) else null,
            onSignedIn = { saved, who ->
                // The same member back on the same album finds everything as it was: what was waiting to be added,
                // adding new photos by itself, the Garmin key. Anyone else starts with nothing of theirs.
                // A phone signed in before the app kept who it was (an older version) has no member on record: the
                // same album is then taken as the same member, so updating the app loses nothing that was waiting.
                val known = store.member()
                val same = if (known == null) current?.baseUrl == saved.baseUrl else known == TokenStore.memberKey(saved.baseUrl, who.email)
                if (!same) forgetMember()
                Notifier.signedIn(context)
                // The sign-in screen has kept the sign-in already (it says so if the phone could not).
                store.markRefused(false)
                store.saveMember(saved.baseUrl, who.email)
                store.clearPending()
                AlbumApi.current = saved.token
                AlbumApi.signedOut.value = false
                signIn = saved
                member = who
                hub = Screen.Home
                screen = Screen.Home
                if (same && UploadQueue.get(context).state.value.items.any { it.state == ItemState.WAITING }) UploadWorker.kick(context)
            },
        )
        return
    }
    AlbumApi.current = current.token
    if (refused) {
        SignedOutScreen(onSignIn = { screen = Screen.Setup }, onSignOut = { confirmingSignOut = true })
        return
    }
    // The album has said this app is too old for it: one plain screen, the way to update, and nothing else.
    val tooOld by AlbumApi.updateNeeded.collectAsState()
    if (tooOld) {
        UpdateScreen()
        return
    }
    val api = remember(current) { AlbumApi(current.baseUrl, current.token) }
    // Who looks after the album, for any screen to name (Help.kt).
    LaunchedEffect(member) { member?.admin?.let { AlbumAdmin.who.value = it } }
    // Something shared from another app opens straight onto adding it, once signed in.
    LaunchedEffect(shared) {
        if (shared.isNotEmpty()) {
            screen = Screen.Incoming(shared)
            onShared()
        }
    }
    // The recording's notification opens the app on the recording.
    val openRecording by Recorder.opened.collectAsState()
    LaunchedEffect(openRecording) {
        if (openRecording) {
            screen = Screen.Record
            Recorder.opened.value = false
        }
    }
    // The slideshow's notification, or the bar along the top of the main screens, opens the TV remote: the trip's or
    // collection's when that is what is on the TV, otherwise the remote for the photos on it.
    val remoteAsked by ShowPlayer.opened.collectAsState()
    var photosRemote by remember { mutableStateOf(false) }
    LaunchedEffect(remoteAsked) {
        if (remoteAsked) {
            ShowPlayer.opened.value = false
            val show = ShowPlayer.from
            val here = screen
            if (show == null) photosRemote = true
            else if (!(here is Screen.Remote && here.show == show)) screen = Screen.Remote(show, if (here is Screen.Remote) here.from else here)
        }
    }
    if (photosRemote) {
        val ids = remember { ShowPlayer.shown.value.map { it.id } }
        val first = remember { ids.indexOf(ShowPlayer.current.value?.id).coerceAtLeast(0) }
        // Only the remote: opening it changes nothing on the TV (the photo on it, or the map).
        CastPhotos(api, current.baseUrl, ShowPlayer.title, ids, first, putUp = false, onClose = { photosRemote = false })
    }
    // A route file shared from another app opens onto choosing its trip, once signed in.

    val tracksIn = IncomingTracks.pending.value
    LaunchedEffect(tracksIn) {
        if (tracksIn.isNotEmpty()) {
            screen = Screen.SharedTracks(tracksIn)
            IncomingTracks.pending.value = emptyList()
        }
    }
    // Asked for the first time something is added, by whichever screen adds it. The answer changes nothing but
    // whether the progress is shown, so nothing waits on it.
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    val askToNotify = {
        val permission = Notifier.permission
        if (permission != null && !Notifier.allowed(context)) notifications.launch(permission)
    }

    // Each screen's own saved state (its place in a list, the tab chosen, a filter) is kept under its name while
    // another is shown, so Back finds it as it was left. What belongs to one task only (choosing photos, the list of
    // what is waiting, a file being tried) starts afresh the next time.
    val kept = rememberSaveableStateHolder()
    val here = keyOf(screen)
    val before = remember { arrayOf(here) }
    if (before[0] != here) {
        // A search, too: the words typed on the front page are what the next search opens on, not the last one's.
        if (before[0].substringBefore(':') in OneTask || before[0].startsWith("explore:${ExploreKind.SEARCH.name}:")) kept.removeState(before[0])
        before[0] = here
    }
    kept.SaveableStateProvider(here) {
    when (val at = screen) {
        is Screen.Item -> {
            BackHandler { screen = Screen.Testing }
            ItemScreen(api, current.baseUrl, member, at, onBack = { screen = Screen.Testing })
        }
        Screen.Help -> {
            BackHandler { screen = hub }
            HelpScreen(api, current.baseUrl, onBack = { screen = hub }, me = member?.email)
        }
        Screen.FillIn -> {
            BackHandler { screen = hub }
            FillInScreen(api, onBack = { screen = hub })
        }
        Screen.Testing -> {
            BackHandler { screen = Screen.More }
            TestingScreen(onBack = { screen = Screen.More }, onPick = { uri, origin -> screen = Screen.Item(uri, origin) })
        }
        is Screen.Pick -> {
            BackHandler { screen = at.back }
            // Back from the list of what is waiting goes where Back from choosing would have: the trip they were
            // chosen for, say. Choosing more from that list comes back to the same list.
            val from = at.back
            PickScreen(api, at.filing, onBack = { screen = at.back }, onQueued = { where -> screen = if (from is Screen.Queue) from.copy(filing = where) else Screen.Queue(from, where); askToNotify() })
        }
        is Screen.Queue -> {
            BackHandler { screen = at.back }
            QueueScreen(api, current.baseUrl, onBack = { screen = at.back }, onPickMore = { screen = Screen.Pick(at.filing, at) }, onYouTube = { screen = Screen.YouTube(it, at) }, onOpenTrip = { screen = Screen.Place(it) }, onUnassigned = { screen = Screen.Explore(ExploreKind.UNASSIGNED) })
        }
        Screen.Shows -> {
            BackHandler { screen = hub }
            ShowsScreen(api, onBack = { screen = hub }, onChoose = { screen = Screen.Remote(it) })
        }
        is Screen.Remote -> {
            BackHandler { screen = at.from }
            RemoteScreen(api, current.baseUrl, at.show, onBack = { screen = at.from })
        }
        Screen.People -> {
            BackHandler { screen = hub }
            PeopleScreen(api, current.baseUrl, onBack = { screen = hub })
        }
        Screen.Browse -> {
            BackHandler { go(Tab.HOME) }
            BrowseScreen(api, onOpen = { screen = Screen.Place(it) }, frame = { TabFrame(Tab.TRIPS, go, it) })
        }
        is Screen.Place -> {
            // Its own back handling comes first: leaving a photo, then leaving selecting, then this.
            PlaceScreen(api, current.baseUrl, at.show, onBack = { screen = hub }, onTv = { screen = Screen.Remote(it, at) }, onAdd = { screen = Screen.Pick(it, at) }, onMap = { screen = Screen.OnMap(MapOf(it.kind, it.slug, it.title), at) }, onReopen = { screen = Screen.Place(it) })
        }
        is Screen.OnMap -> {
            BackHandler { screen = at.back }
            MapScreen(api, current.baseUrl, at.of, onBack = { screen = at.back })
        }
        Screen.More -> {
            BackHandler { screen = hub }
            MoreScreen(api, onBack = { screen = hub }, onSignOut = { confirmingSignOut = true }, onPhones = { screen = Screen.Phones }, onTesting = { screen = Screen.Testing })
        }
        Screen.Phones -> {
            BackHandler { screen = Screen.More }
            // The album has signed this phone out already (the member confirmed it there), so only the phone is cleared.
            PhonesScreen(api, onBack = { screen = Screen.More }, onSignedOut = signedOutLocally)
        }
        is Screen.Incoming -> {
            BackHandler { screen = hub }
            IncomingScreen(api, at.uris, onBack = { screen = hub }, onQueued = { where -> screen = Screen.Queue(hub, where); askToNotify() })
        }
        Screen.Outings -> {
            BackHandler { screen = hub }
            OutingsScreen(api, onBack = { screen = hub })
        }
        is Screen.SharedTracks -> {
            BackHandler { screen = hub }
            SharedTracksScreen(api, at.uris, onBack = { screen = hub })
        }
        is Screen.YouTube -> {
            BackHandler { screen = at.back }
            YouTubeScreen(api, at.itemId, onBack = { screen = at.back })
        }
        // Its own back handling comes first: leaving a photo, then leaving choosing, then this. The timeline is the
        // bottom bar's "Photos", so it carries the bar and Back leaves it for the front page.
        is Screen.Explore -> if (at.kind == ExploreKind.TIMELINE) {
            ExploreScreen(api, current.baseUrl, at.kind, onBack = { go(Tab.HOME) }, frame = { TabFrame(Tab.PHOTOS, go, it) }, onMap = { screen = Screen.OnMap(MapOf("album"), at) })
        } else {
            ExploreScreen(api, current.baseUrl, at.kind, onBack = { screen = hub }, words = at.words)
        }
        Screen.Record -> {
            BackHandler { screen = hub }
            RecordScreen(api, onBack = { screen = hub })
        }
        Screen.Menu -> {
            BackHandler { go(Tab.HOME) }
            val queue by UploadQueue.get(context).state.collectAsState()
            MenuScreen(
                waiting = summaryOf(queue),
                onExplore = { screen = Screen.Explore(it) },
                onPeople = { screen = Screen.People },
                onMap = { screen = Screen.OnMap(MapOf("album"), hub) },
                onUpload = { screen = Screen.Pick(back = hub) },
                onQueue = { screen = Screen.Queue(hub) },
                onFillIn = { screen = Screen.FillIn },
                onRecord = { screen = Screen.Record },
                onOutings = { screen = Screen.Outings },
                onSlideshow = { screen = Screen.Shows },
                onSettings = { screen = Screen.More },
                onHelp = { screen = Screen.Help },
                frame = { TabFrame(Tab.MORE, go, it) },
            )
        }
        else -> HomeScreen(
            api = api,
            baseUrl = current.baseUrl,
            member = member,
            onMember = { member = it; store.saveMember(current.baseUrl, it.email) },
            onUpload = { screen = Screen.Pick(back = hub) },
            onQueue = { screen = Screen.Queue(hub) },
            onSlideshow = { screen = Screen.Shows },
            onBrowse = { go(Tab.TRIPS) },
            onPeople = { screen = Screen.People },
            onOpen = { screen = Screen.Place(it) },
            onExplore = { screen = Screen.Explore(it) },
            onRecord = { screen = Screen.Record },
            onMap = { screen = Screen.OnMap(MapOf("album"), hub) },
            onOutings = { screen = Screen.Outings },
            onSearch = { screen = Screen.Explore(ExploreKind.SEARCH, it) },
            onSettings = { screen = Screen.More },
            frame = { TabFrame(Tab.HOME, go, it) },
        )
    }
    }
}

/** Screens for one task, whose saved state is let go once they are left (see App). */
private val OneTask = setOf("pick", "queue", "youtube", "item", "incoming", "tracks", "Testing", "Setup")

/**
 * The album no longer takes this phone's sign-in: it was signed out from the website or another phone, or not used
 * for a long time. Nothing on the phone is lost by that; signing in again as the same member carries on.
 */
@Composable
private fun SignedOutScreen(onSignIn: () -> Unit, onSignOut: () -> Unit) {
    // On a tablet the words and buttons keep to a comfortable width in the middle.
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
    Column(
        Modifier.widthIn(max = ReadingWidth).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        AlbumMark()
        Heading("Family Album")
        Problem(AlbumApi.SIGNED_OUT)
        Text("This happens when the phone is signed out from the album's website or from another phone, or when the app has not been used for a long time. Photos and videos waiting to be added are still here, and carry on once you have signed in again.")
        Button(modifier = Modifier.fillMaxWidth(), onClick = onSignIn) { Text("Sign in again") }
        Hint("Or, if this phone is to be used by someone else:")
        OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = onSignOut) { Text("Sign out of this phone") }
    }
    }
}

/** The app's mark, at the top of the screens that come before the album itself. */
@Composable
private fun AlbumMark() {
    Box(Modifier.size(72.dp).clip(MaterialTheme.shapes.large).background(MaterialTheme.colorScheme.primary), contentAlignment = Alignment.Center) {
        Icon(AlbumIcons.Albums, contentDescription = null, tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size(40.dp))
    }
}

@Composable
internal fun SetupScreen(
    store: TokenStore,
    handedBack: String?,
    onHandled: () -> Unit,
    onBack: (() -> Unit)? = null,
    onSignedIn: (TokenStore.SignIn, Member) -> Unit,
) {
    val context = LocalContext.current
    // The album's address is built into the app when it was built with one; otherwise it is asked for once.
    val builtIn = remember { Helpers.normalizeBaseUrl(BuildConfig.ALBUM_URL) }
    var address by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    // Waiting for the email of a round still under way; one left from long ago is not waited for.
    var waiting by remember { mutableStateOf(store.pending()?.let { TokenStore.reusable(it, it.baseUrl, System.currentTimeMillis()) } == true) }
    var problem by remember { mutableStateOf<String?>(null) }

    // The website has handed the member back with a one-time code: trade it, with our secret, for this phone's token.
    // The link is only marked as dealt with (onHandled) once the work is over: clearing it changes this effect's key,
    // and Compose cancels an effect whose key changes, which would cut the exchange off part way.
    LaunchedEffect(handedBack) {
        val link = handedBack ?: return@LaunchedEffect
        val code = Helpers.codeFrom(link)
        val pending = store.pending()
        if (code == null || pending == null) {
            problem = "That sign-in could not be finished. Tap Sign in to start again."
            waiting = false
            onHandled()
            return@LaunchedEffect
        }
        busy = true
        problem = null
        try {
            val (token, who) = withContext(Dispatchers.IO) {
                val token = AlbumApi.exchange(pending.baseUrl, code, pending.verifier)
                token to AlbumApi(pending.baseUrl, token).me()
            }
            store.clearPending()
            val saved = TokenStore.SignIn(pending.baseUrl, token)
            try {
                store.save(saved)
            } catch (e: Exception) {
                // The album said yes, but the phone's keystore would not lock the sign-in away. Not the album's fault.
                problem = "This phone could not keep the sign-in. Tap Sign in to try again."
                busy = false
                waiting = false
                onHandled()
                return@LaunchedEffect
            }
            onHandled()
            onSignedIn(saved, who)
        } catch (e: CancellationException) {
            throw e // the screen went away (say, the phone was turned); not a failure to report
        } catch (e: Exception) {
            problem = reachProblem(e)
            busy = false
            // Only an album that said no ends this round. A dropped connection keeps its secret, so tapping the link
            // in the email again (or any other email from this round) can still finish it.
            if (e is AlbumException && e.status in 400..499) {
                waiting = false
                store.clearPending()
            }
            onHandled()
        }
    }

    // Opens the album's sign-in page in the phone's browser. Every time it is opened in one round it asks with the
    // same secret (TokenStore.pendingFor), so any email from this round finishes the sign-in, whichever arrives.
    val openSignIn: () -> Unit = {
        val baseUrl = builtIn ?: Helpers.normalizeBaseUrl(address)
        if (baseUrl == null) {
            problem = "That does not look like the album's address. It should be like album.example.com (https only)."
        } else {
            problem = null
            val pending = store.pendingFor(baseUrl)
            val url = Helpers.connectUrl(baseUrl, Helpers.challengeOf(pending.verifier), PhoneName.ofThisPhone(context), BuildConfig.APP_SCHEME)
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                waiting = true
            } catch (e: Exception) {
                problem = "This phone has no browser to open the album's sign-in page."
            }
        }
    }

    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
      if (onBack != null) TopBar("Sign in", onBack)
      // On a tablet the words and buttons keep to a comfortable width in the middle, as on every other page.
      Column(
        Modifier.weight(1f).widthIn(max = ReadingWidth).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
      ) {
        AlbumMark()
        Heading("Family Album")
        if (!waiting) {
            Text("Sign in the same way you do on the album's website. This phone's browser will open, and then bring you back here.")
        }
        if (builtIn == null) {
            OutlinedTextField(
                value = address,
                onValueChange = { address = it },
                label = { Text("Album address") },
                placeholder = { Text("album.example.com") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        problem?.let { Problem(it) }
        if (busy) {
            Progress("Finishing sign-in…")
        } else if (waiting) {
            // Waiting for the email. Asking again is a step back, not the one big button: the member is told what to
            // do next, and the email already on its way still works if they do open the page again.
            SectionTitle("Finish signing in")
            // Said as what happens if the browser asks for an email: one already signed in there sends none.
            Text("Finish on the sign-in page in the browser. If it asks for your email, the album sends you one: open it on this phone and tap the link in it. The page that opens will bring you back here.")
            Text("Reading your email on a computer or tablet instead? The email also has a short code. Type that code into the sign-in page in this phone's browser.")
            OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = openSignIn) { Text("Open the sign-in page again") }
            Hint("No email after a few minutes? Look in your spam folder, then open the sign-in page again.")
        } else {
            Button(modifier = Modifier.fillMaxWidth(), onClick = openSignIn) { Text("Sign in") }
            Hint("If your browser asks for your email, the album sends you a sign-in email. Open it on this phone.")
        }
      }
    }
}

/** One of the album's trips on the front page: its cover, large, with its name and days under it. */
@Composable
private fun TripCard(api: AlbumApi, show: Show, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Column(modifier.clip(MaterialTheme.shapes.medium).clickable(onClickLabel = "open", role = Role.Button, onClick = onClick), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(4f / 3f).clip(MaterialTheme.shapes.medium).background(Pale)) {
            // The title is written underneath, so the picture itself has nothing more to say.
            show.cover?.let { AlbumPicture(api, it, Modifier.fillMaxSize(), ContentScale.Crop) }
        }
        Text(show.title, style = MaterialTheme.typography.titleSmall, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (show.detail.isNotEmpty()) Hint(show.detail, Modifier.padding(bottom = 4.dp))
    }
}

/** Whether what was left waiting has been taken up again since the app was started (HomeScreen). */
private var queueTakenUp = false

/** How often, and how far apart, a sign-in the keystore could not open is tried again when the app starts. */
private const val UNLOCK_TRIES = 5
private const val UNLOCK_WAIT_MS = 700L

/** How long signing out waits for the album to be told, before the phone is cleared anyway. */
private const val SIGN_OUT_WAIT_MS = 8_000L

/**
 * The front page: adding photos, the album's latest trips to open, and the ways into the album used most. Everything
 * else the app does is under "More" on the bar along the bottom.
 */
@Composable
internal fun HomeScreen(
    api: AlbumApi,
    baseUrl: String,
    member: Member?,
    onMember: (Member) -> Unit,
    onUpload: () -> Unit,
    onQueue: () -> Unit,
    onSlideshow: () -> Unit,
    onBrowse: () -> Unit,
    onPeople: () -> Unit,
    onOpen: (Show) -> Unit,
    onExplore: (ExploreKind) -> Unit = {},
    onRecord: () -> Unit = {},
    onMap: () -> Unit = {},
    onOutings: () -> Unit = {},
    onSearch: (String) -> Unit = {},
    onSettings: () -> Unit = {},
    frame: @Composable (@Composable () -> Unit) -> Unit = { it() },
) {
    val context = LocalContext.current
    val queue by UploadQueue.get(context).state.collectAsState()
    var words by remember { mutableStateOf("") }
    // Anything left waiting from last time (the phone was restarted, say) is taken up again: once each time the app
    // is started, not on every visit to this page, which would start the sender and its notification over each time.
    LaunchedEffect(Unit) {
        if (!queueTakenUp) {
            queueTakenUp = true
            if (queue.items.any { it.state == ItemState.WAITING }) UploadWorker.kick(context)
        }
        // A Garmin key pasted before an update that brought the daily check is given one (it was the front page's
        // Garmin button that did this, which now lives under More).
        if (GarminKey(context).read() != null) GarminWorker.schedule(context)
        // What the album has made of what was sent (where it went, whether it could read it, whether it was taken
        // out since), so the list and the ticks say what is true.
        try {
            withContext(Dispatchers.IO) { UploadCheck.check(context, api) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // No answer just now: asked again next time.
        }
    }
    var problem by remember { mutableStateOf<String?>(null) }
    var asked by remember { mutableIntStateOf(0) }

    LaunchedEffect(api, asked) {
        if (member == null) {
            problem = null
            try {
                onMember(withContext(Dispatchers.IO) { api.me() })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // A sign-in the album no longer takes is said by the whole app (AlbumApi.signedOut), not here.
                problem = reachProblem(e)
            }
        }
    }
    // The newest trips, for a row to open one from. Without them the page still does everything else.
    val latest by produceState<List<Show>>(initialValue = emptyList(), api, asked) {
        value = try {
            withContext(Dispatchers.IO) { api.latestTrips() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emptyList()
        }
    }

    frame {
        // On a tablet the words, the search and the buttons keep to a comfortable width in the middle, as on every page
        // built on Page; the row of trips uses the whole width.
        Column(Modifier.fillMaxSize().semantics { paneTitle = "Home" }.verticalScroll(rememberScrollState()).padding(top = 20.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.padding(horizontal = ScreenEdge).widthIn(max = ReadingWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("Family Album", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.semantics { heading() })
                Text(
                    if (member != null) "Hello, ${member.name ?: member.email}." else "Signed in to ${baseUrl.removePrefix("https://")}.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            problem?.let { Column(Modifier.padding(horizontal = ScreenEdge).widthIn(max = ReadingWidth).fillMaxWidth()) { TryAgain(it) { asked++ } } }

            // Finding a photo comes first: it is what most of the family open the app for.
            // With nothing typed it opens the search page, where the words can be typed: never a button that does nothing.
            // At a large font "Find" goes under the box, so the box keeps the width for the words.
            SearchRow(words, { words = it }, "Find a photo", onSearch = { onSearch(words.trim()) }, modifier = Modifier.padding(horizontal = ScreenEdge).widthIn(max = ReadingWidth))

            // Adding comes straight after: one big button, and what is still on its way to the album under it.
            Column(Modifier.padding(horizontal = ScreenEdge).widthIn(max = ReadingWidth), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Button(modifier = Modifier.fillMaxWidth().heightIn(min = 60.dp), onClick = onUpload) {
                    ButtonIcon(AlbumIcons.Add)
                    Text("Add photos and videos")
                }
                summaryOf(queue)?.let { Line("Waiting to be added", it, icon = AlbumIcons.Upload, onClick = onQueue) }
                AutoAddLine(onSettings)
            }

            if (latest.isNotEmpty()) {
                Row(Modifier.padding(start = ScreenEdge, end = 4.dp).widthIn(max = ReadingWidth).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Latest trips", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).semantics { heading() })
                    TextButton(onClick = onBrowse) {
                        Text("See all trips")
                        Icon(AlbumIcons.ChevronRight, contentDescription = null, modifier = Modifier.size(22.dp))
                    }
                }
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = ScreenEdge), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    for (show in latest) TripCard(api, show, Modifier.width(232.dp)) { onOpen(show) }
                }
            }

            Column(Modifier.padding(horizontal = ScreenEdge).widthIn(max = ReadingWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionTitle("Look through the album")
                // The simple ways of looking. Recording a route, Garmin and the television are under "More".
                val tiles = listOf<@Composable (Modifier) -> Unit>(
                    { m -> ShortcutTile(AlbumIcons.Heart, "Favorites", m) { onExplore(ExploreKind.FAVOURITES) } },
                    { m -> ShortcutTile(AlbumIcons.People, "People and pets", m, onClick = onPeople) },
                    { m -> ShortcutTile(AlbumIcons.Today, "On this day", m) { onExplore(ExploreKind.ON_THIS_DAY) } },
                    { m -> ShortcutTile(AlbumIcons.Map, "Album map", m, onClick = onMap) },
                )
                // Two by two on a phone; all four side by side where there is the width.
                for (row in tiles.chunked(if (isWide()) 4 else 2)) {
                    Row(Modifier.widthIn(max = ReadingWidth).height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        for (tile in row) tile(Modifier.weight(1f).fillMaxHeight())
                    }
                }
            }

        }
    }
}

/**
 * The bottom bar's "More": everything the app does, by name, with a line on each. What is on the front page is here
 * too, so nobody has to remember which page a thing lives on.
 */
@Composable
internal fun MenuScreen(
    waiting: String?,
    onExplore: (ExploreKind) -> Unit,
    onPeople: () -> Unit,
    onMap: () -> Unit,
    onUpload: () -> Unit,
    onQueue: () -> Unit,
    onFillIn: () -> Unit = {},
    onRecord: () -> Unit,
    onOutings: () -> Unit,
    onSlideshow: () -> Unit,
    onSettings: () -> Unit,
    onHelp: () -> Unit = {},
    frame: @Composable (@Composable () -> Unit) -> Unit,
) {
    frame {
      Page("More", onBack = null) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(start = ScreenEdge, end = ScreenEdge, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            // First, for whoever is stuck: plain answers, and who to ask.
            Line("Help", "How to find, add and show photos, and who to ask.", icon = AlbumIcons.Info, onClick = onHelp)
            SectionTitle("Look through the album", Modifier.padding(bottom = 4.dp))
            Line("Find a photo", "Look for a place, a food, a year or somebody's name.", icon = AlbumIcons.Search) { onExplore(ExploreKind.SEARCH) }
            Line("Favorites", "Photos you or the family marked with a heart.", icon = AlbumIcons.Heart) { onExplore(ExploreKind.FAVOURITES) }
            Line("On this day", "Photos taken on this day in earlier years.", icon = AlbumIcons.Today) { onExplore(ExploreKind.ON_THIS_DAY) }
            Line("People and pets", "Everybody named on the album's photos.", icon = AlbumIcons.People, onClick = onPeople)
            Line("Album map", "Where photos were taken, and the routes of walks and rides.", icon = AlbumIcons.Map, onClick = onMap)
            Line("Photos without a trip", "Put them on a trip or in a collection.", icon = AlbumIcons.Inbox) { onExplore(ExploreKind.UNASSIGNED) }

            SectionTitle("Add to the album", Modifier.padding(top = 10.dp, bottom = 4.dp))
            Line("Add photos and videos", "Choose from this phone, and say where they go.", icon = AlbumIcons.Add, onClick = onUpload)
            if (waiting != null) Line("Waiting to be added", waiting, icon = AlbumIcons.Upload, onClick = onQueue)
            Line("Fill in missing dates and places", "From the photos on this phone. Nothing new is added.", icon = AlbumIcons.Today, onClick = onFillIn)

            SectionTitle("More to do", Modifier.padding(top = 10.dp, bottom = 4.dp))
            Line("Show on TV", "A trip's photos on the television, with this phone as the remote control.", icon = AlbumIcons.Tv, onClick = onSlideshow)
            Line("Record a route", "A walk, a ride or a drive, then add it to a trip.", icon = AlbumIcons.Walk, onClick = onRecord)
            OutingsButton(onOutings)

            SectionTitle("This app", Modifier.padding(top = 10.dp, bottom = 4.dp))
            Line("Settings", "Adding photos by themselves, Wi-Fi, the weekly email, and signing out.", icon = AlbumIcons.Settings, onClick = onSettings)
        }
      }
    }
}

/**
 * The settings, in the order they matter to most people: adding photos, the weekly email, the account. What few will
 * want (Garmin) comes last, under "Advanced"; trying one file is a step further back, on its own page ("For testing").
 */
@Composable
internal fun MoreScreen(api: AlbumApi, onBack: () -> Unit, onSignOut: () -> Unit, onPhones: () -> Unit = {}, onTesting: () -> Unit = {}) {
    val context = LocalContext.current
    // Bumped whenever a permission answer comes back, so everything below is read again.
    var asked by remember { mutableIntStateOf(0) }
    // Android said no, or stopped asking: the steps to allow it in the phone's settings are shown.
    var refused by remember { mutableStateOf(false) }
    // The privacy page found no browser on this phone, to say so under its line.
    var noBrowser by remember { mutableStateOf(false) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        asked++
        refused = Media.libraryAccess(context) != LibraryAccess.ALL || !Media.mediaLocationGranted(context)
    }

    val access = remember(asked) { Media.libraryAccess(context) }
    val location = remember(asked) { Media.mediaLocationGranted(context) }

    Page("Settings", onBack) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(start = ScreenEdge, end = ScreenEdge, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionTitle("Adding photos")
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        AutoUploadSwitch()
                        WifiOnlySwitch()
                        BatteryNote()
                    }
                }
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("What this phone lets the app see", style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
                        Text(
                            when (access) {
                                LibraryAccess.ALL -> "Photos and videos: all of them."
                                LibraryAccess.SELECTED -> "Photos and videos: only the ones you selected."
                                LibraryAccess.NONE -> "Photos and videos: none yet."
                            },
                        )
                        if (location) Said("Where each photo was taken: allowed.") else Problem("Where each photo was taken: not allowed. Photos cannot be added until this is allowed.")
                        OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { permissions.launch(Media.wantedPermissions()) }) {
                            Text(if (access == LibraryAccess.NONE) "Allow access" else "Change what is allowed")
                        }
                        if (refused) AccessSteps("Photos and videos") { asked++; refused = Media.libraryAccess(context) != LibraryAccess.ALL || !Media.mediaLocationGranted(context) }
                    }
                }

                SectionTitle("Email")
                Card(Modifier.fillMaxWidth()) { Column(Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) { WeeklyEmailSwitch(api) } }

                SectionTitle("Account")
                Line("Phones signed in", "See them, and sign one out.", icon = AlbumIcons.Person, onClick = onPhones)
                // The album's privacy page, which opens without signing in: who can see what, and what leaves the album.
                Line("Privacy", "Who can see your photos, and what leaves the album.", onClick = {
                    noBrowser = try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(api.address("/privacy"))))
                        false
                    } catch (e: Exception) {
                        true
                    }
                })
                if (noBrowser) Problem("This phone has no browser to open the album's website.", Modifier.announced())
                OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = onSignOut) { Text("Sign out of this phone") }

                SectionTitle("Advanced")
                Hint("Most people never need anything below here.")
                GarminSettings()
                Line("For testing", "Check how the app treats one photo or video. Not for adding photos.", icon = AlbumIcons.Settings, onClick = onTesting)
        }
    }
}

/** The queue in a line, for the button that opens it; null when there is nothing to say. */
private fun summaryOf(queue: QueueFile): String? = Helpers.queueSummary(
    waiting = queue.items.count { it.state == ItemState.WAITING || it.state == ItemState.SENDING },
    inAlbum = queue.items.count { it.state == ItemState.SENT || it.state == ItemState.ALREADY },
    failed = queue.items.count { it.state == ItemState.FAILED },
    tooBig = queue.items.count { it.state == ItemState.TOO_BIG },
)

/** "Wi-Fi only", where it can be seen and changed. What is waiting is started again under the new rule. */
@Composable
private fun WifiOnlySwitch() {
    val context = LocalContext.current
    var on by remember { mutableStateOf(Settings.wifiOnly(context)) }
    val change: (Boolean) -> Unit = {
        on = it
        Settings.setWifiOnly(context, it)
        val waiting = UploadQueue.get(context).state.value.items.any { item -> item.state == ItemState.WAITING || item.state == ItemState.SENDING }
        if (waiting) UploadWorker.restart(context)
    }
    SwitchRow(
        "Photos I choose: add on Wi-Fi only",
        if (on) "Photos and videos wait until this phone is on Wi-Fi." else "Photos you choose are added on mobile data too. Photos added by themselves wait for Wi-Fi unless you allow mobile data in Settings.",
        on,
        onChange = change,
    )
}

@Composable
private fun TripLine(title: String, detail: String, chosen: Boolean, onClick: () -> Unit) = Line(title, detail, chosen, onClick = onClick)

/** Where what is chosen will go, as a row to tap to change it: kept beside the button that sends it. */
@Composable
internal fun WhereRow(words: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val shape = MaterialTheme.shapes.medium
    Row(
        modifier.fillMaxWidth().clip(shape).background(MaterialTheme.colorScheme.surfaceContainerLow).border(1.dp, MaterialTheme.colorScheme.outline, shape)
            .clickable(onClickLabel = "change where they go", role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(AlbumIcons.Place, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(26.dp))
        Text(words, style = MaterialTheme.typography.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Text("Change", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
    }
}

/** What the picker is showing, as a row to tap to narrow it, with the way back to everything when it is narrowed. */
@Composable
private fun FilterRow(filter: PickFilter, onChange: () -> Unit, onClear: () -> Unit) {
    val shape = MaterialTheme.shapes.medium
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(shape)
                .background(if (filter.active) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerLow)
                .border(1.dp, MaterialTheme.colorScheme.outline, shape)
                .clickable(onClickLabel = "choose which photos are shown", role = Role.Button, onClick = onChange).heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(AlbumIcons.Today, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(26.dp))
            Text(
                PickFilters.summary(filter),
                style = MaterialTheme.typography.bodyMedium,
                color = if (filter.active) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurface,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(if (filter.active) "Change" else "Narrow", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        }
        if (filter.active) OutlinedButton(onClick = onClear) { Text("Show all photos") }
    }
}

/** The foot of a screen where things are chosen and then sent: it sits above the page, set off by a line. */
@Composable
internal fun BottomPanel(content: @Composable ColumnScope.() -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.fillMaxWidth().padding(horizontal = ScreenEdge, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

internal fun dayOf(ms: Long): LocalDate = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).toLocalDate()

/**
 * The library by day, to choose what goes to the album. Added from this phone already: ticked, and chosen again only
 * when the member says it was taken out of the album since.
 */
@Composable
private fun PickScreen(api: AlbumApi, start: Filing, onBack: () -> Unit, onQueued: (Filing) -> Unit) {
    val context = LocalContext.current
    var filing by remember { mutableStateOf(start) }
    var choosingWhere by remember { mutableStateOf(false) }
    val queue by UploadQueue.get(context).state.collectAsState()
    var asked by remember { mutableIntStateOf(0) }
    // Android said no, or did not even ask (it stops asking once told no): the steps to allow it in Settings are shown.
    var refused by remember { mutableStateOf(false) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        asked++
        refused = Media.libraryAccess(context) == LibraryAccess.NONE || !Media.mediaLocationGranted(context)
    }
    val access = remember(asked) { Media.libraryAccess(context) }
    val location = remember(asked) { Media.mediaLocationGranted(context) }
    val library by produceState<List<GridItem>?>(initialValue = null, asked) {
        value = withContext(Dispatchers.IO) { Media.library(context) }
    }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    // What is shown: started from a trip, only the trip's days, with "Show all photos" a tap away.
    var filter by remember { mutableStateOf(PickFilters.tripDays(start.trip) ?: PickFilters.NONE) }
    var filtering by remember { mutableStateOf(false) }
    // Where each photo was taken, as far as it has been looked for (by its key; null when it has no place saved).
    var places by remember { mutableStateOf<Map<String, LatLng?>>(emptyMap()) }
    var placesLooked by remember { mutableIntStateOf(0) }
    // The tile ticked "in the album" that was tapped, to ask whether to choose it again.
    var again by remember { mutableStateOf<GridItem?>(null) }
    // Said when the button is tapped with nothing it can do yet.
    var notice by remember { mutableStateOf<String?>(null) }
    // Back with photos ticked asks first: thirty ticks are not lost to one press.
    var leaving by remember { mutableStateOf(false) }
    val back: () -> Unit = {
        if (chosen.isNotEmpty()) {
            leaving = true
        } else {
            onBack()
        }
    }
    BackHandler(enabled = chosen.isNotEmpty()) { leaving = true }
    if (leaving) {
        AlertDialog(
            onDismissRequest = { leaving = false },
            title = { Text("Leave without adding these?") },
            text = { Text(if (chosen.size == 1) "The photo you chose will not be added." else "The ${chosen.size} you chose will not be added.") },
            confirmButton = { Button(onClick = { leaving = false; onBack() }) { Text("Leave") } },
            dismissButton = { OutlinedButton(onClick = { leaving = false }) { Text("Keep choosing") } },
        )
    }
    again?.let { item ->
        AddAgainDialog(
            onAgain = {
                UploadQueue.get(context).forgetSent(item.key)
                chosen = chosen + item.uri.toString()
            },
            onDismiss = { again = null },
        )
    }
    if (choosingWhere) {
        // A new trip or activity made here starts from the days and hours of what is chosen.
        val span = Helpers.span((library ?: emptyList()).filter { it.uri.toString() in chosen }.map { it.takenMs })
        FilingDialog(api, filing, byDate = true, span = span, onChange = { filing = it }, onClose = { choosingWhere = false })
    }

    // Asked the first time the library is wanted, not at install: this is the moment the reason is plain.
    LaunchedEffect(Unit) {
        if (access == LibraryAccess.NONE || !location) permissions.launch(Media.wantedPermissions())
    }
    // Looked at again on coming back from Android's settings, where the member may have allowed it.
    val lookAgain: () -> Unit = {
        asked++
        refused = Media.libraryAccess(context) == LibraryAccess.NONE || !Media.mediaLocationGranted(context)
    }

    val all = library
    // The days asked for first (quick, from the library's own dates), then the place (which means looking inside each).
    val onDays = remember(all, filter.from, filter.to, filter.zone) { all?.filter { PickFilters.onDays(filter, it.takenMs) } }
    LaunchedEffect(onDays, filter.near) {
        placesLooked = 0
        if (filter.near != null && onDays != null) {
            PhotoPlaces.find(context, onDays) { batch, looked ->
                places = places + batch
                placesLooked = looked
            }
        }
    }
    val lookingForPlaces = filter.near != null && onDays != null && placesLooked < onDays.size
    val shown = remember(onDays, filter.near, filter.miles, places) {
        if (filter.near == null) onDays else onDays?.filter { places.containsKey(it.key) && PickFilters.nearEnough(filter, places[it.key]) }
    }
    val days = remember(shown) { (shown ?: emptyList()).groupBy { dayOf(it.takenMs) }.toList() }
    val busy = remember(queue) { queue.items.filter { it.state == ItemState.WAITING || it.state == ItemState.SENDING }.map { it.key }.toSet() }

    // Chosen in Android's photo picker, Google Photos included, to look over before they go (GooglePhotos.kt).
    var fromCloud by remember { mutableStateOf<List<Uri>?>(null) }
    val cloudPicker = rememberLauncherForActivityResult(CloudPick.Contract()) { uris -> if (uris.isNotEmpty()) fromCloud = uris }
    fromCloud?.let { uris ->
        FromGooglePhotosPage(api, uris, filing, onFiling = { filing = it }, onBack = { fromCloud = null }, onQueued = { where -> fromCloud = null; onQueued(where) })
        return
    }

    if (filtering) {
        PickFilterPage(api, filter, filing.trip, onApply = { filter = it; filtering = false }, onBack = { filtering = false })
        return
    }
    // Photos and videos already in the album, put here too: from an activity's own trip, or from anywhere in the
    // album (ArrangeSettings.kt). Offered once there is one place to put them.
    val inAlbum = AddTarget.of(filing)
    var fromAlbum by remember { mutableStateOf(false) }
    var fromAlbumSaid by remember { mutableStateOf<String?>(null) }
    if (fromAlbum && inAlbum != null) {
        AddFromAlbumDialog(api, inAlbum, onAdded = { fromAlbumSaid = "Added from the album to ${inAlbum.where}." }, onClose = { fromAlbum = false })
    }

    Page("Choose what to add", back) {
        Column(Modifier.padding(horizontal = ScreenEdge), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when {
                access == LibraryAccess.NONE -> {
                    Text("The app needs to see this phone's photos to show them here.")
                    Button(modifier = Modifier.fillMaxWidth(), onClick = { permissions.launch(Media.wantedPermissions()) }) { Text("Allow access") }
                    if (refused) AccessSteps("Photos and videos", lookAgain)
                }
                !location -> {
                    Problem("Android is not letting the app read the location inside photos. Adding them without their place would defeat the point, so nothing is added until that is allowed.")
                    Button(modifier = Modifier.fillMaxWidth(), onClick = { permissions.launch(Media.wantedPermissions()) }) { Text("Allow location in photos") }
                    if (refused) AccessSteps("Photos and videos", lookAgain)
                }
                access == LibraryAccess.SELECTED -> {
                    Hint("Android is only showing the app the photos you selected, so this list is short.")
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { permissions.launch(Media.wantedPermissions()) }) { Text("Choose which photos") }
                }
                else -> Unit
            }
            // Google Photos, also what is kept only in the cloud: through Android's own picker, which needs no
            // permission of its own, so it is offered whatever Android allows the app.
            OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { cloudPicker.launch(CloudPick.request) }) {
                Icon(AlbumIcons.Photo, contentDescription = null, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Text("Choose from Google Photos")
            }
            if (inAlbum != null) {
                OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { fromAlbumSaid = null; fromAlbum = true }) {
                    Icon(AlbumIcons.Albums, contentDescription = null, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(if (inAlbum.kind == "activity") "Choose from this trip or the album" else "Choose from the album")
                }
            }
            fromAlbumSaid?.let { Said(it) }
            if (all != null && all.isNotEmpty()) FilterRow(filter, onChange = { filtering = true }, onClear = { filter = PickFilters.NONE })
            if (lookingForPlaces) Progress("Looking for where they were taken: ${placesLooked} of ${onDays?.size ?: 0}…")
            val shownIds = remember(shown) { shown?.map { it.uri.toString() }?.toSet() ?: emptySet() }
            val hidden = if (filter.active && shown != null) chosen.count { it !in shownIds } else 0
            if (hidden > 0) Hint(if (hidden == 1) "1 photo you chose is not shown here. It will still be added." else "$hidden photos you chose are not shown here. They will still be added.")
        }
        if (all == null) {
            Box(Modifier.weight(1f).fillMaxWidth().padding(20.dp)) { Progress("Looking through this phone's photos…") }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = tileSize()),
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                if (all.isEmpty() && access != LibraryAccess.NONE) {
                    item(span = { GridItemSpan(maxLineSpan) }) { Text("No photos or videos found on this phone.", modifier = Modifier.padding(vertical = 16.dp)) }
                }
                if (all.isNotEmpty() && shown.isNullOrEmpty() && !lookingForPlaces) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        Column(Modifier.padding(vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("No photos or videos on this phone match what you chose.")
                            OutlinedButton(onClick = { filter = PickFilters.NONE }) { Text("Show all photos") }
                        }
                    }
                }
                for ((day, ofDay) in days) {
                    // Only what can still be chosen: not what the album has, and not what is already waiting to go.
                    val open = ofDay.filter { it.key !in queue.sent && it.key !in busy }.map { it.uri.toString() }
                    val allChosen = open.isNotEmpty() && open.all { it in chosen }
                    item(key = "day-$day", span = { GridItemSpan(maxLineSpan) }, contentType = "day") {
                        DayRow(dayText(day), if (open.isEmpty()) null else if (allChosen) "Clear day" else "Select day") { chosen = if (allChosen) chosen - open.toSet() else chosen + open }
                    }
                    itemsIndexed(ofDay, key = { _, e -> e.uri.toString() }, contentType = { _, _ -> "item" }) { index, entry ->
                        val id = entry.uri.toString()
                        val sent = entry.key in queue.sent
                        val waiting = entry.key in busy
                        val picked = id in chosen
                        // Said whole to a screen reader: what it is, which of the day's it is, when, and whether it is
                        // chosen or already there.
                        val says = listOf("${if (entry.video) "Video" else "Photo"} ${index + 1} of ${ofDay.size}", dayText(day), timeOf(entry.takenMs)) +
                            listOfNotNull(if (sent) "already in the album" else if (waiting) "waiting to be added" else null)
                        Box(
                            Modifier.photoTile().selectable(selected = picked, enabled = !waiting && location, role = Role.Checkbox) {
                                notice = null
                                if (sent) again = entry else chosen = if (picked) chosen - id else chosen + id
                            },
                        ) {
                            Thumbnail(entry.uri, Modifier.fillMaxSize(), description = says.joinToString(", "))
                            if (picked) PickedOverlay()
                            if ((sent || waiting) && !picked) DimOverlay()
                            val mark = when {
                                picked -> null
                                sent -> "✓ In the album"
                                waiting -> "Waiting"
                                entry.video -> "Video"
                                else -> null
                            }
                            if (mark != null) TileMark(mark, Modifier.align(Alignment.BottomStart), good = sent)
                        }
                    }
                }
                if (filter.active && !shown.isNullOrEmpty() && !lookingForPlaces) {
                    // Narrowed: the end says how many matched, why some may be missing, and the way back to all.
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        val placeless = if (filter.near == null) 0 else onDays.orEmpty().count { places.containsKey(it.key) && places[it.key] == null }
                        Column(Modifier.padding(vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Hint(
                                (if (shown!!.size == 1) "That is the 1 photo or video that matches." else "Those are the ${shown.size} photos and videos that match.") +
                                    (if (placeless == 0) "" else if (placeless == 1) " 1 more from those days has no place saved in it, so it is not shown." else " $placeless more from those days have no place saved in them, so they are not shown."),
                            )
                            OutlinedButton(onClick = { filter = PickFilters.NONE }) { Text("Show all photos") }
                        }
                    }
                } else if (all.isNotEmpty() && !filter.active) {
                    // The end of the grid says it is the end, and where else a photo might be.
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        Hint(
                            (if (all.size >= Media.LIBRARY_LIMIT) "These are the newest ${all.size} photos and videos on this phone. "
                            else "That is everything this phone has: ${all.size} photos and videos. ") +
                                "Missing one? A photo kept only in Google Photos is not on the phone itself: tap \"Choose from Google Photos\" at the top.",
                            Modifier.padding(vertical = 16.dp),
                        )
                    }
                }
            }
        }
        BottomPanel {
            WhereRow(Helpers.filingLine(filing, byDate = true)) { choosingWhere = true }
            val said = notice
            if (said != null) Problem(said) else if (chosen.isEmpty()) Hint("Tap photos to choose them. A tick means it is chosen.")
            Button(
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    when {
                        !location -> notice = "Allow location in photos first, with the button at the top."
                        chosen.isEmpty() -> notice = "No photos are chosen yet. Tap the photos you want, then tap this again."
                        else -> {
                            val picked = (all ?: emptyList()).filter { it.uri.toString() in chosen }
                            UploadQueue.get(context).add(picked.map { queueItem(it, filing) })
                            UploadWorker.kick(context)
                            chosen = emptySet()
                            notice = null
                            onQueued(filing)
                        }
                    }
                },
            ) { Text(if (chosen.isEmpty()) "Add to the album" else "Add ${chosen.size} to the album") }
        }
    }
}

/** The hour a photo was taken, as the phone shows times ("3:04 PM"), for a screen reader to tell photos apart. */
internal fun timeOf(ms: Long): String =
    Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).toLocalTime().format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT))

/** A day's heading in a grid of photos, with the button that chooses or lets go of the whole day when there is one. */
@Composable
internal fun DayRow(day: String, action: String? = null, onAction: () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 2.dp).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(day, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f).semantics { heading() })
        if (action != null) OutlinedButton(modifier = Modifier, onClick = onAction, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)) { Text(action) }
    }
}

/** One of this phone's files, to be added where the member said. */
internal fun queueItem(it: GridItem, filing: Filing) = QueueItem(
    id = UUID.randomUUID().toString(),
    uri = it.uri.toString(),
    video = it.video,
    name = it.name,
    key = it.key,
    bytes = it.bytes,
    lastModifiedMs = it.modifiedSeconds?.times(1000),
    tripId = filing.trip?.id,
    tripTitle = filing.trip?.title,
    outingId = filing.outing?.id,
    outingTitle = filing.outing?.title,
    collectionId = filing.collection?.id,
    collectionTitle = filing.collection?.title,
    takenMs = it.takenMs,
)

/**
 * What another app shared to this one: shown, put where the member says, and sent as the library's own files are.
 * Only the phone's own photos and videos can be sent with their location, so anything else is said and left out.
 */
@Composable
private fun IncomingScreen(api: AlbumApi, uris: List<Uri>, onBack: () -> Unit, onQueued: (Filing) -> Unit) {
    val context = LocalContext.current
    var filing by remember { mutableStateOf(Filing()) }
    var choosingWhere by remember { mutableStateOf(false) }
    var asked by remember { mutableIntStateOf(0) }
    // Android said no, or stopped asking: the steps to allow it in Settings are shown.
    var refused by remember { mutableStateOf(false) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        asked++
        refused = !Media.mediaLocationGranted(context) || Media.libraryAccess(context) == LibraryAccess.NONE
    }
    val lookAgain: () -> Unit = {
        asked++
        refused = !Media.mediaLocationGranted(context) || Media.libraryAccess(context) == LibraryAccess.NONE
    }
    val location = remember(asked) { Media.mediaLocationGranted(context) }
    val queue by UploadQueue.get(context).state.collectAsState()
    val found by produceState<Pair<List<GridItem>, Int>?>(initialValue = null, uris, asked) {
        value = withContext(Dispatchers.IO) { Media.shared(context, uris) }
    }
    LaunchedEffect(Unit) {
        if (!location || Media.libraryAccess(context) == LibraryAccess.NONE) permissions.launch(Media.wantedPermissions())
    }
    val shown = found?.first ?: emptyList()
    val fresh = shown.filter { it.key !in queue.sent }
    // The tile ticked "in the album" that was tapped, to ask whether to add it again; and what the button has to say.
    var again by remember { mutableStateOf<GridItem?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    again?.let { item -> AddAgainDialog(onAgain = { UploadQueue.get(context).forgetSent(item.key) }, onDismiss = { again = null }) }
    if (choosingWhere) {
        FilingDialog(api, filing, byDate = true, span = Helpers.span(shown.map { it.takenMs }), onChange = { filing = it }, onClose = { choosingWhere = false })
    }
    Page("Add to the album", onBack) {
        Column(Modifier.padding(horizontal = ScreenEdge), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!location) {
                Problem("Android is not letting the app read the location inside photos, so nothing is added until that is allowed.")
                Button(modifier = Modifier.fillMaxWidth(), onClick = { permissions.launch(Media.wantedPermissions()) }) { Text("Allow location in photos") }
            }
            if (refused) AccessSteps("Photos and videos", lookAgain)
            val others = found?.second ?: 0
            if (others > 0) {
                Problem(
                    (if (others == 1) "One of these is" else "$others of these are") +
                        " not on this phone as a photo or video of its own (it may be in the cloud, or a copy from a message), so it is not added from here. To add one kept in Google Photos, tap Add, then \"Choose from Google Photos\".",
                )
            }
            if (found != null && shown.isNotEmpty() && fresh.isEmpty()) Said("The album already has all of these. If one was taken out of the album since, tap it to add it again.")
        }
        if (found == null) {
            Box(Modifier.weight(1f).fillMaxWidth().padding(20.dp)) { Progress("Looking at what was shared…") }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = tileSize()),
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                itemsIndexed(shown, key = { _, e -> e.uri.toString() }) { index, entry ->
                    val sent = entry.key in queue.sent
                    // Only one the album has is tapped for anything: to ask whether to add it again.
                    val tap = if (sent) Modifier.clickable(onClickLabel = "add it again", role = Role.Button) { again = entry } else Modifier
                    Box(Modifier.photoTile().then(tap)) {
                        val says = "${if (entry.video) "Video" else "Photo"} ${index + 1} of ${shown.size}, ${dayText(dayOf(entry.takenMs))}, ${timeOf(entry.takenMs)}" + if (sent) ", already in the album" else ""
                        Thumbnail(entry.uri, Modifier.fillMaxSize(), description = says)
                        if (sent) DimOverlay()
                        val mark = if (sent) "✓ In the album" else if (entry.video) "Video" else null
                        if (mark != null) TileMark(mark, Modifier.align(Alignment.BottomStart), good = sent)
                    }
                }
            }
        }
        BottomPanel {
            WhereRow(Helpers.filingLine(filing, byDate = true)) { choosingWhere = true }
            notice?.let { Problem(it) }
            Button(
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    when {
                        !location -> notice = "Allow location in photos first, with the button at the top."
                        fresh.isEmpty() -> notice = "There is nothing new to add: the album already has these."
                        else -> {
                            UploadQueue.get(context).add(fresh.map { queueItem(it, filing) })
                            UploadWorker.kick(context)
                            onQueued(filing)
                        }
                    }
                },
            ) { Text(if (fresh.size == 1) "Add it to the album" else if (fresh.size > 1) "Add ${fresh.size} to the album" else "Add to the album") }
        }
    }
}

/**
 * Everything chosen, and how far each has got: why what waits is waiting, and where what was added went. Adding
 * carries on with the app closed. Anything not yet sent can be taken off the list, and so can what was not added.
 */
@Composable
private fun QueueScreen(
    api: AlbumApi,
    baseUrl: String,
    onBack: () -> Unit,
    onPickMore: () -> Unit,
    onYouTube: (String) -> Unit,
    onOpenTrip: (Show) -> Unit = {},
    onUnassigned: () -> Unit = {},
) {
    val context = LocalContext.current
    val queue by UploadQueue.get(context).state.collectAsState()
    val lines = queue.items
    val failed = lines.count { it.state == ItemState.FAILED }
    val waiting = lines.count { it.state == ItemState.WAITING }
    val finished = lines.count { it.state == ItemState.SENT || it.state == ItemState.ALREADY || it.state == ItemState.LINKED }
    // The one whose "Open on the website" found no browser on this phone, to say so beside it.
    var notOpened by remember { mutableStateOf<String?>(null) }
    // Asked before anything is taken off the list.
    var stopping by remember { mutableStateOf(false) }
    var clearingFailed by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<QueueItem?>(null) }

    // The album is asked how each file it took has turned out: often while some are still being read, then now and then.
    // Started again (so asked at once) when a line newly waits for its answer, rather than after the long wait.
    val unsettled = UploadCheck.unsettled(queue)
    LaunchedEffect(api, unsettled) {
        while (true) {
            try {
                withContext(Dispatchers.IO) { UploadCheck.check(context, api) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // No answer just now: the lines stay as they are, and the next look may have one.
            }
            delay(if (UploadCheck.unsettled(UploadQueue.get(context).state.value)) 5_000L else 60_000L)
        }
    }
    if (stopping) {
        ConfirmDrop(
            "Stop adding these?",
            if (waiting == 1) "The one waiting will not be added to the album. It stays on this phone, and you can choose it again later."
            else "The $waiting waiting will not be added to the album. They stay on this phone, and you can choose them again later.",
            "Stop adding them",
            onConfirm = { UploadQueue.get(context).dropWaiting() },
            onDismiss = { stopping = false },
        )
    }
    if (clearingFailed) {
        ConfirmDrop(
            "Clear the ones not added?",
            "They are taken off this list. Nothing is deleted from this phone, and you can choose them again later.",
            "Clear them",
            onConfirm = { UploadQueue.get(context).dropFailed() },
            onDismiss = { clearingFailed = false },
        )
    }
    removing?.let { item ->
        ConfirmDrop(
            "Take this one off the list?",
            if (item.state == ItemState.WAITING) "It will not be added to the album. It stays on this phone." else "Nothing is deleted from this phone.",
            "Take it off",
            onConfirm = { UploadQueue.get(context).drop(setOf(item.id)) },
            onDismiss = { removing = null },
            keep = "Keep it",
        )
    }

    Page("Waiting to be added", onBack) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = ScreenEdge), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(summaryOf(queue) ?: "Nothing has been chosen yet.", style = MaterialTheme.typography.titleSmall)
                if (lines.any { it.state == ItemState.WAITING || it.state == ItemState.SENDING }) {
                    Hint("These keep going with the app closed, whenever the phone has a connection. The album then takes a moment to read each one.")
                }
                WaitingNote(queue) { UploadWorker.kick(context) }
                WhereTheyWent(queue, onOpenTrip, onUnassigned)
                WifiOnlySwitch()
                Button(modifier = Modifier.fillMaxWidth(), onClick = onPickMore) { ButtonIcon(AlbumIcons.Add); Text("Choose more") }
                if (failed > 0) {
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { UploadQueue.get(context).retryFailed(); UploadWorker.kick(context) }) { Text("Try the $failed again") }
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { clearingFailed = true }) { Text("Clear the $failed not added") }
                }
                if (waiting > 0) {
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { stopping = true }) { Text(if (waiting == 1) "Stop adding the one waiting" else "Stop adding the $waiting waiting") }
                }
                if (finished > 0) {
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { UploadQueue.get(context).clearFinished() }) { Text("Clear the $finished that are done") }
                }
            }
        }
        // What needs attention first, then what is moving, then what is over with.
        val order = listOf(ItemState.TOO_BIG, ItemState.FAILED, ItemState.SENDING, ItemState.WAITING, ItemState.SENT, ItemState.ALREADY, ItemState.LINKED)
        listItems(lines.sortedBy { order.indexOf(it.state) }, key = { it.id }) { item ->
            Card(Modifier.fillMaxWidth()) {
              // The words have the row beside the picture to themselves; a button, when there is one, has the row under it.
              Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(64.dp).clip(MaterialTheme.shapes.small).background(Pale)) { Thumbnail(Uri.parse(item.uri), Modifier.fillMaxSize()) }
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        val inAlbum = item.state == ItemState.SENT || item.state == ItemState.ALREADY
                        val (label, color) = when (item.state) {
                            ItemState.WAITING -> "Waiting" to MaterialTheme.colorScheme.onSurface
                            ItemState.SENDING -> "Adding…" to Navy
                            // A picture the album already had, in another file: its own mark and words, not the usual tick.
                            ItemState.SENT -> (if (item.merged != null) "✓ Matched a photo already in the album" else if (item.settled) "✓ In the album" else "Sent: the album is reading it") to Good
                            ItemState.ALREADY -> "✓ Already in the album" to Good
                            ItemState.FAILED -> "Not added" to Rust
                            ItemState.TOO_BIG -> "Too big for the album" to Rust
                            ItemState.LINKED -> "✓ Linked from YouTube" to Good
                        }
                        Text(label, color = color, style = MaterialTheme.typography.titleSmall)
                        Text(item.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (inAlbum && item.settled) {
                            // Where the album put it, now that it has read it.
                            Text(item.placedIn?.let { "On the trip $it" } ?: "Not on a trip yet", style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        } else {
                            Helpers.filingLine(Filing(item.tripTitle?.let { t -> Trip("", t, "", "") }, item.outingTitle?.let { t -> Outing("", t, "", "", "") }, item.collectionTitle?.let { t -> CollectionName("", t) }), byDate = false).takeIf { item.tripTitle != null || item.outingTitle != null || item.collectionTitle != null }?.let { Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                        }
                        item.merged?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                        item.message?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                        item.note?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                        if (notOpened == item.id) Text("This phone has no browser to open the album's website.", color = Rust, style = MaterialTheme.typography.bodySmall, modifier = Modifier.announced())
                    }
                }
                    val photoId = item.photoId
                    val slug = item.placedSlug
                    if (item.state == ItemState.TOO_BIG) {
                        OutlinedButton(onClick = { onYouTube(item.id) }) { Text("Use YouTube") }
                    } else if ((item.state == ItemState.SENT || item.state == ItemState.ALREADY) && item.settled) {
                        // Seen in the app itself, where it now is.
                        if (slug != null) {
                            OutlinedButton(onClick = { onOpenTrip(Show("trip", slug, item.placedIn ?: "Trip", "", 0, id = item.placedTripId ?: "")) }) { Text("See it on the trip") }
                        } else {
                            OutlinedButton(onClick = onUnassigned) { Text("See it, and put it on a trip") }
                        }
                    } else if (photoId != null && item.state != ItemState.FAILED) {
                        OutlinedButton(
                            onClick = {
                                notOpened = try {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$baseUrl/photos/$photoId")))
                                    null
                                } catch (e: Exception) {
                                    item.id
                                }
                            },
                        ) { Text("Open on the website") }
                    }
                    if (item.state == ItemState.WAITING || item.state == ItemState.FAILED || item.state == ItemState.TOO_BIG) {
                        OutlinedButton(onClick = { removing = item }) { Text("Take it off the list") }
                    }
              }
            }
        }
    }
    }
}

/**
 * For a video the album will not keep: the steps to put it on YouTube, and a box for the link that comes back. The
 * link is added to the album on the video's own day, and on the trip that was chosen for it.
 */
@Composable
private fun YouTubeScreen(api: AlbumApi, itemId: String, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val queue by UploadQueue.get(context).state.collectAsState()
    val item = queue.items.firstOrNull { it.id == itemId }
    var link by rememberSaveable(itemId) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    Page("Too big for the album", onBack) {
      Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        if (item == null || item.state != ItemState.TOO_BIG) {
            // Dealt with (or cleared) while this screen was open.
            Text("There is nothing more to do for this video.")
            return@Column
        }
        Text(item.name, style = MaterialTheme.typography.titleSmall)
        item.message?.let { Text(it) }
        Text("The album keeps short videos itself. A longer video lives on YouTube, and the album shows it from there:")
        Text("1. Tap the button below and choose YouTube.")
        Text("2. Set who can see it to Unlisted. Then only people with the link, which is to say the album, can watch it.")
        Text("3. Upload it. When YouTube has finished, open the video there, tap Share, then Copy link.")
        Text("4. Come back here, paste the link, and add it.")
        OutlinedButton(
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                val send = Intent(Intent.ACTION_SEND)
                    .setType("video/*")
                    .putExtra(Intent.EXTRA_STREAM, Uri.parse(item.uri))
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                try {
                    context.startActivity(Intent.createChooser(send, "Put this video on YouTube"))
                } catch (e: Exception) {
                    problem = "This phone could not hand the video to YouTube. Open the YouTube app and upload it from there."
                }
            },
        ) { Text("Put this video on YouTube") }
        OutlinedTextField(
            value = link,
            onValueChange = { link = it },
            label = { Text("YouTube link") },
            placeholder = { Text("https://youtu.be/…") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedButton(
            onClick = {
                val clip = context.getSystemService(android.content.ClipboardManager::class.java)?.primaryClip
                val pasted = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(context)?.toString() else null
                if (pasted.isNullOrBlank()) problem = "Nothing has been copied yet. In YouTube, tap Share, then Copy link." else link = pasted.trim()
            },
        ) { Text("Paste the copied link") }
        Text(
            item.tripTitle?.let { "It will go on the trip $it." } ?: "The album will put it on the day it was filmed.",
            style = MaterialTheme.typography.bodySmall,
        )
        problem?.let { Problem(it) }
        if (busy) {
            Progress("Adding it to the album…")
        } else {
            Button(
                modifier = Modifier.fillMaxWidth(),
                enabled = link.isNotBlank(),
                onClick = {
                    busy = true
                    problem = null
                    val day = Helpers.dayString(item.takenMs ?: item.lastModifiedMs ?: System.currentTimeMillis(), ZoneId.systemDefault())
                    scope.launch {
                        try {
                            val added = withContext(Dispatchers.IO) { api.addVideo(link, day, item.tripId) }
                            UploadQueue.get(context).finish(item.id, ItemState.LINKED, added.title.ifBlank { null }, added.photoId)
                            onBack()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            problem = reachProblem(e)
                            busy = false
                        }
                    }
                },
            ) { Text("Add the link to the album") }
            OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { UploadQueue.get(context).remove(item.id); onBack() }) { Text("Leave this video out") }
        }
      }
    }
}

/** The album's trips and collections, to pick one to show on a television. */
@Composable
internal fun ShowsScreen(api: AlbumApi, onBack: () -> Unit, onChoose: (Show) -> Unit) {
    var problem by remember { mutableStateOf<String?>(null) }
    var asked by remember { mutableIntStateOf(0) }
    val shows by produceState<List<Show>?>(initialValue = null, api, asked) {
        value = null
        problem = null
        value = try {
            withContext(Dispatchers.IO) { api.shows("trip") + api.shows("collection") }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
            emptyList()
        }
    }
    val list = shows
    Page("Show on TV", onBack) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = ScreenEdge), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Choose what to show. The TV shows the pictures; this phone is the remote control.")
                problem?.let { TryAgain(it) { asked++ } }
                Line("Search the whole album", "Find a person, a theme or a year across every trip, and show what matches.", icon = AlbumIcons.Search) { onChoose(Show(Helpers.ALL, "", "Search the whole album", "", 0)) }
                if (list == null) Progress("Fetching the album's trips and collections…")
                if (list != null && list.isEmpty() && problem == null) Text("The album has no trips or collections yet.")
            }
        }
        if (list != null) {
            for (kind in listOf("trip", "collection")) {
                val ofKind = list.filter { it.kind == kind }
                if (ofKind.isEmpty()) continue
                item(key = "heading-$kind") { SectionTitle(if (kind == "trip") "Trips" else "Collections") }
                listItems(ofKind, key = { "${it.kind}-${it.slug}" }) { show -> PlaceCard(api, show) { onChoose(show) } }
            }
        }
    }
    }
}

/** One line of the remote's grid: a day's heading, or one photo. */
private sealed interface GridLine {
    data class Day(val day: SlideDay) : GridLine
    data class Photo(val slide: Slide) : GridLine
}

/**
 * The remote control for a slideshow on a television, and the slideshow itself laid out by day as the album's
 * timeline is. The photo on the television is outlined; tapping any other puts that one up. Days can be picked and
 * the show narrowed as on the website, and Next and Previous then move through what is left. The television
 * fetches each picture itself, from an address the album signed for it; the phone only says which.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RemoteScreen(api: AlbumApi, baseUrl: String, show: Show, onBack: () -> Unit) {
    val context = LocalContext.current
    val caster = remember { Casting.ready(context, baseUrl, show.title) }
    val connected by caster.connected.collectAsState()
    var problem by remember { mutableStateOf<String?>(null) }
    // The slideshow itself is `ShowPlayer`'s, so it goes on with this screen in the background.
    val shuffle by ShowPlayer.shuffle.collectAsState()
    // The family's videos among the photos, where the television can play them (the album's own page).
    var clips by remember { mutableStateOf(Caster.OWN_PAGE) }
    // Asking every trip and collection at once, not only the one that was opened. The whole album always is.
    var everywhere by remember { mutableStateOf(show.kind == Helpers.ALL) }
    var filter by remember { mutableStateOf(ShowFilter()) }
    var picked by remember { mutableStateOf(setOf<String>()) }
    // The whole album is only ever shown narrowed, so it opens on the questions.
    var narrowing by remember { mutableStateOf(show.kind == Helpers.ALL) }
    var loaded by remember { mutableStateOf<SlideShow?>(null) }
    var loading by remember { mutableStateOf(true) }
    var asked by remember { mutableIntStateOf(0) }
    // Music under the photos, where this build casts to the album's own page (see `Caster.OWN_PAGE`).
    var choosingMusic by remember { mutableStateOf(false) }
    val songs by ShowPlayer.songs.collectAsState()
    val tvMusic by caster.music.collectAsState()
    // Speed, shuffle, the map and videos are one step back, so the photos have room on a phone.
    var settingsOpen by remember { mutableStateOf(false) }

    // Looking for televisions only while this screen is open. The show stays on the television when it is left,
    // so the member can look through the album and send up any photo they open; Stop ends it.
    androidx.compose.runtime.DisposableEffect(caster) {
        caster.start()
        onDispose { caster.stop() }
    }

    val kind = if (everywhere) Helpers.ALL else show.kind
    LaunchedEffect(show, kind, filter, clips, asked) {
        loading = true
        problem = null
        try {
            val got = withContext(Dispatchers.IO) { api.slideShow(kind, show.slug, filter, clips) }
            loaded = got
            // The same photo with its fresh address, or the first one when nothing is up yet.
            ShowPlayer.adopt(got.slides)
            val there = got.slides.map { it.dayKey ?: Helpers.UNDATED }.toSet()
            picked = picked.filter { it in there }.toSet()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
        }
        loading = false
    }
    // The television's addresses run out (`expiresAt`): a remote left open is given fresh ones a while before.
    LaunchedEffect(loaded) {
        val until = loaded?.expiresAt ?: return@LaunchedEffect
        delay((until - System.currentTimeMillis() - TvWords.RENEW_MS).coerceAtLeast(60_000L))
        asked++
    }

    val all = loaded?.slides ?: emptyList()
    val arranged = loaded?.arranged == true
    val days = remember(all, arranged) { Helpers.slideDays(all, arranged) }
    val shownDays = remember(days, picked) { Helpers.pickedDays(days, picked) }
    val shown = remember(shownDays) { shownDays.flatMap { it.slides } }
    val lines: List<GridLine> = remember(shownDays) {
        buildList<GridLine> {
            for (day in shownDays) {
                if (day.label.isNotEmpty()) add(GridLine.Day(day))
                for (photo in day.slides) add(GridLine.Photo(photo))
            }
        }
    }
    // What is on the television, or will be once one is chosen. Narrowing the list does not change it.
    val slide = ShowPlayer.current.collectAsState().value
    val place = shown.indexOfFirst { it.id == slide?.id }
    val grid = rememberLazyGridState()
    val big = bigText()

    // Next, Previous and playing by itself move through what is listed here; the player puts each photo on the
    // television. Listed as opened (nothing narrowed), the notification can open this remote again on it.
    LaunchedEffect(shown, filter, picked, everywhere) {
        ShowPlayer.list(shown, show.takeIf { !everywhere && show.kind != Helpers.ALL && !filter.active && picked.isEmpty() })
    }
    // The grid follows the television: when the photo on it is off the screen, the grid is brought to it. The
    // remote's controls are the grid's first item, so each photo is one further on; while the controls are in view
    // they are left there.
    LaunchedEffect(slide?.id, lines) {
        val at = lines.indexOfFirst { it is GridLine.Photo && it.slide.id == slide?.id }
        if (at >= 0 && grid.firstVisibleItemIndex > 0 && grid.layoutInfo.visibleItemsInfo.none { it.index == at + 1 }) grid.animateScrollToItem(maxOf(1, at + 1 - 3))
    }

    if (narrowing) {
        BackHandler { narrowing = false }
        NarrowScreen(
            filter = filter,
            choices = loaded?.choices ?: SlideChoices(),
            everywhere = everywhere,
            canStayHere = show.kind != Helpers.ALL,
            hereTitle = show.title,
            onClose = { narrowing = false },
            onApply = { asked, all ->
                everywhere = all
                // An outing belongs to one trip, so it is not asked of the whole album.
                filter = if (all) asked.copy(activityId = null) else asked
                narrowing = false
            },
        )
        return
    }

    if (choosingMusic) {
        BackHandler { choosingMusic = false }
        MusicScreen(api, playing = songs, onClose = { choosingMusic = false }, onPlay = { chosen ->
            ShowPlayer.setMusic(chosen)
            choosingMusic = false
        })
        return
    }

    // Stop sits in the top bar, so it is one tap away however far down the photos the member has gone.
    Page(show.title, onBack, wide = true, actions = { if (connected != null) TvStopButton(Modifier, "Stop") }) {
      // The whole remote scrolls as one, its controls first and the photos under them, so nothing is ever squeezed
      // off a phone's screen; Previous, Play and Next stay at the foot of it.
      LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = tileSize()),
        state = grid,
        modifier = Modifier.weight(1f).fillMaxWidth(),
        contentPadding = PaddingValues(start = ScreenEdge, end = ScreenEdge, top = 4.dp, bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
      ) {
        item(key = "controls", span = { GridItemSpan(maxLineSpan) }) {
          Column(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            problem?.let { TryAgain(it) { asked++ } }
            val tv = connected
            if (!caster.available) {
                Problem("This phone cannot cast: it needs Google Play services, which it does not have or which are out of date.")
            } else if (tv == null) {
                TvChooser(caster)
            } else {
                TvStatusLine(tv)
                if (Caster.OWN_PAGE) {
                    Hint(Helpers.musicLine(songs, tvMusic?.index, tvMusic?.playing))
                    val music = buildList<Pair<Float, @Composable (Modifier) -> Unit>> {
                        add(share(1f) { m -> OutlinedButton(modifier = m, onClick = { choosingMusic = true }) { ButtonIcon(AlbumIcons.Music); Text("Music") } })
                        if (songs.isNotEmpty()) {
                            add(share(1f) { m ->
                                if (tvMusic?.playing == false) OutlinedButton(modifier = m, onClick = { ShowPlayer.resumeMusic() }) { Text("Play music") }
                                else OutlinedButton(modifier = m, onClick = { ShowPlayer.pauseMusic() }) { Text("Pause music") }
                            })
                            if (songs.size > 1) add(share(1f) { m -> OutlinedButton(modifier = m, onClick = { ShowPlayer.nextSong() }) { Text("Next song") } })
                        }
                    }
                    ButtonRow(Modifier, *music.toTypedArray())
                }
            }

            if (slide != null) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(96.dp).clip(MaterialTheme.shapes.small).background(Pale)) {
                        // A photo another phone put up, from a slideshow this one has not opened, may come without its small picture.
                        if (slide.thumb.isNotEmpty()) AlbumPicture(api, slide.thumb, Modifier.fillMaxSize(), description = "The photo on the TV")
                    }
                    Column(Modifier.weight(1f)) {
                        Text(
                            when {
                                place >= 0 -> "${place + 1} of ${shown.size}"
                                tv != null -> "On the TV, but not in the list below"
                                else -> "First up, but not in the list below"
                            },
                            style = MaterialTheme.typography.titleSmall,
                        )
                        (slide.title ?: slide.caption)?.let { Text((if (slide.video != null) "Video: " else "") + it, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                        listOfNotNull(slide.day, slide.place).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
                            Hint(it)
                        }
                    }
                }
            }
            // With the letters turned up large the three buttons stack, too tall to keep at the foot: they come here.
            if (shown.isNotEmpty() && big) {
                TvTransport()
                TvPlayNote(tv != null)
            }

            if (shown.isNotEmpty()) {
                OutlinedButton(onClick = { settingsOpen = !settingsOpen }) {
                    ButtonIcon(AlbumIcons.Settings)
                    Text(if (settingsOpen) "Hide slideshow settings" else "Slideshow settings: speed, shuffle, map", modifier = Modifier.weight(1f))
                    Icon(AlbumIcons.ExpandMore, contentDescription = null, modifier = Modifier.size(24.dp).then(if (settingsOpen) Modifier.graphicsLayer { rotationZ = 180f } else Modifier))
                }
                if (settingsOpen) {
                    TvPaceSlider()
                    SwitchRow("Shuffle", if (shuffle) "On: Next and Play pick photos in a mixed-up order." else "Mix up the order.", shuffle) { ShowPlayer.setShuffle(it) }
                    if (Caster.OWN_PAGE) TvMapSwitch()
                    if (Caster.OWN_PAGE) {
                        SwitchRow("Videos", if (clips) "Included: each plays through, then the slideshow moves on." else "Play the family's videos among the photos.", clips) { clips = it }
                    }
                }
            }

            if (loaded != null) {
                val count = when {
                    loading -> "Fetching…"
                    everywhere -> Helpers.shownLine(shown.size, shown.size) + if (all.size >= 2000) ", the first 2,000 that match" else ""
                    else -> Helpers.shownLine(shown.size, loaded?.total ?: shown.size)
                }
                val clear = filter.active || picked.isNotEmpty()
                // Whether something is asked is said in words, not by a mark alone.
                val narrow: @Composable (Modifier) -> Unit = { m ->
                    OutlinedButton(modifier = m, onClick = { narrowing = true }) {
                        ButtonIcon(if (filter.active) AlbumIcons.Check else AlbumIcons.Tune)
                        Text(if (filter.active) "Search and narrow (on)" else "Search and narrow")
                    }
                }
                val clearButton: @Composable (Modifier) -> Unit = { m -> OutlinedButton(modifier = m, onClick = { filter = ShowFilter(); picked = emptySet() }) { Text("Clear") } }
                if (big) {
                    Hint(count)
                    if (clear) ButtonRow(Modifier, share(2f, narrow), share(1f, clearButton)) else narrow(Modifier.fillMaxWidth())
                } else {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        narrow(Modifier)
                        Text(count, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                        if (clear) clearButton(Modifier)
                    }
                }
                if (days.size > 1) {
                    // Tap a day to see only that day; tap more to add them. Next and Previous then stay inside them.
                    // They wrap onto more lines, so that no day is hidden off the side; a long trip's days scroll up and
                    // down within a few lines, leaving room for the photos below.
                    FlowRow(
                        Modifier.fillMaxWidth().heightIn(max = 150.dp).verticalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        ChoiceChip("All days", picked.isEmpty()) { picked = emptySet() }
                        for (day in days) {
                            ChoiceChip("${day.label} (${day.slides.size})", day.key in picked, multi = true) {
                                picked = if (day.key in picked) picked - day.key else picked + day.key
                            }
                        }
                    }
                }
            }

            when {
                loaded == null && problem == null -> Progress("Fetching the slideshow…")
                loaded == null -> {}
                all.isEmpty() -> Text(
                    if (everywhere && !filter.active) "Tap Search and narrow to choose words, a person or a year, and the photos that match become the slideshow."
                    else if (filter.active) "No photos here match that. Try fewer words, or tap Clear."
                    else "There are no photos here to show yet. A slideshow shows photos only, not videos.",
                )
                else -> Hint(if (tv != null) "Tap any photo to put it on the TV." else "Tap any photo to start from it.")
            }
          }
        }
        items(
            lines,
            key = { if (it is GridLine.Photo) it.slide.id else "day:" + (it as GridLine.Day).day.key },
            span = { if (it is GridLine.Day) GridItemSpan(maxLineSpan) else GridItemSpan(1) },
        ) { line ->
            when (line) {
                is GridLine.Day -> DayRow("${line.day.label} · ${Helpers.shownLine(line.day.slides.size, line.day.slides.size)}")
                is GridLine.Photo -> {
                    val onTv = line.slide.id == slide?.id
                    Box(
                        Modifier
                            .photoTile()
                            .then(if (onTv) Modifier.border(4.dp, MaterialTheme.colorScheme.tertiary, RoundedCornerShape(6.dp)) else Modifier)
                            .clickable(onClickLabel = "Show it on the TV", role = Role.Button) { ShowPlayer.show(line.slide) },
                    ) {
                        AlbumPicture(
                            api, line.slide.thumb, Modifier.fillMaxSize(), ContentScale.Crop,
                            // The outline and the corner mark are not seen by a screen reader, so the words say it.
                            description = listOfNotNull(
                                if (line.slide.video != null) "Video" else "Photo",
                                line.slide.title ?: line.slide.caption,
                                line.slide.day,
                                if (onTv) (if (connected != null) "on the TV now" else "first up") else null,
                            ).joinToString(", "),
                        )
                        if (onTv) {
                            TileMark(if (connected != null) "On TV" else "First", Modifier.align(Alignment.BottomStart))
                        }
                    }
                }
            }
        }
      }
      if (shown.isNotEmpty() && !big) {
          BottomPanel {
              TvTransport()
              TvPlayNote(connected != null)
          }
      }
    }
}

/**
 * The questions the album's timeline can be asked, for a slideshow: words, who uploaded it, who is in it, and which
 * part of the trip. Nothing changes until "Show these photos" is tapped.
 */
@Composable
private fun NarrowScreen(
    filter: ShowFilter,
    choices: SlideChoices,
    everywhere: Boolean,
    /** False for the whole-album search, which has no one trip or collection to stay in. */
    canStayHere: Boolean,
    hereTitle: String,
    onClose: () -> Unit,
    onApply: (ShowFilter, Boolean) -> Unit,
) {
    var draft by remember { mutableStateOf(filter) }
    var all by remember { mutableStateOf(everywhere) }
    Page("Search and narrow", onClose) {
      Column(
        Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        OutlinedTextField(
            value = draft.words,
            onValueChange = { draft = draft.copy(words = it.take(200)) },
            label = { Text("Words to look for") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        if (canStayHere) {
            SwitchRow("Search every trip and collection", if (all) "Looking through the whole album. It needs words, a person or a year to go on." else "Off: looking only in $hereTitle.", all) { all = it }
        }
        OutlinedTextField(
            value = draft.year?.toString() ?: "",
            onValueChange = { typed -> draft = draft.copy(year = typed.filter { it.isDigit() }.take(4).toIntOrNull()) },
            label = { Text("Year, such as 2019 (optional)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(),
        )

        if (choices.people.isNotEmpty() || choices.pets.isNotEmpty()) {
            SectionTitle("Who is in it")
            Hint("Choose several for the photos they are all in.")
            for (person in choices.people + choices.pets) {
                val on = person.id in draft.personIds
                // The album answers for up to ten names at once.
                TripLine(person.label, "", on) {
                    draft = draft.copy(personIds = if (on) draft.personIds - person.id else if (draft.personIds.size < 10) draft.personIds + person.id else draft.personIds)
                }
            }
        }
        if (choices.activities.isNotEmpty() && !all) {
            SectionTitle("Part of the trip")
            TripLine("Any activity", "", draft.activityId == null) { draft = draft.copy(activityId = null) }
            for (activity in choices.activities) {
                TripLine(activity.label, "", draft.activityId == activity.id) { draft = draft.copy(activityId = activity.id) }
            }
        }
        if (choices.members.size > 1) {
            SectionTitle("Added by")
            TripLine("Anyone", "", draft.uploaderId == null) { draft = draft.copy(uploaderId = null) }
            for (member in choices.members) {
                TripLine(member.label, "", draft.uploaderId == member.id) { draft = draft.copy(uploaderId = member.id) }
            }
        }
        Spacer(Modifier.height(8.dp))
      }
      // Always in view, however long the lists above are.
      BottomPanel {
        Button(modifier = Modifier.fillMaxWidth(), onClick = { onApply(draft.copy(words = draft.words.trim()), all) }) { Text("Show these photos") }
        if (draft.active) TextButton(modifier = Modifier.fillMaxWidth(), onClick = { draft = ShowFilter() }) { Text("Clear everything") }
      }
    }
}

/**
 * Choosing the music the television plays under the photos, from the songs the family has added on the website.
 * `playing` is what it has been asked to play already.
 */
@Composable
private fun MusicScreen(api: AlbumApi, playing: List<Song>, onClose: () -> Unit, onPlay: (List<Song>) -> Unit) {
    var songs by remember { mutableStateOf<List<Song>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var chosen by remember { mutableStateOf(playing.map { it.id }.toSet()) }
    var mix by remember { mutableStateOf(false) }
    var asked by remember { mutableIntStateOf(0) }
    LaunchedEffect(asked) {
        problem = null
        try {
            val got = withContext(Dispatchers.IO) { api.songs() }
            songs = got
            // With nothing playing yet, everything starts ticked: most often the whole list is what is wanted.
            if (playing.isEmpty()) chosen = got.map { it.id }.toSet()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = reachProblem(e)
        }
    }
    Page("Music for the slideshow", onClose) {
      Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Hint("The TV plays these under the photos, one after another, and starts again at the end. Add songs on the album's website, under Music.")
        problem?.let { TryAgain(it) { asked++ } }
        val all = songs
        when {
            all == null && problem == null -> Progress("Fetching the songs…")
            all == null -> {}
            all.isEmpty() -> Text("There are no songs in the album yet. Open the album's website on a computer, choose Music, and add some.")
            else -> {
                val picked = all.filter { it.id in chosen }
                Button(modifier = Modifier.fillMaxWidth(), enabled = picked.isNotEmpty(), onClick = { onPlay(if (mix) picked.shuffled() else picked) }) {
                    Text(if (picked.size == 1) "Play this song on the TV" else "Play these ${picked.size} songs on the TV")
                }
                if (playing.isNotEmpty()) {
                    OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = { onPlay(emptyList()) }) { Text("Stop the music") }
                }
                SwitchRow("Mix up the order", "", mix) { mix = it }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(modifier = Modifier.weight(1f), onClick = { chosen = all.map { it.id }.toSet() }) { Text("Tick all") }
                    OutlinedButton(modifier = Modifier.weight(1f), onClick = { chosen = emptySet() }) { Text("Tick none") }
                }
                for (song in all) {
                    val on = song.id in chosen
                    TripLine(song.title, "", on) { chosen = if (on) chosen - song.id else chosen + song.id }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
      }
    }
}

/**
 * This phone's own pictures, small, as they were last drawn: scrolling back up a long camera roll draws them at once
 * rather than grey while Android reads each one again.
 */
private val phoneThumbs = object : android.util.LruCache<String, Bitmap>(16 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
}

private fun loadThumbnail(context: Context, uri: Uri): Bitmap? = try {
    phoneThumbs.get(uri.toString()) ?: context.contentResolver.loadThumbnail(uri, Size(320, 320), null)?.also { phoneThumbs.put(uri.toString(), it) }
} catch (e: Exception) {
    null
}

/**
 * One of this phone's own pictures, small. `description` is what a screen reader says for it; left out, the picture
 * is passed over, which is right only where words beside it say what it is.
 */
@Composable
internal fun Thumbnail(uri: Uri, modifier: Modifier = Modifier, description: String? = null) {
    val context = LocalContext.current
    val bitmap by produceState<Bitmap?>(initialValue = phoneThumbs.get(uri.toString()), uri) {
        value = phoneThumbs.get(uri.toString()) ?: withContext(Dispatchers.IO) { loadThumbnail(context, uri) }
    }
    val drawn = bitmap
    if (drawn != null) Image(drawn.asImageBitmap(), contentDescription = description, contentScale = ContentScale.Crop, modifier = modifier)
    // Not drawn yet, or never: the words are still there for a screen reader to say.
    else if (description != null) Box(modifier.semantics { contentDescription = description })
}

/** How far one item has got. */
private sealed interface Sending {
    data object NotYet : Sending
    data object Uploading : Sending
    data class Processing(val result: UploadResult) : Sending
    data class Done(val result: UploadResult, val status: PhotoStatus) : Sending
    data class Failed(val message: String) : Sending
}

@Composable
private fun Fact(label: String, value: String, color: Color = Color.Unspecified) {
    Column {
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, color = color)
    }
}

@Composable
private fun ItemScreen(api: AlbumApi, baseUrl: String, member: Member?, at: Screen.Item, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val inspection by produceState<Inspection?>(initialValue = null, at) {
        value = withContext(Dispatchers.IO) { Media.inspect(context, at.uri, at.origin) }
    }
    var sending by remember(at) { mutableStateOf<Sending>(Sending.NotYet) }

    Page("Testing one file", onBack) {
      Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = ScreenEdge, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        val found = inspection
        if (found == null) {
            Progress("Reading the file…")
            return@Column
        }
        Text(found.name, style = MaterialTheme.typography.titleMedium)
        Box(Modifier.fillMaxWidth().height(220.dp).clip(MaterialTheme.shapes.medium).background(Pale)) {
            Thumbnail(at.uri, Modifier.fillMaxSize())
        }
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionTitle("On this phone")
                Fact("Picked with", at.origin.label)
                Fact(
                    "Kind and size",
                    listOfNotNull(
                        found.mime ?: "unknown",
                        found.bytes?.let { Helpers.formatBytes(it) },
                        found.durationMs?.let { "${it / 1000} seconds" },
                    ).joinToString(" · "),
                )
                Fact(
                    "Android hands over the original",
                    if (found.original) "Yes" else "No. ${found.originalRefusal ?: ""}".trim(),
                    if (found.original) Good else Rust,
                )
                Fact(
                    "Location inside the file that will be sent",
                    found.place?.toString() ?: "None found",
                    if (found.place != null) Good else Rust,
                )
            }
        }

        val refusal = member?.let { Helpers.refusal(found.mime, found.bytes, found.durationMs, it.limits) }
        when (val state = sending) {
            Sending.NotYet -> {
                if (refusal != null) {
                    Problem(refusal)
                } else {
                    Button(
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            sending = Sending.Uploading
                            scope.launch {
                                sending = try {
                                    val result = withContext(Dispatchers.IO) {
                                        api.upload(
                                            open = { Media.open(context, found.readUri) },
                                            fileName = found.name,
                                            mime = found.mime ?: "application/octet-stream",
                                            bytes = found.bytes,
                                            lastModifiedMs = found.lastModifiedMs,
                                        )
                                    }
                                    Sending.Processing(result)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    Sending.Failed(reachProblem(e))
                                }
                            }
                        },
                    ) { Text("Add to the album") }
                }
            }
            Sending.Uploading -> Progress("Adding…")
            is Sending.Processing -> {
                Progress("Added. The album is reading it…")
                LaunchedEffect(state.result.photoId) {
                    // The album reads the location while it processes, so the answer is only real once that is done.
                    var last: PhotoStatus? = null
                    var problem: String? = null
                    var tries = 0
                    while (tries++ < 90) {
                        try {
                            last = withContext(Dispatchers.IO) { api.status(state.result.photoId) }
                            problem = null
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            problem = reachProblem(e)
                        }
                        if (last?.status == "READY" || last?.status == "FAILED") break
                        delay(2000)
                    }
                    val settled = last
                    sending = if (settled != null && (settled.status == "READY" || settled.status == "FAILED")) {
                        Sending.Done(state.result, settled)
                    } else {
                        Sending.Failed("It was added, but the album had not finished reading it after three minutes. ${problem ?: ""}".trim())
                    }
                }
            }
            is Sending.Done -> ResultCard(baseUrl, found, state)
            is Sending.Failed -> {
                TryAgain(state.message) { sending = Sending.NotYet }
            }
        }
        Spacer(Modifier.height(24.dp))
      }
    }
}

@Composable
private fun ResultCard(baseUrl: String, found: Inspection, done: Sending.Done) {
    val context = LocalContext.current
    val status = done.status
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle("In the album")
            if (done.result.duplicate) Text("The album already had this exact file, so this is the copy it kept.")
            if (status.status == "FAILED") {
                Fact("Processing", "Failed. ${status.error ?: ""}".trim(), Rust)
            }
            Fact(
                "Where the album put it",
                status.place?.toString() ?: "No place",
                if (status.place != null) Good else Rust,
            )
            Fact(
                "How the album knows",
                when (status.gpsSource) {
                    "EXIF" -> "Read from the file itself"
                    null -> "It does not"
                    else -> "Not from the file (${status.gpsSource})"
                },
            )
            status.takenAt?.let { Fact("Taken", it) }
            val verdict = when {
                status.place != null && status.gpsSource == "EXIF" -> "Passed: the location survived the trip." to Good
                found.place != null -> "Failed: the phone saw a location in the file, but the album did not get one from it." to Rust
                else -> "Nothing to prove here: this file had no location on the phone either." to Color.Unspecified
            }
            Text(verdict.first, color = verdict.second, fontWeight = FontWeight.Bold)
            OutlinedButton(
                onClick = {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$baseUrl/photos/${status.id}")))
                },
            ) { Text("Open it in the album") }
        }
    }
}
