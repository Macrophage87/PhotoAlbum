package com.cieply.album

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * The recording as it stands, for the screens and the notification. It is kept in a file, a line at a time as each
 * thing happens (see Route), so that closing the app, or Android stopping it, loses nothing already recorded.
 */
object Recorder {
    /** What the screens show: whether it is going, how far and for how long, and how sure the last position was. */
    data class Status(
        val state: RecordingState,
        val startedAt: Long,
        val activeMs: Long,
        val runningSince: Long?,
        val distanceM: Double,
        val points: Int,
        /** The last position kept in the current stretch: the next one is measured from it. Null after a pause. */
        val last: Fix?,
        val first: Fix?,
        val endedAt: Long?,
    ) {
        fun activeMsAt(now: Long): Long = activeMs + (runningSince?.let { maxOf(0L, now - it) } ?: 0L)
    }

    private val _status = MutableStateFlow<Status?>(null)
    val status: StateFlow<Status?> = _status

    /** How sure the phone's last position was, in metres, or null before the first one. */
    val accuracy = MutableStateFlow<Float?>(null)

    /** Set when the recording's notification is tapped, for the app to open on the recording. */
    val opened = MutableStateFlow(false)

    /** Set when the notification's Stop is tapped: the app opens on the recording and asks before stopping it. */
    val askStop = MutableStateFlow(false)

    /** Set when a recording was stopped by itself for going on too long. */
    val capped = MutableStateFlow(false)

    /** Set when something recorded could not be written down, which means the phone's storage is full. */
    val full = MutableStateFlow(false)

    /** Set while a recording is going but Location is turned off on the phone, so nothing is being recorded. */
    val locationOff = MutableStateFlow(false)

    private var loaded = false

    /**
     * Set when the recording was cut short by the phone and not by the member (the app was stopped while recording,
     * or Android would not let the recording carry on in the background): it is taken up again, as a new stretch,
     * the next time the recording is started with nothing else asked. It is written in the file too (an "auto"
     * pause), since the app has often been stopped altogether by the time the member taps "Tap to carry on".
     */
    private var interrupted = false

    /** Whether the recording was cut short by the phone and is waiting to be taken up again. */
    @Synchronized
    fun wasInterrupted(): Boolean = interrupted && _status.value?.state == RecordingState.PAUSED

    fun file(context: Context): File = File(context.filesDir, "recording.txt")

    /**
     * Reads the file once per process, so that a recording begun before the app was closed is found again.
     *
     * A file that says "recording" when it is first read was being recorded when the phone stopped the app: nobody
     * has been recording since. That stretch is closed at the last thing written down, so the time the app was gone
     * is not counted as time spent recording, and no straight line is drawn from where it stopped to where it is
     * taken up again.
     */
    @Synchronized
    fun load(context: Context) {
        if (loaded) return
        loaded = true
        val read = reload(context) ?: return
        if (read.state != RecordingState.RECORDING) {
            // Paused by the phone before the app was stopped: still waiting to be taken up again.
            interrupted = read.state == RecordingState.PAUSED && read.interrupted
            return
        }
        val at = read.lastAt
        // On a line of its own, in case the last line was cut short when the app was stopped.
        append(context, "\n" + Route.autoPauseLine(at))
        _status.value = _status.value?.copy(state = RecordingState.PAUSED, activeMs = read.activeMsAt(at), runningSince = null, last = null)
        interrupted = true
    }

    @Synchronized
    private fun reload(context: Context): Recorded? {
        val f = file(context)
        val read = try {
            if (f.exists()) Route.read(f.readText()) else null
        } catch (e: IOException) {
            null
        }
        _status.value = read?.let {
            Status(
                state = it.state,
                startedAt = it.startedAt,
                activeMs = it.activeMs,
                runningSince = it.runningSince,
                distanceM = it.distanceM,
                points = it.points,
                last = if (it.state == RecordingState.RECORDING) it.segments.lastOrNull()?.lastOrNull() else null,
                first = it.first,
                endedAt = it.endedAt,
            )
        }
        return read
    }

    /** Everything recorded, read from the file: for sending. */
    fun recorded(context: Context): Recorded? {
        val f = file(context)
        return try {
            if (f.exists()) Route.read(f.readText()) else null
        } catch (e: IOException) {
            null
        }
    }

