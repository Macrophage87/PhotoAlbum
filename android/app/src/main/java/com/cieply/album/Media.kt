package com.cieply.album

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import java.io.InputStream

/** How an item reached the app. Each way is treated differently by Android, which is what milestone 1 measures. */
enum class Origin(val label: String) {
    LIBRARY("The app's own library view"),
    SYSTEM_PICKER("Android's photo picker"),
    FILE_CHOOSER("Android's file chooser"),
}

data class LibraryItem(val uri: Uri, val video: Boolean)

/** One photo or video in the library, with what is needed to show it by day and to queue it. */
data class GridItem(
    val uri: Uri,
    val video: Boolean,
    val name: String,
    val bytes: Long?,
    val modifiedSeconds: Long?,
    /** When it was taken, as near as the phone knows (it falls back to when it was added). */
    val takenMs: Long,
) {
    val key: String get() = Helpers.fileKey(name, bytes, modifiedSeconds)
}

/** What the phone says about one picked file, read before anything is sent. */
data class Inspection(
    val name: String,
    val mime: String?,
    val bytes: Long?,
    val lastModifiedMs: Long?,
    val video: Boolean,
    val durationMs: Long?,
    /** Whether Android agreed to hand over the file as it is on disk, location and all. */
    val original: Boolean,
    /** Why it did not, in Android's own words. */
    val originalRefusal: String?,
    /** The location found inside the bytes that would be sent. */
    val place: LatLng?,
    /** The address to read the bytes from: the original when Android allowed it. */
    val readUri: Uri,
)

enum class LibraryAccess { ALL, SELECTED, NONE }

