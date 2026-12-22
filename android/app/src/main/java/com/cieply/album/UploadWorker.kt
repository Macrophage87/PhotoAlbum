package com.cieply.album

import android.content.Context
import android.content.pm.ServiceInfo
import android.media.MediaMetadataRetriever
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.provider.MediaStore
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Works through the queue whether or not the app is open. Android runs it when there is a connection, and runs it
 * again later if it was cut short or the album could not be reached: a file sent twice is recognised by the album,
 * so starting one again is always safe.
 *
 * It asks to run in front, as a "data sync" service with its notification, which Android does not stop after ten
 * minutes as it does ordinary background work: a long video on a slow line needs longer. Android allows that when the
 * member has just added something with the app open; started in the background (by the camera, say) it may refuse,
 * and the sender then runs as ordinary work, which a file cut off part way survives by going to the back of the queue.
 */
class UploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    /** What Android shows while the sender runs in front, and for an expedited run on the older versions. */
    override suspend fun getForegroundInfo(): ForegroundInfo =
        ForegroundInfo(Notifier.FOREGROUND_ID, Notifier.sendingNotice(applicationContext, count(UploadQueue.get(applicationContext), ItemState.WAITING)), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val queue = UploadQueue.get(applicationContext)
        // Only one of these runs at a time, so anything marked as being sent was left by a run that was stopped.
        queue.releaseSending()
        // A sign-in the keystore could not open just now (it is kept: TokenStore.read) is tried again later.
        val store = TokenStore(applicationContext)
        val signIn = store.read() ?: return@withContext if (store.hasSignIn()) Result.retry() else Result.failure()
        if (queue.state.value.items.none { it.state == ItemState.WAITING }) {
            Notifier.clear(applicationContext)
            return@withContext Result.success()
        }
        try {
            setForeground(getForegroundInfo())
        } catch (e: Exception) {
            // Not allowed just now (started in the background on Android 12 or later): it carries on as ordinary work.
        }
        val api = AlbumApi(signIn.baseUrl, signIn.token)
        var limits: Limits? = null
        var worked = false

        /**
         * Stopped with files still to go: they wait, and the notification says they will go on their own. Stopped by
         * Android, it is Android that starts it again. Otherwise (no album, or no connection) it asks to be started
         * again itself, sooner than Android's own back-off would (which reaches hours): 30 seconds, doubling, never
         * more than five minutes. Anything the member does in the app starts it at once (see [kick]).
         */
        fun later(trouble: Boolean = true): Result {
            queue.releaseSending()
            if (trouble) setTrouble(applicationContext, true)
            Notifier.waiting(applicationContext, count(queue, ItemState.WAITING), Settings.wifiOnly(applicationContext))
            if (isStopped) return Result.retry()
            val round = inputData.getInt(ROUND, 0) + 1
            enqueue(applicationContext, ExistingWorkPolicy.APPEND_OR_REPLACE, UploadRules.retryDelaySeconds(round), round)
            return Result.success()
        }

        /** Android stopped the sender part way through this file: it goes to the back, so the others can go first. */
        fun cutOff(item: QueueItem): Result {
            queue.cutOff(item.id)
            return later(trouble = false)
        }

        while (!isStopped) {
            // What was found by "Add new photos by themselves" waits for Wi-Fi, unless the member has said mobile data
            // may be used for it. Looked at before each file: the phone may leave the Wi-Fi part way through.
            val everything = AutoUpload.mobileData(applicationContext) || !metered(applicationContext)
            val item = queue.claimNext(includeAuto = everything)
            if (item == null) {
                val held = if (everything) 0 else queue.noteHeld("Waiting for Wi-Fi. It will be added by itself then.")
                if (held > 0) {
                    // They go when the phone is next on Wi-Fi, without the app being opened.
                    waitForWifi(applicationContext)
                    // What this run could not add is still said, beside what is waiting.
                    Notifier.waiting(applicationContext, held, true, count(queue, ItemState.FAILED) + count(queue, ItemState.TOO_BIG))
                    return@withContext Result.success()
                }
                val inAlbum = count(queue, ItemState.SENT) + count(queue, ItemState.ALREADY)
                val failed = count(queue, ItemState.FAILED)
                val tooBig = count(queue, ItemState.TOO_BIG)
                // Only when this run had something to say: a run that found nothing waiting leaves the shade alone.
                if (worked) Notifier.finished(applicationContext, inAlbum, failed, tooBig) else Notifier.clear(applicationContext)
                return@withContext Result.success()
            }
            worked = true
            Notifier.sending(applicationContext, count(queue, ItemState.WAITING) + 1)
            var sentOne = false
            try {
                if (limits == null) {
                    limits = api.me().limits
                    // The album answered this phone, so any earlier "Sign in again" is out of date.
                    Notifier.signedIn(applicationContext)
                }
                val outcome = send(api, item, limits!!)
                queue.finish(item.id, outcome.state, outcome.message, outcome.photoId, outcome.albumStatus)
                // The album has it: the hold on a photo chosen in the picker is let go, as Android allows only so many.
                if (item.picked && (outcome.state == ItemState.SENT || outcome.state == ItemState.ALREADY)) CloudPick.letGo(applicationContext, Uri.parse(item.uri))
                sentOne = true
            } catch (e: AlbumException) {
                when {
                    // The sign-in is no longer good. Everything stays on the queue, and the member is asked to sign in
                    // again: once they have, the app starts the queue off again.
                    e.status == 401 -> {
                        queue.releaseSending()
                        Notifier.clear(applicationContext)
                        Notifier.signInAgain(applicationContext, count(queue, ItemState.WAITING))
                        return@withContext Result.failure()
                    }
                    // This app is too old for the album now. Everything stays on the queue; once the app is updated
                    // and opened, it starts again.
                    e.status == 426 || e.code == AlbumApi.UPDATE_NEEDED -> {
                        queue.releaseSending()
                        Notifier.clear(applicationContext)
                        Notifier.updateApp(applicationContext, count(queue, ItemState.WAITING))
                        return@withContext Result.failure()
                    }
                    // The album's storage is full: nothing more can go in until somebody makes room, so nothing is
                    // tried again and again. This file waits with the rest (it is not the file's fault), the queue
                    // screen and the notice say the album is full, and they go when the member next opens the app or
                    // adds, or with the next new photo, once there is room.
                    e.status == 507 -> {
                        queue.releaseSending()
                        setFull(applicationContext, true)
                        Notifier.albumFull(applicationContext, count(queue, ItemState.WAITING), AlbumAdmin.called())
                        return@withContext Result.success()
                    }
                    // The trip, activity or collection chosen for it has gone from the album since: it is sent again
                    // without it, and the album files it by its date. Its line says so.
                    e.status == 404 && queue.refile(item.id, e.code) -> Unit
                    // The album looked at this file and said no; its reason is the member's to read.
                    e.status in 400..499 -> queue.finish(item.id, ItemState.FAILED, e.message)
                    // The album is in trouble (or its answer could not be read). Mostly that passes, and the file
                    // waits. But if the album answers everything else and still not this file, time after time, the
                    // file is set aside so that the ones behind it can go.
                    else -> {
                        if (isStopped) return@withContext cutOff(item)
                        if (!reachable(api) || queue.stumbled(item.id) < TRIES) return@withContext later()
                        queue.finish(item.id, ItemState.FAILED, "Not added: the album could not take this file after $TRIES tries. You can try it again.")
                    }
                }
            } catch (e: TooBig) {
                queue.finish(item.id, ItemState.TOO_BIG, e.message)
            } catch (e: Refused) {
                queue.finish(item.id, ItemState.FAILED, e.message)
            } catch (e: IOException) {
                // Android stopped the sender part way (its time was up): the file goes to the back and waits.
                if (isStopped) return@withContext cutOff(item)
                // No signal, or it dropped part way. Nothing is wrong with the file: it waits.
                if (!reachable(api)) return@withContext later()
                // But one that breaks off time after time while the album can be reached is set aside in the
                // end, so the files behind it can go. A long video on a weak signal can break off several times and be
                // nothing but unlucky, so it gets a good many tries and is not called damaged.
                if (queue.stumbled(item.id) < TRIES) return@withContext later()
                queue.finish(item.id, ItemState.FAILED, "Not added: sending this file broke off $TRIES times, though the album could be reached. You can try it again, best on Wi-Fi.")
            } catch (e: SecurityException) {
                queue.finish(item.id, ItemState.FAILED, "Android no longer lets the app read this file. Allow access to photos and add it again.")
            } catch (e: Exception) {
                queue.finish(item.id, ItemState.FAILED, "Something went wrong on the phone while adding this file. Please try it again.")
            }
            // The album took one: whatever trouble there was has passed, and it had room.
            if (sentOne) {
                setTrouble(applicationContext, false)
                setFull(applicationContext, false)
                // The album-wide pages kept in memory no longer show everything (Kept.forgetPhotos).
                Kept.forgetPhotos()
            }
        }
        // Stopped by Android between two files (time is up, the connection went, or the work was replaced). What is
        // left waits for the next run. The album was not found wanting, so the queue screen does not say it was.
        later(trouble = false)
    }

    private fun count(queue: UploadQueue, state: ItemState): Int = queue.state.value.items.count { it.state == state }

    /** Whether the album answers at all just now: tells a file's own trouble from having no signal. */
    private fun reachable(api: AlbumApi): Boolean = try {
        api.me()
        true
    } catch (e: AlbumException) {
        // It answered, if only to say no. An album that is unwell for everything (a 5xx) does not count as answering.
        e.status in 1..499
    } catch (e: IOException) {
        false
    }

    /** A video the album takes the kind of, only too big or too long: the member is shown the way round by YouTube. */
    private class TooBig(message: String) : Exception(message)

    /** Something about the file itself means it is not sent; the message is for the member. */
    private class Refused(message: String) : Exception(message)

    private class Outcome(val state: ItemState, val message: String?, val photoId: String?, val albumStatus: String? = null)

    /** The file as it is read for sending, which stops the moment Android stops the sender rather than going on unseen. */
    private inner class StopWhenStopped(input: InputStream) : FilterInputStream(input) {
        override fun read(): Int {
            if (isStopped) throw IOException("Stopped")
            return super.read()
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (isStopped) throw IOException("Stopped")
            return super.read(b, off, len)
        }
    }

    private fun send(api: AlbumApi, item: QueueItem, limits: Limits): Outcome {
        val context = applicationContext
        val uri = Uri.parse(item.uri)
        val original = if (item.picked) {
            // Chosen in Android's photo picker: its place is whatever the member let the picker hand over. The
            // original is asked for first (it keeps the place on phones that allow it) and the picker's own copy
            // read otherwise; for a photo kept only in Google Photos that copy is fetched from the cloud.
            CloudPick.readable(context, uri) ?: throw Refused("The phone could not open this file. It may have been deleted, or Android no longer lets the app read it. Choose it again from Google Photos.")
        } else {
            if (!Media.mediaLocationGranted(context)) {
                throw Refused("Not added: Android is not letting the app read the location inside photos, so the album would get it without its place. Allow it in the app's permissions, then add it again.")
            }
            // The file as it is on disk. Without this Android hands over a copy with the location blanked out.
            val required = MediaStore.setRequireOriginal(uri)
            try {
                context.contentResolver.openInputStream(required)?.close() ?: throw Refused("The phone could not open this file. It may have been deleted.")
            } catch (e: java.io.FileNotFoundException) {
                throw Refused("The phone could not open this file. It may have been deleted.")
            } catch (e: UnsupportedOperationException) {
                throw Refused("Not added: Android would not hand over the original, so its location would be lost.")
            }
            required
        }

        // The file as it is now, not as it was when it was queued: one edited since is another size, and the album is
        // told the size before the file is sent.
        var bytes = item.bytes
        var lastModifiedMs = item.lastModifiedMs
        try {
            context.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    if (!cursor.isNull(0)) cursor.getLong(0).takeIf { it > 0 }?.let { bytes = it }
                    if (!cursor.isNull(1)) cursor.getLong(1).takeIf { it > 0 }?.let { lastModifiedMs = it * 1000 }
                }
            }
        } catch (e: RuntimeException) {
            // Not a file the library can describe (one from the file chooser, say): what was noted when it was queued stands.
        }

        val mime = context.contentResolver.getType(uri)
        var durationMs: Long? = null
        if (item.video) {
            try {
                val retriever = MediaMetadataRetriever()
                try {
                    retriever.setDataSource(context, uri)
                    durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                } finally {
                    retriever.release()
                }
            } catch (e: Exception) {
                // A length the phone cannot read is left for the album to judge.
            }
        }
        Helpers.refusal(mime, bytes, durationMs, limits)?.let {
            if (Helpers.needsYouTube(mime, bytes, durationMs, limits)) throw TooBig(it) else throw Refused(it)
        }

        // Ask before sending: a photo the album has need not cross the mobile network again to be recognised.
        val digest = MessageDigest.getInstance("SHA-256")
        // Counted as it is read: this is the size the file really is, whatever the library last heard.
        var counted = 0L
        Media.open(context, original).use { input ->
            val buffer = ByteArray(1 shl 16)
            while (true) {
                if (isStopped) throw IOException("Stopped")
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
                counted += read
            }
        }
        val have = api.have(Helpers.hex(digest.digest()))
        if (have != null) {
            // Nothing is sent. The member's own is still put where they chose, as sending it again would have done;
            // somebody else's is left where it is.
            val wanted = item.tripId != null || item.outingId != null || item.collectionId != null
            val put = have.mine && wanted && try {
                api.file(listOf(have.photoId), item.tripId, item.outingId, item.collectionId).filed > 0
            } catch (e: AlbumException) {
                false
            }
            val note = listOfNotNull(
                if (have.mine) null else "Added by someone else in the family.",
                if (wanted && !put) "It was left where it already is in the album." else null,
            ).joinToString(" ").ifEmpty { null }
            // Not marked as read yet, whatever the album said: the queue screen asks it next, and that answer also
            // says which trip it is on. Marked as read now, its line would say "Not on a trip yet" until then.
            return Outcome(ItemState.ALREADY, note, have.photoId, "PENDING")
        }

        val result = api.upload(
            open = { StopWhenStopped(Media.open(context, original)) },
            fileName = item.name,
            mime = mime ?: "application/octet-stream",
            bytes = counted,
            lastModifiedMs = lastModifiedMs,
            attempt = item.attempts,
            tripId = item.tripId,
            outingId = item.outingId,
            collectionId = item.collectionId,
        )
        // Not "ready" yet: the album reads it next, and the queue screen asks how that went (UploadCheck, in UploadScreens.kt).
        // One from Google Photos that had its place when it was chosen, and lost it since: said, never silent.
        val placeLost = item.picked && item.note == null && !item.video && !CloudPick.hasPlace(context, original)
        val said = if (placeLost) GOOGLE_PHOTOS_NO_PLACE else null
        return Outcome(if (result.duplicate) ItemState.ALREADY else ItemState.SENT, said, result.photoId, "PENDING")
    }

    companion object {
        /** How many times sending one file may break off, with the album in reach, before it is set aside. */
        private const val TRIES = 6
        private const val NAME = "uploads"
        private const val WIFI = "uploads-wifi"

        /** Whether the connection in use is one that may cost by the amount sent (mobile data, mostly). */
        private fun metered(context: Context): Boolean = try {
            context.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered ?: true
        } catch (e: RuntimeException) {
            true
        }

        /**
         * Asks Android to start the queue again once the phone is on Wi-Fi, for what is waiting for that. The short
         * wait first keeps it from going round and round should Android and the sender ever disagree about what
         * Wi-Fi is.
         */
        private fun waitForWifi(context: Context) {
            val request = OneTimeWorkRequestBuilder<WifiKick>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
                .setInitialDelay(2, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(WIFI, ExistingWorkPolicy.REPLACE, request)
        }

        /**
         * Says there is something to send, and starts the sender now. A run in progress is appended to rather than
         * replaced: it may already have looked for more and found none, and what was added after that look must not
         * be left behind. But one only waiting (to try again after trouble, or for its connection) is replaced, so it
         * starts at once: the member who taps "Add" or "Try again", or opens the app, is not kept waiting on a timer.
         * Asked on a thread of its own, since finding out which it is reads WorkManager's database.
         */
        fun kick(context: Context) {
            val app = context.applicationContext
            starter.execute {
                val running = try {
                    WorkManager.getInstance(app).getWorkInfosForUniqueWork(NAME).get().any { it.state == WorkInfo.State.RUNNING }
                } catch (e: Exception) {
                    true
                }
                enqueue(app, if (running) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE)
            }
        }

        /** One at a time, in the order asked, so two quick kicks cannot cross. */
        private val starter = Executors.newSingleThreadExecutor()

        /**
         * Starts over under the rule as it is now, after the member changes "Wi-Fi only": work already waiting keeps
         * the rule it was given. A file cut off part way is sent again from its start, which the album recognises.
         */
        fun restart(context: Context) = enqueue(context, ExistingWorkPolicy.REPLACE)

        /**
         * `afterSeconds` above 0 is a try again after trouble (the `round`th in a row). Otherwise it is asked to run
         * at once and in front ("expedited"); Android runs it as ordinary work when the app has used up its allowance.
         */
        private fun enqueue(context: Context, policy: ExistingWorkPolicy, afterSeconds: Long = 0, round: Int = 0) {
            val network = if (Settings.wifiOnly(context)) NetworkType.UNMETERED else NetworkType.CONNECTED
            val builder = OneTimeWorkRequestBuilder<UploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(network).build())
                // Only for when Android itself stops a run; tries again after trouble are timed by later() above.
                .setBackoffCriteria(BackoffPolicy.LINEAR, UploadRules.FIRST_RETRY_SECONDS, TimeUnit.SECONDS)
                .setInputData(workDataOf(ROUND to round))
            if (afterSeconds > 0) builder.setInitialDelay(afterSeconds, TimeUnit.SECONDS)
            else builder.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, policy, builder.build())
        }

        private const val ROUND = "round"
        private const val PREFS = "upload-worker"
        private const val TROUBLE = "trouble"
        private const val FULL = "full"

        /** Whether the last try could not reach the album (or the album was unwell): for the queue screen to say. */
        fun trouble(context: Context): Boolean =
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(TROUBLE, false)

        private fun setTrouble(context: Context, on: Boolean) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (prefs.getBoolean(TROUBLE, false) != on) prefs.edit().putBoolean(TROUBLE, on).apply()
        }

        /** Whether the album said at the last try that it is full: for the queue screen to say. */
        fun full(context: Context): Boolean =
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(FULL, false)

        private fun setFull(context: Context, on: Boolean) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (prefs.getBoolean(FULL, false) != on) prefs.edit().putBoolean(FULL, on).apply()
        }

        /** Whether the phone has a working connection now, and whether it costs by the amount (mobile data, mostly). */
        fun connection(context: Context): Pair<Boolean, Boolean> = try {
            val manager = context.getSystemService(ConnectivityManager::class.java)
            val network = manager?.activeNetwork
            val caps = network?.let { manager.getNetworkCapabilities(it) }
            val online = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            online to (manager?.isActiveNetworkMetered ?: true)
        } catch (e: RuntimeException) {
            // Cannot tell: taken to be connected, so the screen does not say "no internet" untruly.
            true to true
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(NAME)
            WorkManager.getInstance(context).cancelUniqueWork(WIFI)
            Notifier.clear(context)
            // Signed out, or adding stopped: what the last try found no longer stands.
            setTrouble(context, false)
            setFull(context, false)
        }
    }
}

/**
 * Run by Android when the phone is on Wi-Fi, for the photos found by "Add new photos by themselves" that were waiting
 * for it: it only starts the queue off again, so there is still one sender working through the queue at a time.
 */
class WifiKick(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        UploadWorker.kick(applicationContext)
        return Result.success()
    }
}
