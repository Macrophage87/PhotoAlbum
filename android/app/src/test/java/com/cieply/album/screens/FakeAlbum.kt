package com.cieply.album.screens

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.time.LocalDate
import java.util.Random
import java.util.concurrent.ConcurrentHashMap

/**
 * A pretend album for the pictures of the app's screens (see ScreenshotsTest): it answers the app's questions as the
 * real album does, with a made-up family's trips, and paints its "photos" itself so nothing real is ever in a picture
 * of the app. It listens on this machine only, for as long as one test runs.
 */
class FakeAlbum : AutoCloseable {
    private val server = MockWebServer()
    private val painted = ConcurrentHashMap<String, ByteArray>()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = try {
                answer(request.path ?: "/")
            } catch (e: Exception) {
                MockResponse().setResponseCode(500).setBody(JSONObject().put("error", e.toString()).toString())
            }
        }
        server.start()
    }

    val url: String get() = server.url("/").toString().trimEnd('/')

    override fun close() {
        server.shutdown()
    }

    private fun json(body: JSONObject) = MockResponse().setHeader("Content-Type", "application/json").setBody(body.toString())

    private fun answer(full: String): MockResponse {
        val path = full.substringBefore('?')
        return when {
            path.startsWith("/pic/") -> MockResponse().setHeader("Content-Type", "image/jpeg").setBody(Buffer().write(picture(path)))
            path == "/api/v1/me" -> json(
                JSONObject().put("user", JSONObject().put("email", "anna@example.com").put("name", "Anna")).put(
                    "limits",
                    JSONObject().put("photoBytes", 50_000_000L).put("videoBytes", 200_000_000L).put("clipSeconds", 60)
                        .put("imageTypes", JSONArray(listOf("image/jpeg"))).put("videoTypes", JSONArray(listOf("video/mp4"))),
                ),
            )
            path == "/api/v1/me/digest" -> json(JSONObject().put("weeklyDigest", true))
            path == "/api/geocode" -> json(
                JSONObject().put(
                    "hits",
                    JSONArray(
                        listOf(
                            JSONObject().put("label", "Wellfleet, Barnstable County, Massachusetts, United States").put("lat", 41.9376).put("lng", -70.0328),
                            JSONObject().put("label", "Wellfleet, Lincoln County, Nebraska, United States").put("lat", 40.7514).put("lng", -100.7268),
                        ),
                    ),
                ),
            )
            path == "/api/v1/album/trips" -> json(JSONObject().put("trips", JSONArray(TRIPS.mapIndexed { i, t -> show(i, t) })).put("next", JSONObject.NULL))
            path == "/api/v1/album/collections" -> json(JSONObject().put("collections", JSONArray(COLLECTIONS.mapIndexed { i, c -> show(40 + i, Trip(c.first, c.second, "", "", 24)) })).put("next", JSONObject.NULL))
            path.startsWith("/api/v1/album/trips/") || path.startsWith("/api/v1/album/collections/") -> items(27, seed = path.hashCode())
            path == "/api/v1/album/timeline" || path == "/api/v1/album/unassigned" -> items(60, seed = 7)
            path == "/api/v1/album/search" || path == "/api/v1/album/favourites" || path == "/api/v1/album/on-this-day" -> items(18, seed = 3)
            path == "/api/v1/album/filters" -> json(
                JSONObject()
                    .put("people", JSONArray(PEOPLE.mapIndexed { i, p -> JSONObject().put("id", "p$i").put("name", p.first).put("kind", if (p.second) "PET" else "HUMAN") }))
                    .put("uploaders", JSONArray(listOf("Anna", "Ben", "Grandpa Joe").mapIndexed { i, n -> JSONObject().put("id", "u$i").put("name", n) }))
                    .put("years", JSONArray(listOf(2026, 2025, 2024, 2023, 2022, 2021, 2019, 2014))),
            )
            path == "/api/v1/album/people" -> {
                fun card(i: Int, p: Pair<String, Boolean>) = JSONObject().put("id", "p$i").put("name", p.first).put("kind", if (p.second) "PET" else "HUMAN")
                    .put("photos", 12 + (i * 37) % 180).put("picture", JSONObject().put("thumb", "/pic/${70 + i}/thumb.jpg"))
                json(
                    JSONObject()
                        .put("people", JSONArray(PEOPLE.mapIndexedNotNull { i, p -> if (p.second) null else card(i, p) }))
                        .put("pets", JSONArray(PEOPLE.mapIndexedNotNull { i, p -> if (p.second) card(i, p) else null })),
                )
            }
            path.startsWith("/api/v1/album/photos/") && path.endsWith("/comments") -> json(
                JSONObject().put("photoId", path.split('/')[5]).put("canAdd", true).put(
                    "comments",
                    JSONArray(
                        listOf(
                            JSONObject().put("id", "c1").put("body", "That's Grandpa Joe's old kite, the red one.").put("author", "Ben").put("mine", false).put("canChange", false).put("createdAt", "2026-08-22T10:00:00.000Z").put("editedAt", JSONObject.NULL),
                            JSONObject().put("id", "c2").put("body", "Best day of the whole trip.").put("author", "Anna").put("mine", true).put("canChange", true).put("createdAt", "2026-08-23T18:30:00.000Z").put("editedAt", JSONObject.NULL),
                        ),
                    ),
                ),
            )
            path == "/api/v1/album/share" -> json(
                JSONObject().put("kind", "trip").put("title", "Cape Cod, summer 2026").put("visibility", "PRIVATE").put("link", JSONObject.NULL).put("canChange", false)
                    .put("choices", JSONArray()).put("stillExposed", JSONArray()),
            )
            path.startsWith("/api/v1/album/photos/") -> json(
                JSONObject().put(
                    "photo",
                    JSONObject().put("id", path.substringAfterLast('/')).put("kind", "PHOTO").put("favourite", JSONObject().put("mine", true).put("count", 2)),
                ),
            )
            path == "/api/v1/trips" -> json(JSONObject().put("trips", JSONArray(TRIPS.mapIndexed { i, t -> JSONObject().put("id", "t$i").put("title", t.title).put("startDate", t.start).put("endDate", t.end) })))
            path.startsWith("/api/v1/trips/") -> json(
                JSONObject()
                    .put(
                        "activities",
                        JSONArray(
                            listOf("Whale watch" to "Boat", "Dune walk" to "Walk", "Lobster dinner" to "Meal", "Bike to the lighthouse" to "Ride").mapIndexed { i, a ->
                                JSONObject().put("id", "a$i").put("title", a.first).put("label", a.second).put("start", "2026-08-1${i + 1}T10:00").put("end", "2026-08-1${i + 1}T13:00")
                            },
                        ),
                    )
                    .put("types", JSONArray(listOf("WALK" to "Walk", "RIDE" to "Ride", "MEAL" to "Meal", "OTHER" to "Other").map { JSONObject().put("type", it.first).put("label", it.second) }))
                    .put("canAdd", true),
            )
            path == "/api/v1/collections" -> json(JSONObject().put("collections", JSONArray(COLLECTIONS.mapIndexed { i, c -> JSONObject().put("id", "c$i").put("title", c.second) })))
            path == "/api/v1/album/slideshow" -> slideshow()
            else -> MockResponse().setResponseCode(404).setHeader("Content-Type", "application/json").setBody(JSONObject().put("error", "Not in the pretend album: $path").toString())
        }
    }

    private class Trip(val slug: String, val title: String, val start: String, val end: String, val items: Int)

    private fun show(i: Int, t: Trip) = JSONObject().put("slug", t.slug).put("id", "t$i").put("title", t.title).put("items", t.items)
        .put("startDate", t.start).put("endDate", t.end).put("timezone", "America/New_York")
        .put("cover", JSONObject().put("thumb", "/pic/${100 + i}/thumb.jpg"))
        .put("description", if (i == 0) "Two weeks at the cottage in Wellfleet with everybody." else JSONObject.NULL)

    /** A list of photos, a few to a day, going back from last August, with words on some as a real album has. */
    private fun items(count: Int, seed: Int): MockResponse {
        val random = Random(seed.toLong())
        var day = LocalDate.of(2026, 8, 21)
        var leftToday = 0
        val list = JSONArray()
        for (i in 0 until count) {
            if (leftToday == 0) {
                day = day.minusDays(1 + random.nextInt(2).toLong())
                leftToday = 4 + random.nextInt(6)
            }
            leftToday--
            val n = (seed and 0xff) * 3 + i
            val words = CAPTIONS[n % CAPTIONS.size]
            list.put(
                JSONObject().put("id", "ph-$seed-$i").put("thumb", "/pic/$n/thumb.jpg").put("medium", "/pic/$n/medium.jpg")
                    .put("day", day.toString()).put("kind", if (i % 11 == 6) "VIDEO" else "PHOTO").put("mine", i % 3 != 1)
                    .put("caption", if (i % 2 == 0) words else JSONObject.NULL).put("title", JSONObject.NULL)
                    .put("place", PLACES[n % PLACES.size]).put("page", "/photos/ph-$seed-$i"),
            )
        }
        return json(JSONObject().put("items", list).put("next", JSONObject.NULL))
    }

    /** A trip's slideshow for the TV remote: three days of photos, each with an address a television would fetch. */
    private fun slideshow(): MockResponse {
        val until = System.currentTimeMillis() + 60 * 60 * 1000L
        val slides = JSONArray()
        for (i in 0 until 30) {
            val day = LocalDate.of(2026, 8, 9 + i / 10)
            slides.put(
                JSONObject().put("id", "sl-$i").put("title", JSONObject.NULL).put("caption", CAPTIONS[i % CAPTIONS.size])
                    .put("day", "${day.dayOfWeek.name.lowercase().replaceFirstChar { it.uppercase() }}, August ${day.dayOfMonth}, 2026").put("dayKey", day.toString())
                    .put("place", PLACES[i % PLACES.size]).put("thumb", "/pic/${200 + i}/thumb.jpg")
                    .put("cast", "/api/photos/sl-$i/preview?v=1&cast=$until.${"A".repeat(43)}")
                    .put("people", JSONArray()).put("lat", JSONObject.NULL).put("lng", JSONObject.NULL).put("video", JSONObject.NULL).put("seconds", JSONObject.NULL),
            )
        }
        return json(
            JSONObject().put("title", "Cape Cod, summer 2026").put("expiresAt", java.time.Instant.ofEpochMilli(until).toString()).put("total", 30).put("arranged", false)
                .put("choices", JSONObject().put("members", JSONArray()).put("people", JSONArray()).put("activities", JSONArray()))
                .put("slides", slides),
        )
    }

    /** "/pic/12/thumb.jpg": picture 12, small; "/pic/12/medium.jpg": the same picture, bigger. Painted once each. */

    private fun picture(path: String): ByteArray = painted.getOrPut(path) {
        val n = path.split('/')[2].toIntOrNull() ?: 0
        val big = path.contains("medium")
        val bitmap = paint(n, if (big) 1200 else 400, if (big) 900 else 300)
        ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 86, it) }.toByteArray()
    }

    /** A made-up holiday snap: a sky, a sun, hills, and water or a meadow, in one of a few moods. */
    private fun paint(n: Int, w: Int, h: Int): Bitmap {
        val random = Random(n * 7919L + 13)
        val mood = MOODS[n % MOODS.size]
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val horizon = h * (0.5f + random.nextFloat() * 0.2f)
        paint.shader = LinearGradient(0f, 0f, 0f, horizon, mood[0], mood[1], Shader.TileMode.CLAMP)
        canvas.drawRect(0f, 0f, w.toFloat(), horizon, paint)
        paint.shader = null
        paint.color = mood[2]
        canvas.drawCircle(w * (0.2f + random.nextFloat() * 0.6f), horizon * (0.35f + random.nextFloat() * 0.4f), h * (0.06f + random.nextFloat() * 0.05f), paint)
        for (layer in 0 until 3) {
            paint.color = blend(mood[3], mood[1], 0.55f - layer * 0.25f)
            val base = horizon - h * (0.16f - layer * 0.06f)
            val path = Path()
            path.moveTo(0f, h.toFloat())
            path.lineTo(0f, base + random.nextFloat() * h * 0.08f)
            var x = 0f
            while (x < w) {
                val step = w * (0.12f + random.nextFloat() * 0.16f)
                path.quadTo(x + step / 2, base - h * (0.04f + random.nextFloat() * 0.14f), x + step, base + random.nextFloat() * h * 0.06f)
                x += step
            }
            path.lineTo(w.toFloat(), h.toFloat())
            path.close()
            canvas.drawPath(path, paint)
        }
        paint.shader = LinearGradient(0f, horizon, 0f, h.toFloat(), mood[4], blend(mood[4], Color.BLACK, 0.35f), Shader.TileMode.CLAMP)
        canvas.drawRect(0f, horizon, w.toFloat(), h.toFloat(), paint)
        paint.shader = null
        paint.color = blend(mood[4], Color.WHITE, 0.35f)
        paint.strokeWidth = h * 0.006f
        for (i in 0 until 9) {
            val y = horizon + (h - horizon) * (0.08f + random.nextFloat() * 0.9f)
            val x = random.nextFloat() * w
            canvas.drawLine(x, y, x + w * (0.05f + random.nextFloat() * 0.18f), y, paint)
        }
        return bitmap
    }

    private fun blend(a: Int, b: Int, t: Float): Int = Color.rgb(
        (Color.red(a) + (Color.red(b) - Color.red(a)) * t).toInt(),
        (Color.green(a) + (Color.green(b) - Color.green(a)) * t).toInt(),
        (Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t).toInt(),
    )

    private companion object {
        val TRIPS = listOf(
            Trip("cape-cod-2026", "Cape Cod, summer 2026", "2026-08-08", "2026-08-21", 412),
            Trip("grandma-80", "Grandma Rose's 80th birthday", "2026-06-14", "2026-06-14", 96),
            Trip("lisbon", "Lisbon and Sintra", "2026-04-03", "2026-04-11", 338),
            Trip("stowe", "Skiing at Stowe", "2026-02-15", "2026-02-19", 154),
            Trip("thanksgiving-2025", "Thanksgiving in Ohio", "2025-11-26", "2025-11-30", 87),
            Trip("acadia", "Camping at Acadia", "2025-07-02", "2025-07-07", 203),
        )
        val COLLECTIONS = listOf("christmas-mornings" to "Christmas mornings", "the-dogs" to "The dogs", "best-of-2025" to "Best of 2025")
        val PEOPLE = listOf(
            "Grandma Rose" to false, "Grandpa Joe" to false, "Anna" to false, "Ben" to false, "Clara" to false, "Daniel" to false,
            "Aunt Maria" to false, "Uncle Tom" to false, "Biscuit" to true, "Pepper" to true,
        )
        val CAPTIONS = listOf(
            "Low tide at the harbor", "Clara's first wave", "Lobster rolls on the deck", "Sunset from the dunes", "Biscuit found a crab",
            "Grandpa Joe at the grill", "The whole crew at the lighthouse", "Morning fog on the bay", "Ben flying the kite", "Ice cream in Wellfleet",
        )
        val PLACES = listOf("Wellfleet, Massachusetts", "Provincetown, Massachusetts", "Chatham, Massachusetts", "Truro, Massachusetts")

        private fun mood(vararg c: Long): List<Int> = c.map { it.toInt() }

        // Sky top, sky bottom, sun, hills, ground or water.
        val MOODS = listOf(
            mood(0xFF3E7CB1, 0xFFBFE0F2, 0xFFFFF4C2, 0xFF2F5D50, 0xFF2E86AB),
            mood(0xFF2B2D5B, 0xFFF29E6D, 0xFFFFD27A, 0xFF3B2F4A, 0xFF7A4E6D),
            mood(0xFF6FA8DC, 0xFFEAF4FB, 0xFFFFFFFF, 0xFF5B7F5A, 0xFF7FAF5F),
            mood(0xFF8FB8DE, 0xFFF4F7FA, 0xFFFFF9E0, 0xFF8A9BB0, 0xFFE8EEF4),
            mood(0xFFE08E45, 0xFFF9D9A6, 0xFFFFF1D0, 0xFF7A4B2A, 0xFFC98B4E),
            mood(0xFF1F4E79, 0xFF9AD1D4, 0xFFFDF6E3, 0xFF1E5245, 0xFF14746F),
        )
    }
}