    /**
     * Writes one line down. False when it could not be written (the phone is full): the recording goes on in memory
     * all the same, so pausing and stopping still work, and `full` tells the screen to say so.
     */
    private fun append(context: Context, line: String): Boolean = try {
        FileOutputStream(file(context), true).use { it.write((line + "\n").toByteArray(Charsets.UTF_8)) }
        full.value = false
        true
    } catch (e: IOException) {
        full.value = true
        false
    }

    @Synchronized
    fun begin(context: Context, now: Long) {
        try {
            file(context).writeText(Route.startLine(now) + "\n")
            full.value = false
        } catch (e: IOException) {
            // The phone is full: nothing is started, and the screen says why.
            full.value = true
        }
        capped.value = false
        askStop.value = false
        accuracy.value = null
        locationOff.value = false
        interrupted = false
        loaded = true
        reload(context)
    }

    /**
     * Pauses. `byPhone` is for a pause the member did not ask for: it is taken up again when it next can be. The
     * member's own pause stays paused until they say otherwise, also when it comes on top of one the phone made.
     */
    @Synchronized
    fun pause(context: Context, now: Long, byPhone: Boolean = false) {
        val s = _status.value ?: return
        if (s.state == RecordingState.PAUSED && interrupted && !byPhone) {
            interrupted = false
            append(context, Route.pauseLine(now))
            return
        }
        if (s.state != RecordingState.RECORDING) return
        interrupted = byPhone
        append(context, if (byPhone) Route.autoPauseLine(now) else Route.pauseLine(now))
        _status.value = s.copy(state = RecordingState.PAUSED, activeMs = s.activeMsAt(now), runningSince = null, last = null)
    }

    @Synchronized
    fun resume(context: Context, now: Long) {
        val s = _status.value ?: return
        if (s.state != RecordingState.PAUSED) return
        interrupted = false
        append(context, Route.resumeLine(now))
        _status.value = s.copy(state = RecordingState.RECORDING, runningSince = now, last = null)
    }

    @Synchronized
    fun stop(context: Context, now: Long) {
        val s = _status.value ?: return
        if (s.state == RecordingState.STOPPED) return
        interrupted = false
        askStop.value = false
        append(context, Route.stopLine(now))
        _status.value = s.copy(state = RecordingState.STOPPED, activeMs = s.activeMsAt(now), runningSince = null, last = null, endedAt = now)
    }

    /** Writes a kept position down at once, and counts it. */
    @Synchronized
    fun add(context: Context, fix: Fix) {
        val s = _status.value ?: return
        if (s.state != RecordingState.RECORDING) return
        append(context, Route.fixLine(fix))
        val step = s.last?.let { Route.metres(it, fix) } ?: 0.0
        _status.value = s.copy(distanceM = s.distanceM + step, points = s.points + 1, last = fix, first = s.first ?: fix)
    }

    /** The recording is done with: sent to the album, or thrown away. */
    @Synchronized
    fun discard(context: Context) {
        file(context).delete()
        _status.value = null
        capped.value = false
        askStop.value = false
        accuracy.value = null
        full.value = false
        locationOff.value = false
        interrupted = false
    }
}

/**
 * Records an activity's route while the app is closed or the phone is in a pocket: it listens to the phone's GPS,
 * keeps the positions worth keeping (FixFilter), and writes each one down as it comes. Its notification says how far
 * and how long, with Pause or Resume, and Stop. It runs only while a recording is going or paused.
 */
class RecordingService : Service(), LocationListener {
    private val filter = FixFilter()
    private var listening = false
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastPosted = 0L

    /** When the recording was last seen to be paused, for stopping one left paused too long. 0 while it is not. */
    private var pausedSince = 0L
    private val handler = Handler(Looper.getMainLooper())

