package com.cieply.album

import android.content.ContentUris
import android.content.Context
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.core.content.PackageManagerCompat
import androidx.core.content.UnusedAppRestrictionsConstants
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.util.UUID
import java.util.concurrent.TimeUnit
import androidx.compose.foundation.layout.size

/*
 * Adding new photos and videos to the album by themselves, for a member who switches it on. What the camera adds to
 * the phone after that is put on the same queue, and sent by the same sender, as what is chosen by hand: the same size
 * and length limits, the same "already in the album". Unlike what is chosen by hand, it waits for Wi-Fi unless the
 * member says mobile data may be used too. What the rules are is AutoPick's; this file looks at the library, and
 * asks Android to look again whenever the library changes, and once an hour besides.
 */

object AutoUpload {
    private const val PREFS = "auto-upload"
    private const val ON = "on"
    private const val STATE = "state"
    internal const val WATCH = "auto-upload-watch"
    private const val HOURLY = "auto-upload-hourly"
    private const val SETTLE = "auto-upload-settle"
    private const val MOBILE_DATA = "mobileData"
    /** Set once the member has been told that Android took the access away, so it is said once and not every hour. */
    private const val WARNED = "warned"
    private val lock = Any()

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Off unless the member switches it on: sending everything they take is their choice to make, not the app's. */
    fun isOn(context: Context): Boolean = prefs(context).getBoolean(ON, false)

    /**
     * Whether what is added by itself may go over mobile data. Off unless chosen: photos nobody picked should not
     * use up a data plan, least of all abroad. Kept through switching off and on again.
     */
    fun mobileData(context: Context): Boolean = prefs(context).getBoolean(MOBILE_DATA, false)

    fun setMobileData(context: Context, on: Boolean) {
        prefs(context).edit().putBoolean(MOBILE_DATA, on).apply()
        // What was waiting for Wi-Fi may go now; or, switched off, what is left waits for it.
        UploadWorker.kick(context)
    }

