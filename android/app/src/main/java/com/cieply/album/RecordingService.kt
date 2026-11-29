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
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.io.File
import java.io.FileOutputStream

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

    /** Set when a recording was stopped by itself for going on too long. */
    val capped = MutableStateFlow(false)

    private var loaded = false

    fun file(context: Context): File = File(context.filesDir, "recording.txt")

    /** Reads the file once per process, so that a recording begun before the app was closed is found again. */
    @Synchronized
    fun load(context: Context) {
        if (loaded) return
        loaded = true
        reload(context)
    }

    @Synchronized
    private fun reload(context: Context) {
        val f = file(context)
        val read = if (f.exists()) Route.read(f.readText()) else null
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
    }

    /** Everything recorded, read from the file: for sending. */
    fun recorded(context: Context): Recorded? {
        val f = file(context)
        return if (f.exists()) Route.read(f.readText()) else null
    }

    private fun append(context: Context, line: String) {
        FileOutputStream(file(context), true).use { it.write((line + "\n").toByteArray(Charsets.UTF_8)) }
    }

    @Synchronized
    fun begin(context: Context, now: Long) {
        file(context).writeText(Route.startLine(now) + "\n")
        capped.value = false
        accuracy.value = null
        loaded = true
        reload(context)
    }

    @Synchronized
    fun pause(context: Context, now: Long) {
        val s = _status.value ?: return
        if (s.state != RecordingState.RECORDING) return
        append(context, Route.pauseLine(now))
        _status.value = s.copy(state = RecordingState.PAUSED, activeMs = s.activeMsAt(now), runningSince = null, last = null)
    }

    @Synchronized
    fun resume(context: Context, now: Long) {
        val s = _status.value ?: return
        if (s.state != RecordingState.PAUSED) return
        append(context, Route.resumeLine(now))
        _status.value = s.copy(state = RecordingState.RECORDING, runningSince = now, last = null)
    }

    @Synchronized
    fun stop(context: Context, now: Long) {
        val s = _status.value ?: return
        if (s.state == RecordingState.STOPPED) return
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
        accuracy.value = null
    }
}

/**
 * Records an outing's route while the app is closed or the phone is in a pocket: it listens to the phone's GPS,
 * keeps the positions worth keeping (FixFilter), and writes each one down as it comes. Its notification says how far
 * and how long, with Pause or Resume, and Stop. It runs only while a recording is going or paused.
 */
class RecordingService : Service(), LocationListener {
    private val filter = FixFilter()
    private var listening = false
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastPosted = 0L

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
            PAUSE -> Recorder.pause(this, now)
            RESUME -> Recorder.resume(this, now)
            STOP -> Recorder.stop(this, now)
        }
        val state = Recorder.status.value?.state
        if (state == null || state == RecordingState.STOPPED) {
            // Shown and taken down at once: a service started in front that never shows its notification is an error
            // to Android, even when it has nothing left to do.
            post()
            finish()
            return START_NOT_STICKY
        }
        // Android requires the notification promptly once the service is started in front.
        if (!post()) {
            // Not allowed to stay in front (started again by Android while the app was closed, say). What was recorded
            // is kept, paused, for the member to take up again from the app.
            Recorder.pause(this, now)
            finish()
            return START_NOT_STICKY
        }
        if (state == RecordingState.RECORDING) listen() else quiet()
        return START_STICKY
    }

    override fun onDestroy() {
        quiet()
        super.onDestroy()
    }

    private fun finish() {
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
        if (filter.judge(fix) == FixFilter.Verdict.KEEP) {
            try {
                Recorder.add(this, fix)
            } catch (e: java.io.IOException) {
                // The phone is full: the position is lost, and the recording goes on.
            }
        }
        val now = System.currentTimeMillis()
        val s = Recorder.status.value
        if (s != null && Route.overCap(s.activeMsAt(now))) {
            Recorder.capped.value = true
            Recorder.stop(this, now)
            finish()
            return
        }
        // The notification says how far it has come, every quarter of a minute or so.
        if (now - lastPosted > 15_000) post()
    }

    // Overridden, as Android 10 still requires of every listener.
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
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
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(OPEN_RECORDING, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_route)
            .setContentTitle(if (recording) "Recording your route" else "Route paused")
            .setContentText(s?.let { "${Route.distanceLine(it.distanceM)} · ${Route.durationLine(it.activeMsAt(now))}" } ?: "")
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, if (recording) "Pause" else "Resume", action(if (recording) PAUSE else RESUME, 1))
            .addAction(0, "Stop", action(STOP, 2))
        if (recording && s != null) {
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
        private const val START = "com.cieply.album.record.START"
        private const val PAUSE = "com.cieply.album.record.PAUSE"
        private const val RESUME = "com.cieply.album.record.RESUME"
        private const val STOP = "com.cieply.album.record.STOP"

        /** Put on the notification's link into the app, so the app opens on the recording. */
        const val OPEN_RECORDING = "com.cieply.album.record.OPEN"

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

        fun stop(context: Context) {
            try {
                context.startService(Intent(context, RecordingService::class.java).setAction(STOP))
            } catch (e: RuntimeException) {
                Recorder.stop(context, System.currentTimeMillis())
            }
        }
    }
}