    /** Looks at the clock even when no position comes (indoors, Location off, or paused), so the cap always holds. */
    private val capCheck = Runnable { if (!capReached(System.currentTimeMillis())) scheduleCap() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        channel()
        Recorder.load(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val now = System.currentTimeMillis()
        when (intent?.action) {
            START -> if (Recorder.status.value?.state.let { it == null || it == RecordingState.STOPPED }) Recorder.begin(this, now)
            // The member's own pause: it stays paused until they say otherwise.
            PAUSE -> Recorder.pause(this, now)
            RESUME -> Recorder.resume(this, now)
            STOP -> Recorder.stop(this, now)
            // Nothing asked: started again by Android after it stopped the app, or by the app on finding a recording
            // with nothing recording it. One the phone cut short is taken up again from here, as a new stretch.
            null -> if (Recorder.wasInterrupted()) Recorder.resume(this, now)
        }
        val state = Recorder.status.value?.state
        if (state == null || state == RecordingState.STOPPED) {
            // Shown and taken down at once: a service started in front that never shows its notification is an error
            // to Android, even when it has nothing left to do.
            post()
            finish()
            clearPausedNotice(this)
            return START_NOT_STICKY
        }
        // Android requires the notification promptly once the service is started in front.
        if (!post()) {
            // Not allowed to stay in front (started again by Android while the app was closed, say). What was recorded
            // is kept, paused, and the member is told, so the rest of the route is not lost without their knowing.
            if (state == RecordingState.RECORDING) {
                Recorder.pause(this, now, byPhone = true)
                pausedNotice(this)
            }
            finish()
            return START_NOT_STICKY
        }
        clearPausedNotice(this)
        if (state == RecordingState.RECORDING) {
            pausedSince = 0L
            listen()
        }
        // Looked at again: listening pauses the recording itself when the app may no longer use the phone's location.
        if (Recorder.status.value?.state != RecordingState.RECORDING) {
            if (pausedSince == 0L) pausedSince = now
            quiet()
        }
        scheduleCap()
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(capCheck)
        quiet()
        super.onDestroy()
    }

    /**
     * Stops a recording that has gone on as long as it may, or been left paused that long; true when it did. The
     * service and its notification would otherwise stay for as long as the phone is on.
     */
    private fun capReached(now: Long): Boolean {
        val s = Recorder.status.value ?: return false
        val over = when (s.state) {
            RecordingState.RECORDING -> Route.overCap(s.activeMsAt(now))
            RecordingState.PAUSED -> pausedSince > 0L && Route.overCap(now - pausedSince)
            RecordingState.STOPPED -> false
        }
        if (!over) return false
        Recorder.capped.value = true
        Recorder.stop(this, now)
        finish()
        return true
    }

    private fun scheduleCap() {
        handler.removeCallbacks(capCheck)
        val s = Recorder.status.value ?: return
        val now = System.currentTimeMillis()
        // Paused from somewhere that did not note when: counted from now, or the clock would be looked at every second.
        if (s.state == RecordingState.PAUSED && pausedSince == 0L) pausedSince = now
        val left = when (s.state) {
            RecordingState.RECORDING -> Route.CAP_MS - s.activeMsAt(now)
            RecordingState.PAUSED -> Route.CAP_MS - (now - pausedSince)
            RecordingState.STOPPED -> return
        }
        // Looked at again at least every quarter of an hour: this timer does not run while the phone sleeps.
        handler.postDelayed(capCheck, left.coerceIn(1_000L, 15 * 60_000L))
    }

    private fun finish() {
        handler.removeCallbacks(capCheck)
        quiet()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun listen() {
        if (listening) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            Recorder.pause(this, System.currentTimeMillis())
            post()
            return
        }
        val lm = getSystemService(LocationManager::class.java) ?: return
        filter.resumeFrom(Recorder.status.value?.last)
        try {
            // Every two seconds at most: plenty for a walk or a drive, and gentle on the battery.
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 0f, this, Looper.getMainLooper())
            listening = true
            val off = !lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
            if (off != Recorder.locationOff.value) {
                Recorder.locationOff.value = off
                post()
            }
        } catch (e: SecurityException) {
            Recorder.pause(this, System.currentTimeMillis())
            post()
            return
        } catch (e: IllegalArgumentException) {
            // A phone without GPS: nothing to listen to.
            return
        }
        // The processor is kept awake so that positions are written down with the screen off; never past the cap.
        if (wakeLock == null) {
            wakeLock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "album:recording")?.apply {
                setReferenceCounted(false)
                acquire(Route.CAP_MS)
            }
        }
    }

    private fun quiet() {
        if (listening) {
            getSystemService(LocationManager::class.java)?.removeUpdates(this)
            listening = false
        }
        Recorder.locationOff.value = false
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    override fun onLocationChanged(location: Location) {
        val fix = Fix(
            t = location.time,
            lat = location.latitude,
            lng = location.longitude,
            ele = if (location.hasAltitude()) location.altitude else null,
            accuracy = if (location.hasAccuracy()) location.accuracy else null,
        )
        Recorder.accuracy.value = fix.accuracy
        // A position has come, so Location is on, whatever was last heard.
        if (Recorder.locationOff.value) {
            Recorder.locationOff.value = false
            lastPosted = 0L
        }
        // When the phone is full the position is counted but not written down, and the screen says so.
        if (filter.judge(fix) == FixFilter.Verdict.KEEP) Recorder.add(this, fix)
        val now = System.currentTimeMillis()
        if (capReached(now)) return
        // The notification says how far it has come, every quarter of a minute or so.
        if (now - lastPosted > 15_000) post()
    }

    // Location turned off on the phone part way: no positions come, and nothing else would say why. The notification
    // and the screen say so until it is turned on again.
    override fun onProviderEnabled(provider: String) {
        if (provider != LocationManager.GPS_PROVIDER || !listening) return
        Recorder.locationOff.value = false
        post()
    }

    override fun onProviderDisabled(provider: String) {
        if (provider != LocationManager.GPS_PROVIDER || !listening) return
        Recorder.locationOff.value = true
        Recorder.accuracy.value = null
        post()
    }

    @Deprecated("Deprecated in Android")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

    private fun channel() {
        val channel = NotificationChannel(CHANNEL, "Recording a route", NotificationManager.IMPORTANCE_LOW)
        channel.description = "Shows while a route is being recorded, with buttons to pause and stop it."
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    private fun action(name: String, code: Int): PendingIntent = PendingIntent.getService(
        this,
        code,
        Intent(this, RecordingService::class.java).setAction(name),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun build(): Notification {
        val s = Recorder.status.value
        val now = System.currentTimeMillis()
        val recording = s?.state == RecordingState.RECORDING
        val noLocation = recording && Recorder.locationOff.value
        val soFar = s?.let { "${Route.distanceLine(it.distanceM)} · ${Route.durationLine(it.activeMsAt(now))}" } ?: ""
        val builder = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_route)
            .setContentTitle(if (noLocation) "Location is turned off" else if (recording) "Recording your route" else "Recording paused")
            .setContentText(if (noLocation) "Nothing is being recorded. Turn Location on to carry on." else soFar)
            .setContentIntent(openRecording(this))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, if (recording) "Pause" else "Resume", action(if (recording) PAUSE else RESUME, 1))
            // Stop is asked about first, in the app: a tap in the shade by mistake would end the route for good.
            .addAction(0, "Stop", askStop(this))
        if (recording && s != null && !noLocation) {
            // The clock in the notification counts the time spent recording, pauses left out.
            builder.setWhen(now - s.activeMsAt(now)).setShowWhen(true).setUsesChronometer(true)
        } else {
            builder.setShowWhen(false)
        }
        return builder.build()
    }

    /** Puts the notification up and keeps the service in front; false when Android would not allow that. */
    private fun post(): Boolean {
        lastPosted = System.currentTimeMillis()
        return try {
            startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            true
        } catch (e: RuntimeException) {
            false
        }
    }

    companion object {
        private const val CHANNEL = "recording"
        private const val ID = 3
        private const val PAUSED_CHANNEL = "recording-paused"
        private const val PAUSED_ID = 4
        private const val ASK_STOP_CODE = 7
        private const val START = "com.cieply.album.record.START"
        private const val PAUSE = "com.cieply.album.record.PAUSE"
        private const val RESUME = "com.cieply.album.record.RESUME"
        private const val STOP = "com.cieply.album.record.STOP"

        /** Put on the notification's link into the app, so the app opens on the recording. */
        const val OPEN_RECORDING = "com.cieply.album.record.OPEN"

        /**
         * Opens the app on the recording. Its own request number: the link the sending notification uses is to the
         * same screen of the app, and Android would otherwise treat the two as one and drop this one's "open on the
         * recording".
         */
        private fun openRecording(context: Context): PendingIntent = PendingIntent.getActivity(
            context,
            ID,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(OPEN_RECORDING, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        /** Put on the link behind the notification's Stop, so the app opens on the recording asking "Stop recording?". */
        const val ASK_STOP = "com.cieply.album.record.ASK_STOP"

        /** Opens the app on the recording with "Stop recording?" showing. Its own request number, as above. */
        private fun askStop(context: Context): PendingIntent = PendingIntent.getActivity(
            context,
            ASK_STOP_CODE,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(OPEN_RECORDING, true).putExtra(ASK_STOP, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        /**
         * Notes what a link into the app asked for; for the app to call with each one it is opened by. True when it
         * was one of the recording's.
         */
        fun opened(intent: Intent?): Boolean {
            if (intent?.getBooleanExtra(OPEN_RECORDING, false) != true) return false
            Recorder.opened.value = true
            asksStop(intent)
            return true
        }

        /** Notes that a link into the app was the notification's Stop. */
        fun asksStop(intent: Intent?) {
            if (intent?.getBooleanExtra(ASK_STOP, false) != true) return
            // Android hands the same link back when the app is reopened from the recent apps list: that is not a
            // fresh tap on Stop, and must not ask again.
            if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
            // Asked once: not again when the screen is turned.
            intent.removeExtra(ASK_STOP)
            Recorder.askStop.value = true
        }

        /**
         * An ordinary notification, for when the phone would not let the recording carry on in the background: the
         * recording's own notification cannot be shown then, and without this nothing would say it had paused.
         * Tapping it opens the app on the recording, which takes it up again.
         */
        private fun pausedNotice(context: Context) {
            if (!Notifier.allowed(context)) return
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            // Not a quiet one: it is worth a sound to know the route has stopped being recorded.
            val channel = NotificationChannel(PAUSED_CHANNEL, "Recording paused", NotificationManager.IMPORTANCE_DEFAULT)
            channel.description = "Tells you when the phone has paused a route recording by itself."
            manager.createNotificationChannel(channel)
            val notice = NotificationCompat.Builder(context, PAUSED_CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_route)
                .setContentTitle("Recording paused")
                .setContentText("Tap to carry on.")
                .setContentIntent(openRecording(context))
                .setAutoCancel(true)
                .build()
            try {
                manager.notify(PAUSED_ID, notice)
            } catch (e: SecurityException) {
                // Notifications were turned off between the check and the call: the app still shows it as paused.
            }
        }

        private fun clearPausedNotice(context: Context) {
            context.getSystemService(NotificationManager::class.java)?.cancel(PAUSED_ID)
        }

        private fun inFront(context: Context, action: String?): Boolean = try {
            ContextCompat.startForegroundService(context, Intent(context, RecordingService::class.java).setAction(action))
            true
        } catch (e: RuntimeException) {
            false
        }

        /** Starts a new recording. Call only from the screen, with location allowed. */
        fun start(context: Context): Boolean = inFront(context, START)

        fun resume(context: Context): Boolean = inFront(context, RESUME)

        /** Takes up a recording found in its file with no service running (the phone stopped the app). */
        fun carryOn(context: Context): Boolean = inFront(context, null)

        fun pause(context: Context) {
            try {
                context.startService(Intent(context, RecordingService::class.java).setAction(PAUSE))
            } catch (e: RuntimeException) {
                Recorder.pause(context, System.currentTimeMillis())
            }
        }

        /**
         * Stops whatever recording there is, going or paused; with none, does nothing. Safe to call at any time,
         * from the Stop button or on signing out: what was recorded stays on the phone until it is added to a trip
         * or thrown away (Recorder.discard).
         */
        fun stop(context: Context) {
            Recorder.load(context)
            clearPausedNotice(context)
            val state = Recorder.status.value?.state
            if (state == null || state == RecordingState.STOPPED) return
            try {
                context.startService(Intent(context, RecordingService::class.java).setAction(STOP))
            } catch (e: RuntimeException) {
                // The app is in the background and may not start the service: it is stopped in the file all the same.
                Recorder.stop(context, System.currentTimeMillis())
            }
        }
    }
}