    /** Starts from now: what the phone already had is left for the member to choose by hand. */
    fun turnOn(context: Context) {
        val now = System.currentTimeMillis() / 1000
        prefs(context).edit().putBoolean(ON, true).putString(STATE, AutoPick.write(AutoPick.start(now))).apply()
        watch(context, ExistingWorkPolicy.REPLACE)
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            HOURLY,
            ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<AutoUploadWorker>(1, TimeUnit.HOURS).build(),
        )
    }

    /** Also on signing out: the next member to sign in on this phone decides for themselves. */
    fun turnOff(context: Context) {
        prefs(context).edit().putBoolean(ON, false).remove(STATE).remove(WARNED).apply()
        Notifier.autoWorking(context)
        val work = WorkManager.getInstance(context)
        work.cancelUniqueWork(WATCH)
        work.cancelUniqueWork(HOURLY)
        work.cancelUniqueWork(SETTLE)
    }

    /** Asks for another look shortly, for a file that was still being written at this one. */
    private fun lookAgainSoon(context: Context) {
        val request = OneTimeWorkRequestBuilder<AutoUploadWorker>()
            .setInitialDelay(AutoPick.QUIET_SECONDS + 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(SETTLE, ExistingWorkPolicy.REPLACE, request)
    }

    /**
     * Asks Android to run a look when the library changes. A burst of photos is one look, a little after the last.
     * Called by a look itself with APPEND_OR_REPLACE, so the next one is waiting by the time this one ends.
     */
    internal fun watch(context: Context, policy: ExistingWorkPolicy) {
        val constraints = Constraints.Builder()
            .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
            .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
            .setTriggerContentUpdateDelay(30, TimeUnit.SECONDS)
            .setTriggerContentMaxDelay(5, TimeUnit.MINUTES)
            .build()
        val request = OneTimeWorkRequestBuilder<AutoUploadWorker>()
            .setConstraints(constraints)
            .addTag(WATCH)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(WATCH, policy, request)
    }

    /**
     * Looks at the library and queues what is new. Returns how many were queued. Nothing is looked at, and nothing
     * counted as dealt with, while Android does not let the app see every photo or read their locations: once it
     * does, what was taken meanwhile is still sent.
     */
    fun look(context: Context): Int = synchronized(lock) {
        if (!isOn(context)) return 0
        if (TokenStore(context.applicationContext).read() == null) return 0
        val prefs = prefs(context)
        if (!allowed(context)) {
            // The member believes their photos are going: they are told, once, that they are not, and how to fix it.
            if (!prefs.getBoolean(WARNED, false)) {
                prefs.edit().putBoolean(WARNED, true).apply()
                Notifier.autoStopped(context)
            }
            return 0
        }
        if (prefs.getBoolean(WARNED, false)) {
            prefs.edit().remove(WARNED).apply()
            Notifier.autoWorking(context)
        }
        val state = AutoPick.read(prefs.getString(STATE, null)) ?: AutoPick.start(System.currentTimeMillis() / 1000)
        val nowSeconds = System.currentTimeMillis() / 1000
        val all = newInLibrary(context, state.lookFrom)
        // A file changed within the last minute may still be being written (a video finishing, a photo being edited):
        // it is left for the next look, and not counted as dealt with.
        val found = all.filter { AutoPick.settled(it.second.modifiedSeconds, nowSeconds) }
        if (found.size < all.size) lookAgainSoon(context)
        val queue = UploadQueue.get(context)
        val now = queue.state.value
        val (fresh, next) = AutoPick.plan(state, found.map { it.first }, now.sent, now.items.map { it.key }.toSet())
        val byKey = found.associate { it.first.key to it.second }
        val items = fresh.mapNotNull { byKey[it.key] }.map { item ->
            QueueItem(
                id = UUID.randomUUID().toString(),
                uri = item.uri.toString(),
                video = item.video,
                name = item.name,
                key = item.key,
                bytes = item.bytes,
                lastModifiedMs = item.modifiedSeconds?.times(1000),
                takenMs = item.takenMs,
                auto = true,
            )
        }
        val added = if (items.isEmpty()) 0 else queue.add(items)
        prefs.edit().putString(STATE, AutoPick.write(next)).apply()
        if (added > 0) UploadWorker.kick(context)
        added
    }

    /** Whether Android lets the app do what this needs: see every photo and video, and the places inside them. */
    fun allowed(context: Context): Boolean = Media.libraryAccess(context) == LibraryAccess.ALL && Media.mediaLocationGranted(context)

    /** Switched on, but stopped: Android has taken the access away since (or the member allowed only some photos). */
    fun stopped(context: Context): Boolean = isOn(context) && !allowed(context)

    /**
     * Whether Android may take the app's permissions away if it is not opened for a few months ("Pause app activity
     * if unused"): the member this is for may never open it. Blocking; false when the phone cannot say.
     */
    fun mayBePaused(context: Context): Boolean = try {
        val status = PackageManagerCompat.getUnusedAppRestrictionsStatus(context).get()
        status == UnusedAppRestrictionsConstants.API_30 || status == UnusedAppRestrictionsConstants.API_31 || status == UnusedAppRestrictionsConstants.API_30_BACKPORT
    } catch (e: Exception) {
        false
    }

    /** What the camera's folders gained from `fromSeconds` on, left out what is thrown away, hidden or still being saved. */
    private fun newInLibrary(context: Context, fromSeconds: Long): List<Pair<Found, GridItem>> {
        val found = ArrayList<Pair<Found, GridItem>>()
        val collection = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL)
        val columns = arrayOf(
            MediaStore.Files.FileColumns._ID,
            MediaStore.Files.FileColumns.MEDIA_TYPE,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.DATE_MODIFIED,
            MediaStore.MediaColumns.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.MediaColumns.RELATIVE_PATH,
        )
        val image = MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE
        val video = MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
        val where = "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN ($image, $video) AND ${Media.NOT_THROWN_AWAY}" +
            " AND ${MediaStore.MediaColumns.DATE_ADDED} >= ?"
        try {
            context.contentResolver.query(collection, columns, where, arrayOf(fromSeconds.toString()), null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    if (cursor.isNull(6)) continue
                    val path = if (cursor.isNull(7)) null else cursor.getString(7)
                    if (!AutoPick.isCameraFolder(path)) continue
                    val id = cursor.getLong(0)
                    val isVideo = cursor.getInt(1) == video
                    val base = if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    val addedSeconds = cursor.getLong(6)
                    val taken = if (cursor.isNull(5) || cursor.getLong(5) <= 0) addedSeconds * 1000 else cursor.getLong(5)
                    val item = GridItem(
                        uri = ContentUris.withAppendedId(base, id),
                        video = isVideo,
                        name = if (cursor.isNull(2)) "file-$id" else cursor.getString(2),
                        bytes = if (cursor.isNull(3)) null else cursor.getLong(3).takeIf { it > 0 },
                        modifiedSeconds = if (cursor.isNull(4)) null else cursor.getLong(4),
                        takenMs = taken,
                    )
                    // Remembered by the library's own entry, so the same photo edited later is not added again.
                    found.add(Found(item.key, addedSeconds, AutoPick.entryId(id, addedSeconds)) to item)
                }
            }
        } catch (e: SecurityException) {
            // Access was taken away between asking and looking: nothing is found, and nothing counted as dealt with.
        }
        return found
    }
}

