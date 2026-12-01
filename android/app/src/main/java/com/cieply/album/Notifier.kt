package com.cieply.album

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The notification about adding photos to the album: how it is going, and how it ended. It is only a sign. Adding
 * does not depend on it, so a member who says no to notifications loses nothing but the sign. A second one asks the
 * member to sign in again when the album no longer accepts this phone.
 */
object Notifier {
    private const val CHANNEL = "uploads"

    /** The notices that need the member to do something (some not added, sign in again): these are heard and seen. */
    private const val NEEDS_YOU = "uploads-needs-you"
    private const val ID = 1

    /** Its own number, so that "Sign in again" stays until it is dealt with, whatever else is shown. (2 and 3 are taken.) */
    private const val SIGN_IN_ID = 5

    /**
     * The notice while files are going. Its own number, because Android takes it away when the sender stops running
     * in front, which must not take "All added" or "Waiting" with it.
     */
    const val FOREGROUND_ID = 6

    /** "Update the app", and "new photos are no longer added by themselves": each stays until it is dealt with. */
    private const val UPDATE_ID = 7
    private const val AUTO_STOPPED_ID = 8

    /** The permission to ask for before the first send, on the Android versions that ask at all. */
    val permission: String? = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.POST_NOTIFICATIONS else null

    fun allowed(context: Context): Boolean {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        return Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }

    private fun channel(context: Context) {
        // Low importance: it sits in the shade without a sound, as a progress bar should.
        val channel = NotificationChannel(CHANNEL, "Adding to the album", NotificationManager.IMPORTANCE_LOW)
        channel.description = "Shows how many photos and videos are still to be added to the album."
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
        // Usual importance: a sound and a pop-up, so that photos not added, or a phone signed out, are not missed in
        // the quiet part of the shade.
        val needsYou = NotificationChannel(NEEDS_YOU, "Adding needs you", NotificationManager.IMPORTANCE_DEFAULT)
        needsYou.description = "Says when some photos could not be added, or when the app needs you to sign in again."
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(needsYou)
    }

    private fun builder(context: Context, title: String, text: String, needsYou: Boolean = false): NotificationCompat.Builder {
        channel(context)
        val open = PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(context, if (needsYou) NEEDS_YOU else CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_upload)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
    }

    private fun show(context: Context, builder: NotificationCompat.Builder, id: Int = ID) {
        if (!allowed(context)) return
        try {
            NotificationManagerCompat.from(context).notify(id, builder.build())
        } catch (e: SecurityException) {
            // Taken away between the check and the call: nothing is shown, and nothing else changes.
        }
    }

    private fun sendingBuilder(context: Context, left: Int) =
        builder(context, "Adding to the album", Helpers.progressLine(left)).setOngoing(true).setProgress(0, 0, true)

    /** While files are going: the same notice the sender runs in front with (see UploadWorker). */
    fun sending(context: Context, left: Int) = show(context, sendingBuilder(context, left), FOREGROUND_ID)

    /** The notice Android shows while the sender runs in front. Built whether or not notifications are allowed. */
    fun sendingNotice(context: Context, left: Int): Notification = sendingBuilder(context, left).build()

    /**
     * Stopped part way with files still to go: no connection, or Android called time. They go on their own later.
     * `notAdded` is how many others ended without being added, so that this does not hide that some did.
     */
    fun waiting(context: Context, left: Int, wifiOnly: Boolean, notAdded: Int = 0) {
        val title = if (wifiOnly) "Waiting for Wi-Fi" else "Waiting for a connection"
        val others = when (notAdded) {
            0 -> ""
            1 -> " 1 other was not added: open the app to see why."
            else -> " $notAdded others were not added: open the app to see why."
        }
        val text = "${Helpers.progressLine(left)}. They will be added on their own.$others"
        val builder = builder(context, if (notAdded > 0) "$title, with some not added" else title, text, needsYou = notAdded > 0)
        // Two sentences do not fit on the one line a notification shows closed.
        if (notAdded > 0) builder.setStyle(NotificationCompat.BigTextStyle().bigText(text))
        stopSending(context)
        show(context, builder)
    }

    /**
     * The album's storage is full: nothing more can be added until `admin` makes room. What is waiting stays on the
     * phone, and goes when the app is next opened once there is room.
     */
    fun albumFull(context: Context, left: Int, admin: String) {
        val text = "${Helpers.progressLine(left)}. Nothing more can be added until $admin makes room. Nothing is lost: once there is room, open the app and they will be added."
        stopSending(context)
        show(context, builder(context, "The album is full", text, needsYou = true).setStyle(NotificationCompat.BigTextStyle().bigText(text)))
    }

    /** Nothing left to send. */
    fun finished(context: Context, inAlbum: Int, failed: Int, tooBig: Int) {
        stopSending(context)
        show(
            context,
            builder(context, if (failed + tooBig > 0) "Finished, with some not added" else "All added to the album", Helpers.finishedLine(inAlbum, failed, tooBig), needsYou = failed + tooBig > 0)
                .setAutoCancel(true),
        )
    }

    private fun stopSending(context: Context) = NotificationManagerCompat.from(context).cancel(FOREGROUND_ID)

    /**
     * The album no longer accepts this phone's sign-in, found out while adding photos in the background. Nothing is
     * lost: what was waiting stays on the phone, and goes once the member has signed in again. Tapping opens the app.
     */
    fun signInAgain(context: Context, waiting: Int) = show(
        context,
        builder(
            context,
            "Sign in again to keep adding photos",
            if (waiting == 1) "1 photo or video is waiting on this phone. Tap to open the app and sign in."
            else "$waiting photos and videos are waiting on this phone. Tap to open the app and sign in.",
            needsYou = true,
        ).setAutoCancel(true),
        SIGN_IN_ID,
    )

    /** The sign-in works again. */
    fun signedIn(context: Context) = NotificationManagerCompat.from(context).cancel(SIGN_IN_ID)

    /** The album says this app is too old for it. What was waiting stays on the phone and goes once it is updated. */
    fun updateApp(context: Context, waiting: Int) = show(
        context,
        builder(
            context,
            "Update the app to keep adding photos",
            if (waiting == 1) "1 photo or video is waiting on this phone. Update Family Album from the Play Store, then open it."
            else "$waiting photos and videos are waiting on this phone. Update Family Album from the Play Store, then open it.",
        ).setAutoCancel(true),
        UPDATE_ID,
    )

    /**
     * "Add new photos by themselves" is on, but Android no longer lets the app see the photos (it takes permissions
     * from apps not opened for months, or the member chose "limited access"). Said once, until it is dealt with.
     */
    fun autoStopped(context: Context) {
        val text = "Android has taken away the app's access to your photos, so new ones are no longer added to the album. Tap to open the app and allow it again."
        show(
            context,
            builder(context, "New photos are no longer being added", text).setStyle(NotificationCompat.BigTextStyle().bigText(text)).setAutoCancel(true),
            AUTO_STOPPED_ID,
        )
    }

    /** Access is back, or adding by themselves was switched off: the notice has nothing left to say. */
    fun autoWorking(context: Context) = NotificationManagerCompat.from(context).cancel(AUTO_STOPPED_ID)

    fun clear(context: Context) {
        NotificationManagerCompat.from(context).cancel(ID)
        stopSending(context)
    }
}