object Media {
    private fun granted(context: Context, permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    fun wantedPermissions(): Array<String> = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(
            Manifest.permission.READ_MEDIA_IMAGES,
            Manifest.permission.READ_MEDIA_VIDEO,
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            Manifest.permission.ACCESS_MEDIA_LOCATION,
        )
        Build.VERSION.SDK_INT >= 33 -> arrayOf(
            Manifest.permission.READ_MEDIA_IMAGES,
            Manifest.permission.READ_MEDIA_VIDEO,
            Manifest.permission.ACCESS_MEDIA_LOCATION,
        )
        else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.ACCESS_MEDIA_LOCATION)
    }

    fun libraryAccess(context: Context): LibraryAccess = when {
        Build.VERSION.SDK_INT >= 33 && granted(context, Manifest.permission.READ_MEDIA_IMAGES) -> LibraryAccess.ALL
        Build.VERSION.SDK_INT >= 34 && granted(context, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) -> LibraryAccess.SELECTED
        Build.VERSION.SDK_INT < 33 && granted(context, Manifest.permission.READ_EXTERNAL_STORAGE) -> LibraryAccess.ALL
        else -> LibraryAccess.NONE
    }

    fun mediaLocationGranted(context: Context) = granted(context, Manifest.permission.ACCESS_MEDIA_LOCATION)

    /**
     * What a gallery app has thrown away is still a file on the phone for a month or so. Android's own trash is
     * marked as such; Samsung's Gallery moves the file into a hidden ".Trash" folder instead. Neither belongs in a
     * list of things to send to the album, and nor does anything else kept in a hidden folder.
     */
    internal const val NOT_THROWN_AWAY =
        "${MediaStore.MediaColumns.IS_TRASHED} = 0 AND ${MediaStore.MediaColumns.IS_PENDING} = 0" +
            " AND (${MediaStore.MediaColumns.RELATIVE_PATH} IS NULL OR (${MediaStore.MediaColumns.RELATIVE_PATH} NOT LIKE '.%'" +
            " AND ${MediaStore.MediaColumns.RELATIVE_PATH} NOT LIKE '%/.%'))"

    /** The newest photos and videos the app is allowed to see. */
    fun recent(context: Context, limit: Int = 90): List<LibraryItem> {
        val items = ArrayList<LibraryItem>()
        val collection = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL)
        val columns = arrayOf(MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.MEDIA_TYPE)
        val image = MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE
        val video = MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
        val where = "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN ($image, $video) AND $NOT_THROWN_AWAY"
        val order = "${MediaStore.Files.FileColumns.DATE_ADDED} DESC"
        try {
            context.contentResolver.query(collection, columns, where, null, order)?.use { cursor ->
                while (items.size < limit && cursor.moveToNext()) {
                    val id = cursor.getLong(0)
                    val isVideo = cursor.getInt(1) == video
                    val base = if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    items.add(LibraryItem(ContentUris.withAppendedId(base, id), isVideo))
                }
            }
        } catch (e: SecurityException) {
            // No access to the library: an empty grid, and the screen says why.
        }
        return items
    }

    /**
     * The most of the library the picker shows. Far beyond any family phone's camera roll, and still only a few MB of
     * descriptions (the pictures themselves are fetched only as they scroll into view): the picker used to stop at
     * the newest 3,000, which cut off a few years of photos with nothing to say so.
     */
    const val LIBRARY_LIMIT = 100_000

    /** The library, newest first, for picking from. */
    fun library(context: Context, limit: Int = LIBRARY_LIMIT): List<GridItem> {
        val items = ArrayList<GridItem>()
        val collection = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL)
        val columns = arrayOf(
            MediaStore.Files.FileColumns._ID,
            MediaStore.Files.FileColumns.MEDIA_TYPE,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.DATE_MODIFIED,
            MediaStore.MediaColumns.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_ADDED,
        )
        val image = MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE
        val video = MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
        val where = "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN ($image, $video) AND $NOT_THROWN_AWAY"
        try {
            context.contentResolver.query(collection, columns, where, null, null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    val id = cursor.getLong(0)
                    val isVideo = cursor.getInt(1) == video
                    val base = if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    val added = if (cursor.isNull(6)) 0L else cursor.getLong(6) * 1000
                    val taken = if (cursor.isNull(5) || cursor.getLong(5) <= 0) added else cursor.getLong(5)
                    items.add(
                        GridItem(
                            uri = ContentUris.withAppendedId(base, id),
                            video = isVideo,
                            name = if (cursor.isNull(2)) "file-$id" else cursor.getString(2),
                            bytes = if (cursor.isNull(3)) null else cursor.getLong(3).takeIf { it > 0 },
                            modifiedSeconds = if (cursor.isNull(4)) null else cursor.getLong(4),
                            takenMs = taken,
                        ),
                    )
                }
            }
        } catch (e: SecurityException) {
            // No access to the library: an empty grid, and the screen says why.
        }
        // Sorted here, not by the provider: "taken" is missing for some files and the fallback is worked out above.
        items.sortByDescending { it.takenMs }
        return if (items.size > limit) items.subList(0, limit) else items
    }

    /**
     * Asks Android for the file as it is on disk. Without this (or when Android refuses) the location is blanked
     * out of what the app is handed, silently. Returns the address to read and, when refused, the reason.
     */
    private fun originalOf(context: Context, uri: Uri, origin: Origin): Pair<Uri?, String?> {
        return try {
            // A file-chooser address is the documents provider's; the same item has a library address when it is media.
            val media = if (origin == Origin.FILE_CHOOSER) MediaStore.getMediaUri(context, uri) ?: uri else uri
            val original = MediaStore.setRequireOriginal(media)
            // Opening it is what finds out: the refusal comes on open, not on asking.
            context.contentResolver.openInputStream(original)?.close()
            original to null
        } catch (e: Exception) {
            // Said in plain words: the phone's own error text means nothing to whoever is reading this.
            null to if (e is SecurityException) "Android would not allow it. Check what Android allows this app, in Settings." else "Android could not open the file as it is kept on the phone."
        }
    }

    /**
     * Where a photo or video in the library was taken, as saved inside it, for narrowing the picker to a place; null
     * when it has none or it cannot be read. The original is asked for (the location is blanked out of anything else),
     * and only the start of the file is read: a photo's location is in its first few kilobytes. Blocking.
     */
    fun placeOf(context: Context, item: GridItem): LatLng? = try {
        val original = try {
            MediaStore.setRequireOriginal(item.uri)
        } catch (e: Exception) {
            item.uri
        }
        if (item.video) {
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(context, original)
                Helpers.parseIso6709(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION))
            } finally {
                retriever.release()
            }
        } else {
            open(context, original).use { input ->
                ExifInterface(input).latLong?.takeIf { !(it[0] == 0.0 && it[1] == 0.0) }?.let { LatLng(it[0], it[1]) }
            }
        }
    } catch (e: Exception) {
        null
    }

    fun open(context: Context, uri: Uri): InputStream =
        context.contentResolver.openInputStream(uri) ?: throw java.io.IOException("The phone could not open this file.")

    fun inspect(context: Context, uri: Uri, origin: Origin): Inspection {
        val resolver = context.contentResolver
        var name: String? = null
        var bytes: Long? = null
        var modified: Long? = null
        try {
            resolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameAt = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeAt = cursor.getColumnIndex(OpenableColumns.SIZE)
                    val secondsAt = cursor.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED)
                    val millisAt = cursor.getColumnIndex("last_modified")
                    if (nameAt >= 0 && !cursor.isNull(nameAt)) name = cursor.getString(nameAt)
                    if (sizeAt >= 0 && !cursor.isNull(sizeAt)) bytes = cursor.getLong(sizeAt).takeIf { it > 0 }
                    if (secondsAt >= 0 && !cursor.isNull(secondsAt)) modified = cursor.getLong(secondsAt) * 1000
                    else if (millisAt >= 0 && !cursor.isNull(millisAt)) modified = cursor.getLong(millisAt)
                }
            }
        } catch (e: Exception) {
            // Some providers answer nothing; the file can still be sent under a made-up name.
        }
        val mime = resolver.getType(uri)
        val video = mime?.startsWith("video/") == true
        val (original, refusal) = originalOf(context, uri, origin)
        val readUri = original ?: uri

        var place: LatLng? = null
        var durationMs: Long? = null
        try {
            if (video) {
                val retriever = MediaMetadataRetriever()
                try {
                    retriever.setDataSource(context, readUri)
                    place = Helpers.parseIso6709(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION))
                    durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                } finally {
                    retriever.release()
                }
            } else {
                open(context, readUri).use { input ->
                    val found = ExifInterface(input).latLong
                    if (found != null && !(found[0] == 0.0 && found[1] == 0.0)) place = LatLng(found[0], found[1])
                }
            }
        } catch (e: Exception) {
            // Unreadable metadata is reported as "no location found", which is what the album would find too.
        }

        return Inspection(
            name = name ?: "upload-${System.currentTimeMillis()}",
            mime = mime,
            bytes = bytes,
            lastModifiedMs = modified,
            video = video,
            durationMs = durationMs,
            original = original != null,
            originalRefusal = refusal,
            place = place,
            readUri = readUri,
        )
    }

    /**
     * What another app shared to this one, as the phone's own media: the address the original (and its location) is
     * read through, with what the queue needs. Anything that is not on this phone as media, a photo shared from
     * someone's cloud or a messaging app's copy, has no original to read here and is counted in `others` instead.
     */
    fun shared(context: Context, uris: List<Uri>): Pair<List<GridItem>, Int> {
        val found = ArrayList<GridItem>()
        var others = 0
        for (uri in uris) {
            val media = mediaAddressOf(context, uri)
            val item = media?.let { describe(context, it) }
            if (item == null) others++ else if (found.none { it.uri == item.uri }) found.add(item)
        }
        return found to others
    }

    private fun mediaAddressOf(context: Context, uri: Uri): Uri? {
        if (uri.scheme != "content") return null
        if (uri.authority == "media") return uri
        Helpers.embeddedMediaUri(uri.toString())?.let { return Uri.parse(it) }
        if (Helpers.canSendShared(uri.authority)) {
            return try {
                MediaStore.getMediaUri(context, uri)
            } catch (e: Exception) {
                null
            }
        }
        return null
    }

    private fun describe(context: Context, uri: Uri): GridItem? {
        val columns = arrayOf(
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.DATE_MODIFIED,
            MediaStore.MediaColumns.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.MediaColumns.MIME_TYPE,
        )
        return try {
            context.contentResolver.query(uri, columns, null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst()) return null
                val mime = if (cursor.isNull(5)) context.contentResolver.getType(uri) else cursor.getString(5)
                val video = mime?.startsWith("video/") == true
                if (!video && mime?.startsWith("image/") != true) return null
                val added = if (cursor.isNull(4)) 0L else cursor.getLong(4) * 1000
                val taken = if (cursor.isNull(3) || cursor.getLong(3) <= 0) added else cursor.getLong(3)
                GridItem(
                    uri = uri,
                    video = video,
                    name = if (cursor.isNull(0)) "shared-${System.currentTimeMillis()}" else cursor.getString(0),
                    bytes = if (cursor.isNull(1)) null else cursor.getLong(1).takeIf { it > 0 },
                    modifiedSeconds = if (cursor.isNull(2)) null else cursor.getLong(2),
                    takenMs = taken,
                )
            }
        } catch (e: Exception) {
            // Not readable as media after all: counted with the others.
            null
        }
    }
}