/** One look at the library: run when it changes, and once an hour in case a change was missed. */
class AutoUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val context = applicationContext
        if (!AutoUpload.isOn(context)) return@withContext Result.success()
        try {
            AutoUpload.look(context)
        } catch (e: Exception) {
            // A look that fails is tried at the next change or the next hour; nothing was counted as dealt with.
        }
        // Switched off while looking: nothing more is asked for. Otherwise only the look started by a change asks to be
        // told of the next one; the hourly look makes sure one is waiting.
        if (!AutoUpload.isOn(context)) return@withContext Result.success()
        val watching = tags.contains(AutoUpload.WATCH)
        AutoUpload.watch(context, if (watching) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP)
        Result.success()
    }
}

/** "Add new photos by themselves", where it can be seen and changed. */
@Composable
internal fun AutoUploadSwitch() {
    val context = LocalContext.current
    var on by remember { mutableStateOf(AutoUpload.isOn(context)) }
    var mobileData by remember { mutableStateOf(AutoUpload.mobileData(context)) }
    // The other switch on this screen, "Add on Wi-Fi only", holds everything back when it is on, whatever is chosen
    // here. It is looked at again and again, since it is flipped elsewhere on the screen.
    var wifiOnly by remember { mutableStateOf(Settings.wifiOnly(context)) }
    LaunchedEffect(Unit) {
        while (true) {
            wifiOnly = Settings.wifiOnly(context)
            delay(500)
        }
    }
    var asked by remember { mutableIntStateOf(0) }
    // Switching on asks for what it needs first, and switches on once that is allowed.
    var wanted by remember { mutableStateOf(false) }
    // Android said no (or did not even ask, having been told no before): said in words, with the way to put it right.
    var refused by remember { mutableStateOf(false) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        asked++
        val granted = Media.libraryAccess(context) == LibraryAccess.ALL && Media.mediaLocationGranted(context)
        refused = !granted
        if (wanted && granted) {
            AutoUpload.turnOn(context)
            on = true
        }
        wanted = false
    }
    val access = remember(asked) { Media.libraryAccess(context) }
    val location = remember(asked) { Media.mediaLocationGranted(context) }
    val allowed = access == LibraryAccess.ALL && location
    val openSettings = {
        try {
            context.startActivity(Battery.appPage(context))
        } catch (e: Exception) {
            // A phone without that settings page: the words on the screen still say what to do.
        }
    }
    // Switching on is asked about first, in words: from then on every photo taken goes to the whole family.
    var confirming by remember { mutableStateOf(false) }
    var confirmingData by remember { mutableStateOf(false) }
    val switchOn = {
        if (allowed) {
            AutoUpload.turnOn(context)
            on = true
        } else {
            wanted = true
            permissions.launch(Media.wantedPermissions())
        }
    }
    val flip = { to: Boolean ->
        if (!to) {
            AutoUpload.turnOff(context)
            on = false
            refused = false
        } else {
            confirming = true
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text("Add every new photo by itself?") },
            text = { Text("Every photo and video you take with this phone's camera from now on will be added to the family album, where the whole family can see it. You will not be asked each time. You can switch this off again here.") },
            confirmButton = { Button(onClick = { confirming = false; switchOn() }) { Text("Switch on") } },
            dismissButton = { OutlinedButton(onClick = { confirming = false }) { Text("Cancel") } },
        )
    }
    if (confirmingData) {
        AlertDialog(
            onDismissRequest = { confirmingData = false },
            title = { Text("Use mobile data for these?") },
            text = { Text("When there is no Wi-Fi, new photos and videos will be sent over mobile data. Videos are large: this can use up a data plan quickly, and cost extra abroad.") },
            confirmButton = {
                Button(onClick = {
                    confirmingData = false
                    AutoUpload.setMobileData(context, true)
                    mobileData = true
                }) { Text("Use mobile data") }
            },
            dismissButton = { OutlinedButton(onClick = { confirmingData = false }) { Text("Cancel") } },
        )
    }
    // Whether Android may take the permissions away from an app left unopened; read again on coming back from there.
    var back by remember { mutableIntStateOf(0) }
    val pauseSettings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { back++ }
    var mayBePaused by remember { mutableStateOf(false) }
    LaunchedEffect(on, back) {
        mayBePaused = on && withContext(Dispatchers.IO) { AutoUpload.mayBePaused(context) }
    }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        // The whole row is the switch, so a screen reader says its name with "on" or "off", and a tap anywhere flips it.
        Row(
            Modifier.fillMaxWidth().toggleable(value = on, role = Role.Switch, onValueChange = { flip(it) }),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text("Add new photos by themselves", style = MaterialTheme.typography.titleSmall)
                Text(
                    if (on) "New photos and videos from this phone's camera are added to the album on their own, as if you had chosen them."
                    else "Off: only what you choose is added to the album.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Switch(checked = on, onCheckedChange = null)
        }
        if (on) {
            Text(
                "Only what this phone's camera takes from now on (what it saves in its Camera folder). Screenshots, screen recordings, pictures saved by other apps (WhatsApp, Facebook, downloads) and anything in the trash are left out. Big videos wait in the list for you to decide.",
                style = MaterialTheme.typography.bodySmall,
            )
            if (!allowed) {
                Text(
                    if (access != LibraryAccess.ALL) "Android is only letting the app see some photos, so new ones cannot be added by themselves. Allow all photos and videos."
                    else "Android is not letting the app read the location inside photos, so nothing is added until that is allowed.",
                    color = Rust,
                    style = MaterialTheme.typography.bodySmall,
                )
                OutlinedButton(onClick = { permissions.launch(Media.wantedPermissions()) }) { Text("Allow access") }
                if (refused) {
                    Text(
                        "If tapping \"Allow access\" does nothing, Android has stopped asking. Open the app's settings, tap Permissions, then Photos and videos, and choose to allow all of them.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    OutlinedButton(onClick = openSettings) { Text("Open the app's settings") }
                }
            }
            Row(
                Modifier.fillMaxWidth().toggleable(
                    value = mobileData,
                    role = Role.Switch,
                    onValueChange = {
                        // Switching on is asked about first; switching off is not.
                        if (it) {
                            confirmingData = true
                        } else {
                            AutoUpload.setMobileData(context, false)
                            mobileData = false
                        }
                    },
                ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    SectionTitle("Also use mobile data")
                    Text(
                        if (mobileData) "On: photos added by themselves go over mobile data when there is no Wi-Fi. This can use up a data plan, and can cost extra abroad."
                        else "Off: photos added by themselves wait until this phone is on Wi-Fi. Photos you choose yourself do not wait for this.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (wifiOnly) {
                        Text("\"Photos I choose: add on Wi-Fi only\" below is on, so everything waits for Wi-Fi.", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold)
                    }
                }
                Switch(checked = mobileData, onCheckedChange = null)
            }
            if (mayBePaused) {
                Text(
                    "If this app is not opened for a few months, Android may take its permissions away, and new photos then stop being added. To keep it working, tap below and switch off \"Pause app activity if unused\" (on some phones, \"Remove permissions if app is unused\").",
                    style = MaterialTheme.typography.bodySmall,
                )
                OutlinedButton(
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        try {
                            pauseSettings.launch(IntentCompat.createManageUnusedAppRestrictionsIntent(context, context.packageName))
                        } catch (e: Exception) {
                            openSettings()
                        }
                    },
                ) { Text("Keep the app's permissions") }
            }
        } else if (refused) {
            Text(
                "This was not switched on, because Android did not let the app see all your photos and videos and the places inside them. Without that, the app cannot tell when you take a new photo.",
                color = Rust,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.announced(),
            )
            Text(
                "To allow it, open the app's settings, tap Permissions, then Photos and videos, and choose to allow all of them. Then come back and switch this on again.",
                style = MaterialTheme.typography.bodySmall,
            )
            OutlinedButton(onClick = openSettings) { Text("Open the app's settings") }
        } else if (!allowed) {
            Hint("Switching it on asks Android to let the app see all your photos and videos, and the places inside them.")
        }
    }
}

/**
 * On the front page while "Add new photos by themselves" is on, so nobody has it on without knowing: what it does, and
 * the way to change it. When Android has taken the access away since, it says that instead, as a problem.
 */
@Composable
internal fun AutoAddLine(onSettings: () -> Unit) {
    val context = LocalContext.current
    // Read on each visit to the page: it is switched in Settings, and Android's permissions change outside the app.
    val on = remember { AutoUpload.isOn(context) }
    val stopped = remember { AutoUpload.stopped(context) }
    if (!on) return
    if (stopped) {
        Problem("New photos are no longer being added by themselves: Android has taken away the app's access to your photos.")
        OutlinedButton(modifier = Modifier.fillMaxWidth(), onClick = onSettings) { Text("Allow it again") }
    } else {
        Line("New photos are added by themselves", "Everything this phone's camera takes goes to the family album. Tap to change this.", icon = AlbumIcons.Upload, onClick = onSettings)
    }
}
