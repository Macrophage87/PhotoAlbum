package com.cieply.album

import android.graphics.PointF
import android.graphics.RectF
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonOptions
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.Point

/*
 * The website's maps on the phone: the whole album's, one trip's and one collection's. Photographs are pins, grouped
 * into numbered circles where they crowd together, and routes are lines in their activity's colour, as on the
 * website. The map is drawn on the very basemap the website uses (the album says which), with MapLibre, the library
 * the website draws its maps with. Where photographs were taken is the family's: the album answers these for
 * members only.
 */

/** Which map: the whole album's (`kind` "album"), or one trip's or collection's by its slug. */
/** With `activityId`, a trip's map drawn for one of its activities: that activity's route alone, and the map opened on it. */
data class MapOf(val kind: String, val slug: String = "", val title: String = "", val activityId: String? = null)

data class MapPin(val id: String, val lng: Double, val lat: Double)

/** Photographs the album grouped itself, when too many are in view to send one by one: zooming in splits it. */
data class MapCell(val lng: Double, val lat: Double, val count: Int, val west: Double, val south: Double, val east: Double, val north: Double)

/** The photographs of a map, or of one view of it. `complete` says every photograph on the map is already here. */
data class MapPhotos(val pins: List<MapPin>, val cells: List<MapCell>, val complete: Boolean)

data class MapColours(val track: String, val marker: String, val cluster: String)

data class AlbumMap(
    val photos: MapPhotos,
    /** How many photographs are on the whole map, in view or not. */
    val total: Int,
    /** The tracks as a GeoJSON FeatureCollection, only those with a line to draw. */
    val tracksJson: String,
    val trackCount: Int,
    /** West, south, east, north; null when there is nothing on the map. */
    val bounds: List<Double>?,
    /** The basemap: a style address, or a whole style, as the website's settings make it. */
    val styleUrl: String?,
    val styleJson: String?,
    val colours: MapColours,
)

object MapJson {
    /** Groups split at this zoom and no further, as on the website. */
    const val CLUSTER_MAX_ZOOM = 16

    /** A heap of pins at most this big is shown as photos rather than zoomed into. */
    const val MOST_LISTED = 60

    /** The website's basemap when the album says nothing: OpenStreetMap's tiles, and MapLibre's fonts for the counts. */
    val DEFAULT_STYLE: String = JSONObject()
        .put("version", 8)
        .put("glyphs", "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf")
        .put(
            "sources",
            JSONObject().put(
                "basemap",
                JSONObject().put("type", "raster")
                    .put("tiles", JSONArray().put("https://tile.openstreetmap.org/{z}/{x}/{y}.png"))
                    .put("tileSize", 256).put("maxzoom", 19)
                    .put("attribution", "© OpenStreetMap contributors"),
            ),
        )
        .put("layers", JSONArray().put(JSONObject().put("id", "basemap").put("type", "raster").put("source", "basemap")))
        .toString()

    /**
     * A trip's map narrowed to one activity: only that activity's route is drawn, and the map opens on it. The
     * trip's photographs stay, since the ones taken on the activity are among them. With no route of its own, the
     * map is the trip's as it stands.
     */
    fun focus(map: AlbumMap, activityId: String?): AlbumMap {
        if (activityId == null) return map
        val all = JSONObject(map.tracksJson).optJSONArray("features") ?: JSONArray()
        val kept = JSONArray()
        var west = 180.0; var south = 90.0; var east = -180.0; var north = -90.0
        for (i in 0 until all.length()) {
            val f = all.optJSONObject(i) ?: continue
            if (f.optJSONObject("properties")?.optString("activityId") != activityId) continue
            kept.put(f)
            val line = f.optJSONObject("geometry")?.optJSONArray("coordinates") ?: continue
            for (j in 0 until line.length()) {
                val p = line.optJSONArray(j) ?: continue
                val lng = p.optDouble(0); val lat = p.optDouble(1)
                if (lng.isNaN() || lat.isNaN()) continue
                west = minOf(west, lng); east = maxOf(east, lng); south = minOf(south, lat); north = maxOf(north, lat)
            }
        }
        if (kept.length() == 0 || west > east) return map
        return map.copy(
            tracksJson = JSONObject().put("type", "FeatureCollection").put("features", kept).toString(),
            trackCount = kept.length(),
            bounds = listOf(west, south, east, north),
        )
    }

    /** Which map the album is asked to sign for a television: a trip's (or one activity's), a collection's, or the album's. */
    fun castMapQuery(of: MapOf): String {
        fun q(s: String) = java.net.URLEncoder.encode(s, "UTF-8")
        return when (of.kind) {
            "trip" -> "?trip=${q(of.slug)}" + (of.activityId?.let { "&activity=${q(it)}" } ?: "")
            "collection" -> "?collection=${q(of.slug)}"
            else -> ""
        }
    }

    /** A slug as one part of a path: a space there is %20, not the + a query would take. */
    private fun enc(s: String): String = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    /** Where the album answers for this map. */
    fun path(of: MapOf): String = when (of.kind) {
        "trip" -> "/api/v1/album/trips/${enc(of.slug)}/map"
        "collection" -> "/api/v1/album/collections/${enc(of.slug)}/map"
        else -> "/api/v1/album/map"
    }

    /**
     * The question for one view of a map. A map turned past the date line can report its east edge west of its west
     * edge; it is then counted on round the globe, which is how the album reads a view.
     */
    fun viewQuery(west: Double, south: Double, east: Double, north: Double, zoom: Double): String {
        val e = if (east < west) east + 360 else east
        fun n(x: Double) = String.format(java.util.Locale.ROOT, "%.6f", x)
        return "bbox=${n(west)},${n(south.coerceIn(-90.0, 90.0))},${n(e)},${n(north.coerceIn(-90.0, 90.0))}&zoom=${String.format(java.util.Locale.ROOT, "%.2f", zoom)}"
    }

    private fun str(o: JSONObject, key: String): String? = if (!o.has(key) || o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }

    /** A map's photographs, from the whole map's answer or from a view's. */
    fun photos(o: JSONObject): MapPhotos {
        val points = o.optJSONArray("points") ?: JSONArray()
        val pins = (0 until points.length()).mapNotNull { i ->
            val p = points.optJSONArray(i) ?: return@mapNotNull null
            if (p.length() < 3) null else MapPin(p.getString(0), p.getDouble(1), p.getDouble(2))
        }
        val raw = o.optJSONArray("cells") ?: JSONArray()
        val cells = (0 until raw.length()).mapNotNull { i ->
            val c = raw.optJSONObject(i) ?: return@mapNotNull null
            val at = c.optJSONArray("at") ?: return@mapNotNull null
            val box = c.optJSONArray("box") ?: return@mapNotNull null
            MapCell(at.getDouble(0), at.getDouble(1), c.optInt("n", 0), box.getDouble(0), box.getDouble(1), box.getDouble(2), box.getDouble(3))
        }
        return MapPhotos(pins, cells, o.optBoolean("complete", false))
    }

    fun view(body: String): MapPhotos = photos(JSONObject(body))

    fun map(body: String): AlbumMap {
        val o = JSONObject(body)
        val features = o.optJSONObject("tracks")?.optJSONArray("features") ?: JSONArray()
        val drawn = JSONArray()
        for (i in 0 until features.length()) {
            val f = features.optJSONObject(i) ?: continue
            // A line with fewer than two points has nothing to draw, and could stop the rest being drawn.
            if ((f.optJSONObject("geometry")?.optJSONArray("coordinates")?.length() ?: 0) < 2) continue
            // What is not known is left out rather than sent as null, which the map's features cannot read back.
            f.optJSONObject("properties")?.let { props -> props.keys().asSequence().toList().filter { props.isNull(it) }.forEach { props.remove(it) } }
            drawn.put(f)
        }
        val b = o.optJSONArray("bounds")
        val bounds = if (b != null && b.length() == 2) {
            val sw = b.getJSONArray(0)
            val ne = b.getJSONArray(1)
            listOf(sw.getDouble(0), sw.getDouble(1), ne.getDouble(0), ne.getDouble(1))
        } else null
        val basemap = o.optJSONObject("basemap")
        val c = o.optJSONObject("colours") ?: JSONObject()
        return AlbumMap(
            photos = photos(o.optJSONObject("photos") ?: JSONObject()),
            total = o.optInt("total", 0),
            tracksJson = JSONObject().put("type", "FeatureCollection").put("features", drawn).toString(),
            trackCount = drawn.length(),
            bounds = bounds,
            styleUrl = basemap?.let { str(it, "styleUrl") },
            styleJson = basemap?.optJSONObject("style")?.toString(),
            colours = MapColours(str(c, "track") ?: "#2563eb", str(c, "marker") ?: "#2563eb", str(c, "cluster") ?: "#1d4ed8"),
        )
    }

    /** The photographs a tap landed on, ready to look at one by one, in the order they were asked for. */
    fun details(body: String, order: List<String>): List<AlbumItem> {
        val list = JSONObject(body).optJSONArray("photos") ?: JSONArray()
        val byId = HashMap<String, AlbumItem>()
        for (i in 0 until list.length()) {
            val p = list.optJSONObject(i) ?: continue
            val id = p.getString("id")
            val trip = p.optJSONObject("trip")
            val where = listOfNotNull(trip?.let { str(it, "title") }, str(p, "activityTitle")).joinToString(" · ").takeIf { it.isNotEmpty() }
            byId[id] = AlbumItem(
                id = id,
                thumb = p.getString("thumbUrl"),
                day = null,
                video = false,
                mine = false,
                medium = p.getString("mediumUrl"),
                caption = str(p, "caption"),
                place = where,
                page = "/photos/$id",
            )
        }
        return order.mapNotNull { byId[it] }
    }

    /** A longitude brought back between -180 and 180, however far round the map was turned. */
    private fun wrapped(lng: Double): Double = (((lng + 180) % 360) + 360) % 360 - 180

    /** Whether a place is inside one view of the map; a view across the date line has its east edge west of its west edge. */
    fun inView(lng: Double, lat: Double, west: Double, south: Double, east: Double, north: Double): Boolean {
        if (lat < south || lat > north) return false
        if (east - west >= 360) return true
        val w = wrapped(west)
        val e = wrapped(east)
        val x = wrapped(lng)
        return if (w <= e) x in w..e else x >= w || x <= e
    }

    /** The pins inside one view of the map, for "Photos on this map". */
    fun pinsInView(pins: List<MapPin>, west: Double, south: Double, east: Double, north: Double): List<MapPin> =
        pins.filter { inView(it.lng, it.lat, west, south, east, north) }

    /**
     * What "Photos on this map" says when it cannot show everything in view: nothing here, too many grouped into
     * numbered circles to list, or more than can be opened at once. Null when all the photos in view are opened.
     */
    fun inViewNote(pins: Int, grouped: Int): String? = when {
        pins == 0 && grouped > 0 -> "There are too many photos in this part of the map to show at once. Zoom in with the + button, then tap Photos on this map again."
        pins == 0 -> "There are no photos in this part of the map. Zoom out with the − button, or move the map."
        pins > MOST_LISTED -> "Showing the first $MOST_LISTED of the $pins photos in this part of the map. Zoom in to see the others."
        grouped > 0 -> "Some photos here are still grouped in numbered circles. Zoom in to see those too."
        else -> null
    }

    /** What a screen reader says for the map itself, which it cannot look at. */
    fun mapWords(title: String, tracks: Int, photos: Int): String =
        "$title, showing ${summary(tracks, photos)}. " +
            // The button is only there when there are photos to open.
            (if (photos > 0) "To see the photos, use the Photos on this map button above. " else "") +
            "To zoom, use the Zoom in and Zoom out buttons."

    /** "1.2k", as MapLibre and the website label a group. */
    fun countLabel(n: Int): String = when {
        n >= 10_000 -> "${Math.round(n / 1000.0)}k"
        n >= 1000 -> String.format(java.util.Locale.ROOT, "%.1fk", n / 1000.0)
        else -> n.toString()
    }

    fun pinsJson(pins: List<MapPin>): String {
        val features = JSONArray()
        for (p in pins) {
            features.put(
                JSONObject().put("type", "Feature")
                    .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray().put(p.lng).put(p.lat)))
                    .put("properties", JSONObject().put("id", p.id)),
            )
        }
        return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
    }

    fun cellsJson(cells: List<MapCell>): String {
        val features = JSONArray()
        for (c in cells) {
            features.put(
                JSONObject().put("type", "Feature")
                    .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray().put(c.lng).put(c.lat)))
                    .put(
                        "properties",
                        JSONObject().put("count", c.count).put("label", countLabel(c.count))
                            .put("west", c.west).put("south", c.south).put("east", c.east).put("north", c.north),
                    ),
            )
        }
        return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
    }

    /** What a tapped track says: its activity or its own name, and how far it went. */
    fun trackLabel(activityTitle: String?, name: String?, distanceM: Double?): String {
        val what = activityTitle?.takeIf { it.isNotBlank() } ?: name?.takeIf { it.isNotBlank() } ?: "A route"
        if (distanceM == null || distanceM <= 0) return what
        val km = distanceM / 1000
        val miles = distanceM / 1609.344
        return String.format(java.util.Locale.ROOT, "%s · %.1f miles (%.1f km)", what, miles, km)
    }

    /** "3 routes · 120 photos", as the website says under its map. */
    fun summary(tracks: Int, photos: Int): String {
        val t = if (tracks == 1) "1 route" else "$tracks routes"
        val p = if (photos == 1) "1 photo" else "$photos photos"
        return if (tracks == 0) p else "$t · $p"
    }
}

/** The whole map: its tracks, its bounds and its basemap, and its photographs when there are few enough to send at once. */
fun AlbumApi.albumMap(of: MapOf): AlbumMap = try {
    MapJson.map(getJson(MapJson.path(of)))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's map could not be read.")
}

/** The photographs in one view of a map too big to send whole. */
fun AlbumApi.mapView(of: MapOf, west: Double, south: Double, east: Double, north: Double, zoom: Double): MapPhotos = try {
    MapJson.view(getJson("${MapJson.path(of)}?${MapJson.viewQuery(west, south, east, north, zoom)}"))
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's map could not be read.")
}

/** The address a television fetches this map from, signed by the album for an hour for this member (see `ShowPlayer.showMap`). */
fun AlbumApi.castMapAddress(of: MapOf): String = try {
    JSONObject(getJson("/api/v1/album/cast-map${MapJson.castMapQuery(of)}")).getString("data")
} catch (e: org.json.JSONException) {
    throw AlbumException("The map for the TV could not be read.")
}

/** What the photographs a tap landed on are: their pictures, captions and trips. */
fun AlbumApi.mapPhotos(ids: List<String>): List<AlbumItem> = try {
    val some = ids.distinct().take(MapJson.MOST_LISTED)
    MapJson.details(getJson("/api/v1/album/map/photos?ids=${some.joinToString(",")}"), some)
} catch (e: org.json.JSONException) {
    throw AlbumException("The album's photos could not be read.")
}

/** Asks the album off the main thread; what goes wrong is said through `say`, and the answer is then null. */
private suspend fun <T> askAlbum(say: (String?) -> Unit, what: () -> T): T? = try {
    say(null)
    withContext(Dispatchers.IO) { what() }
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    say(reachProblem(e))
    null
}

/** A map, filling the screen under a line saying what it is; a tapped photo opens full screen. */
@Composable
internal fun MapScreen(api: AlbumApi, baseUrl: String, of: MapOf, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var problem by remember { mutableStateOf<String?>(null) }
    var data by remember { mutableStateOf<AlbumMap?>(null) }
    var viewing by remember { mutableStateOf<List<AlbumItem>?>(null) }
    var first by remember { mutableStateOf(0) }
    var note by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    // The map once it is drawn, and the photographs on it just now, for the buttons that work without touching the map.
    var drawn by remember { mutableStateOf<MapLibreMap?>(null) }
    var shown by remember { mutableStateOf(MapPhotos(emptyList(), emptyList(), true)) }
    // How to use the map, said in full only when asked for, so that at a large font size the words leave room for the map.
    var helpOpen by remember { mutableStateOf(false) }
    val fontScale = LocalDensity.current.fontScale
    // A phone on its side has little height: the words above the map are cut to the buttons, and said in How to use the map.
    val short = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 480

    LaunchedEffect(of, again) { data = askAlbum({ problem = it }) { MapJson.focus(api.albumMap(of), of.activityId) } ?: data }

    val mapView = remember {
        // MapLibre must be started before its first map is made; starting it again does nothing.
        MapLibre.getInstance(context.applicationContext)
        // Drawn as a texture, so it sits among the screen's other parts like any view (a photo opened over it, say).
        MapView(context, MapLibreMapOptions.createFromAttributes(context).textureMode(true)).apply { onCreate(null) }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, mapView) {
        // A new observer is told at once how far the screen has got, so the map starts in step with it.
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> mapView.onStart()
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                Lifecycle.Event.ON_STOP -> mapView.onStop()
                else -> {}
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            val state = lifecycle.currentState
            if (state.isAtLeast(Lifecycle.State.RESUMED)) mapView.onPause()
            if (state.isAtLeast(Lifecycle.State.STARTED)) mapView.onStop()
            mapView.onDestroy()
        }
    }

    fun open(ids: List<String>, tapped: String?) {
        if (ids.isEmpty() || busy) return
        // Marked busy before the work starts, so a second tap cannot ask twice.
        busy = true
        scope.launch {
            try {
                val items = askAlbum({ problem = it }) { api.mapPhotos(ids) }
                if (!items.isNullOrEmpty()) {
                    first = items.indexOfFirst { it.id == tapped }.coerceAtLeast(0)
                    viewing = items
                }
            } finally {
                busy = false
            }
        }
    }

    /** Opens the photographs in the part of the map now showing, as a tap on each of their pins would. */
    fun openInView() {
        val map = drawn ?: return
        val box = map.projection.visibleRegion.latLngBounds
        val pins = MapJson.pinsInView(shown.pins, box.longitudeWest, box.latitudeSouth, box.longitudeEast, box.latitudeNorth)
        val grouped = shown.cells.count { MapJson.inView(it.lng, it.lat, box.longitudeWest, box.latitudeSouth, box.longitudeEast, box.latitudeNorth) }
        note = MapJson.inViewNote(pins.size, grouped)
        if (pins.isNotEmpty()) open(pins.map { it.id }, null)
    }

    val loaded = data
    val mapTitle = if (of.kind == "album") "Album map" else "Map of ${of.title}"

    // The map on the television, when the member has put it there, follows this one: a few times a second at most
    // while it moves, and once more where it comes to rest.
    DisposableEffect(drawn) {
        val map = drawn ?: return@DisposableEffect onDispose { }
        var sentAt = 0L
        val moving = MapLibreMap.OnCameraMoveListener {
            val now = android.os.SystemClock.elapsedRealtime()
            if (now - sentAt >= 250) {
                sentAt = now
                tvView(map)?.let { ShowPlayer.moveMap(it) }
            }
        }
        val resting = MapLibreMap.OnCameraIdleListener { tvView(map)?.let { ShowPlayer.moveMap(it) } }
        map.addOnCameraMoveListener(moving)
        map.addOnCameraIdleListener(resting)
        onDispose {
            map.removeOnCameraMoveListener(moving)
            map.removeOnCameraIdleListener(resting)
        }
    }
    // Leaving the map puts the television back to the photos: a map there would no longer follow anything.
    DisposableEffect(Unit) { onDispose { ShowPlayer.hideMap() } }
    // A pin tapped while the map is on the television puts that photo up there; closing the photo puts the map back.
    val tvMap by ShowPlayer.tvMap.collectAsState()
    var mapWasOnTv by remember { mutableStateOf(false) }
    LaunchedEffect(viewing != null) {
        if (viewing != null) {
            mapWasOnTv = tvMap == ShowPlayer.TvMap.SHOWING || tvMap == ShowPlayer.TvMap.SENDING
        } else if (mapWasOnTv) {
            mapWasOnTv = false
            ShowPlayer.showMap(of, mapTitle, drawn?.let { tvView(it) })
        }
    }
    // While a photo is open over the map, a screen reader is kept off the map underneath it.
    val covered = viewing != null
    LaunchedEffect(covered, loaded) {
        mapView.importantForAccessibility =
            if (covered) android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES
        mapView.contentDescription = if (loaded == null) mapTitle else MapJson.mapWords(mapTitle, loaded.trackCount, loaded.total)
    }
    LaunchedEffect(loaded) {
        if (loaded == null) return@LaunchedEffect
        shown = loaded.photos
        mapView.getMapAsync { map ->
            val style = when {
                loaded.styleUrl != null -> Style.Builder().fromUri(loaded.styleUrl)
                loaded.styleJson != null -> Style.Builder().fromJson(loaded.styleJson)
                else -> Style.Builder().fromJson(MapJson.DEFAULT_STYLE)
            }
            map.setStyle(style) { s ->
                drawMap(map, s, loaded, mapView, scope, api, of, fontScale, onPhotos = { ids, tapped -> open(ids, tapped) }, onNote = { note = it }, onProblem = { problem = it }, onShown = { shown = it })
                drawn = map
            }
        }
    }

    if (helpOpen) {
        AlertDialog(
            onDismissRequest = { helpOpen = false },
            title = { Text("How to use the map") },
            text = {
                Column(Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    data?.let { Text("${MapJson.summary(it.trackCount, it.total)}.", fontWeight = FontWeight.Bold) }
                    Text("Tap a photo's pin to see that photo.")
                    Text("A circle with a number holds that many photos taken close together. Tap it to zoom in, or use the + and − buttons at the side.")
                    Text("Tap a route to see what it is.")
                    Text("\"Photos on this map\" opens every photo in the part of the map now showing, without touching the map.")
                }
            },
            confirmButton = { Button(onClick = { helpOpen = false }) { Text("Done") } },
        )
    }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().then(if (covered) Modifier.clearAndSetSemantics { } else Modifier)) {
            TopBar(mapTitle, onBack)
            Column(Modifier.fillMaxWidth().padding(start = ScreenEdge, end = ScreenEdge, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                val wrong = problem
                when {
                    loaded == null && wrong == null -> Progress("Fetching the map…")
                    loaded == null && wrong != null -> TryAgain(wrong) { again++ }
                    loaded != null && loaded.total == 0 && loaded.trackCount == 0 ->
                        Text("Nothing to put on the map here yet. A photo gets its place from the camera, from a route covering the moment it was taken, or from one a family member sets on the website.")
                    loaded != null && loaded.total == 0 -> Hint("${MapJson.summary(loaded.trackCount, loaded.total)}. Tap a route to see what it is.")
                    loaded != null && !short -> Hint("${MapJson.summary(loaded.trackCount, loaded.total)}. Tap a pin to see its photo.")
                }
                if (loaded != null && loaded.total > 0 && !short) {
                    TextButton(onClick = { helpOpen = true }) { ButtonIcon(AlbumIcons.Info); Text("How to use the map") }
                }
                if (loaded != null && wrong != null) Problem(wrong)
                if (loaded != null && loaded.total > 0) {
                    // The pins can only be tapped by sight: this opens the same photos without touching the map.
                    // Never greyed out: a tap before the map has drawn does nothing, and one while photos are coming is let be.
                    if (short) {
                        ButtonRow(
                            Modifier,
                            share(1f) { m -> OutlinedButton(modifier = m, onClick = { if (!busy) openInView() }) { Text("Photos on this map") } },
                            share(1f) { m -> OutlinedButton(modifier = m, onClick = { helpOpen = true }) { ButtonIcon(AlbumIcons.Info); Text("How to use the map") } },
                        )
                    } else {
                        OutlinedButton(onClick = { if (!busy) openInView() }) { Text("Photos on this map") }
                    }
                }
                if (busy) Text("Getting the photos…", style = MaterialTheme.typography.bodySmall, modifier = Modifier.announced())
                if (loaded != null) TvMapPanel(of, mapTitle) { drawn?.let { tvView(it) } }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                AndroidView(
                    factory = { mapView },
                    modifier = Modifier.fillMaxSize().semantics {
                        contentDescription = if (loaded == null) mapTitle else MapJson.mapWords(mapTitle, loaded.trackCount, loaded.total)
                    },
                )
                // Pinching is not something everybody can do: these zoom a step at a time.
                Column(Modifier.align(Alignment.CenterEnd).padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = drawn != null,
                        contentPadding = PaddingValues(0.dp),
                        modifier = Modifier.size(48.dp).semantics { contentDescription = "Zoom in" },
                        onClick = { drawn?.animateCamera(CameraUpdateFactory.zoomIn()) },
                    ) { Icon(AlbumIcons.Add, contentDescription = null, modifier = Modifier.size(28.dp)) }
                    Button(
                        enabled = drawn != null,
                        contentPadding = PaddingValues(0.dp),
                        modifier = Modifier.size(48.dp).semantics { contentDescription = "Zoom out" },
                        onClick = { drawn?.animateCamera(CameraUpdateFactory.zoomOut()) },
                    ) { Icon(AlbumIcons.Remove, contentDescription = null, modifier = Modifier.size(28.dp)) }
                }
                // OpenStreetMap asks for its credit to be seen on the map, not only behind the map's ⓘ button.
                if (loaded != null && loaded.styleUrl == null) {
                    Text(
                        "© OpenStreetMap contributors",
                        style = MaterialTheme.typography.labelSmall,
                        color = Color.Black,
                        modifier = Modifier.align(Alignment.BottomEnd).background(Color(0xB3FFFFFF)).padding(horizontal = 4.dp, vertical = 1.dp),
                    )
                }
                note?.let { said ->
                    Text(
                        said,
                        color = Color.White,
                        modifier = Modifier.align(Alignment.TopCenter).padding(8.dp).background(Color(0xCC000000)).padding(horizontal = 12.dp, vertical = 6.dp).announced(),
                    )
                }
            }
        }
        // Drawn over the map rather than in its place, so going back finds the map just where it was left.
        // It takes every touch that lands on it, so a tap on the photo never reaches the map underneath; and it does
        // so without being a button itself, so a screen reader finds the viewer's own buttons one by one.
        viewing?.let { items ->
            Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { } }) {
                Viewer(api, baseUrl, items, first, of.title.ifEmpty { null }, onClose = { viewing = null })
            }
        }
    }
}

/**
 * What the map shows now, for the television's map to follow. The television draws 256-pixel tiles where this map
 * draws 512-pixel ones, so the same view there is one zoom level more. Null if the map cannot say (it is closing).
 */
private fun tvView(map: MapLibreMap): TvMapView? = try {
    val camera = map.cameraPosition
    val target = camera.target
    val box = map.projection.visibleRegion.latLngBounds
    if (target == null) null else TvMapView(target.latitude, target.longitude, camera.zoom + 1, box.longitudeWest, box.latitudeSouth, box.longitudeEast, box.latitudeNorth)
} catch (e: RuntimeException) {
    null
}

/** Puts the tracks and photographs on a map whose style has loaded, and answers taps on them. */
private fun drawMap(
    map: MapLibreMap,
    style: Style,
    data: AlbumMap,
    view: MapView,
    scope: CoroutineScope,
    api: AlbumApi,
    of: MapOf,
    fontScale: Float,
    onPhotos: (List<String>, String?) -> Unit,
    onNote: (String?) -> Unit,
    onProblem: (String?) -> Unit,
    onShown: (MapPhotos) -> Unit,
) {
    val density = view.resources.displayMetrics.density
    val px = { dp: Float -> (dp * density).toInt() }
    // The numbers and pins grow with the phone's "Font size", as the app's words do, and are never under its least size.
    val grow = fontScale.coerceIn(1f, 2f)
    map.uiSettings.isRotateGesturesEnabled = false
    map.uiSettings.isTiltGesturesEnabled = false

    val tracks = GeoJsonSource("tracks", data.tracksJson)
    val photos = GeoJsonSource(
        "photos",
        MapJson.pinsJson(data.photos.pins),
        GeoJsonOptions().withCluster(true).withClusterRadius(48).withClusterMaxZoom(MapJson.CLUSTER_MAX_ZOOM),
    )
    val cells = GeoJsonSource("cells", MapJson.cellsJson(data.photos.cells))
    style.addSource(tracks)
    style.addSource(photos)
    style.addSource(cells)

    val google = Expression.eq(Expression.get("source"), "GOOGLE")
    // Location history is a guess at the way, so it is dashed and faint; a recorded track is drawn bold over white.
    style.addLayer(
        LineLayer("tracks-google", "tracks").withFilter(google).withProperties(
            PropertyFactory.lineColor(Expression.get("color")),
            PropertyFactory.lineWidth(2f),
            PropertyFactory.lineOpacity(0.6f),
            PropertyFactory.lineDasharray(arrayOf(2f, 2f)),
            PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
        ),
    )
    style.addLayer(
        LineLayer("tracks-casing", "tracks").withFilter(Expression.not(google)).withProperties(
            PropertyFactory.lineColor("#ffffff"),
            PropertyFactory.lineWidth(6f),
            PropertyFactory.lineOpacity(0.8f),
            PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
        ),
    )
    style.addLayer(
        LineLayer("tracks-line", "tracks").withFilter(Expression.not(google)).withProperties(
            PropertyFactory.lineColor(Expression.get("color")),
            PropertyFactory.lineWidth(3.5f),
            PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
        ),
    )
    val circleSize = { count: String -> Expression.step(Expression.get(count), Expression.literal(18f * grow), Expression.stop(10, 22f * grow), Expression.stop(50, 28f * grow)) }
    style.addLayer(
        CircleLayer("clusters", "photos").withFilter(Expression.has("point_count")).withProperties(
            PropertyFactory.circleColor(data.colours.cluster),
            PropertyFactory.circleRadius(circleSize("point_count")),
            PropertyFactory.circleStrokeWidth(3f),
            PropertyFactory.circleStrokeColor("#ffffff"),
            PropertyFactory.circleOpacity(0.9f),
        ),
    )
    style.addLayer(
        SymbolLayer("cluster-count", "photos").withFilter(Expression.has("point_count")).withProperties(
            PropertyFactory.textField(Expression.toString(Expression.get("point_count_abbreviated"))),
            PropertyFactory.textSize(16f * grow),
            PropertyFactory.textFont(arrayOf("Open Sans Semibold")),
            PropertyFactory.textAllowOverlap(true),
            PropertyFactory.textIgnorePlacement(true),
            PropertyFactory.textColor("#ffffff"),
        ),
    )
    style.addLayer(
        CircleLayer("cells", "cells").withProperties(
            PropertyFactory.circleColor(data.colours.cluster),
            PropertyFactory.circleRadius(circleSize("count")),
            PropertyFactory.circleStrokeWidth(3f),
            PropertyFactory.circleStrokeColor("#ffffff"),
            PropertyFactory.circleOpacity(0.9f),
        ),
    )
    style.addLayer(
        SymbolLayer("cell-count", "cells").withProperties(
            PropertyFactory.textField(Expression.toString(Expression.get("label"))),
            PropertyFactory.textSize(16f * grow),
            PropertyFactory.textFont(arrayOf("Open Sans Semibold")),
            PropertyFactory.textAllowOverlap(true),
            PropertyFactory.textIgnorePlacement(true),
            PropertyFactory.textColor("#ffffff"),
        ),
    )
    style.addLayer(
        CircleLayer("photo-points", "photos").withFilter(Expression.not(Expression.has("point_count"))).withProperties(
            PropertyFactory.circleColor(data.colours.marker),
            PropertyFactory.circleRadius(10f * grow),
            PropertyFactory.circleStrokeWidth(2.5f),
            PropertyFactory.circleStrokeColor("#ffffff"),
        ),
    )

    val b = data.bounds
    if (b != null) {
        val (west, south, east, north) = b
        try {
            map.moveCamera(CameraUpdateFactory.newLatLngBounds(LatLngBounds.from(north, east, south, west), px(48f)))
        } catch (e: Exception) {
            // Bounds the map will not take (a box past the poles, say): it opens on the whole world instead.
        }
        // One photograph, or a few on one spot, would otherwise open zoomed in as far as the map goes.
        if (map.cameraPosition.zoom > 15) map.moveCamera(CameraUpdateFactory.zoomTo(15.0))
    }

    map.addOnMapClickListener { at ->
        val point = map.projection.toScreenLocation(at)
        val cluster = map.queryRenderedFeatures(point, "clusters").firstOrNull()
        if (cluster != null) {
            onNote(null)
            val count = cluster.getNumberProperty("point_count")?.toInt() ?: 0
            val zoom = try {
                photos.getClusterExpansionZoom(cluster)
            } catch (e: Exception) {
                MapJson.CLUSTER_MAX_ZOOM + 1
            }
            // A group that only splits past the last zoom that groups is a heap of photographs on one spot: zooming
            // would only show the top pin of the heap, so they are shown instead.
            if (zoom > MapJson.CLUSTER_MAX_ZOOM && count <= MapJson.MOST_LISTED) {
                val leaves = try {
                    photos.getClusterLeaves(cluster, count.toLong(), 0).features() ?: emptyList()
                } catch (e: Exception) {
                    emptyList()
                }
                onPhotos(leaves.mapNotNull { it.getStringProperty("id") }, null)
            } else {
                val centre = (cluster.geometry() as? Point)?.let { LatLng(it.latitude(), it.longitude()) } ?: at
                map.animateCamera(CameraUpdateFactory.newLatLngZoom(centre, zoom.toDouble().coerceAtMost(map.maxZoomLevel)))
            }
            return@addOnMapClickListener true
        }
        val cell = map.queryRenderedFeatures(point, "cells").firstOrNull()
        if (cell != null) {
            onNote(null)
            val w = cell.getNumberProperty("west")?.toDouble()
            val s = cell.getNumberProperty("south")?.toDouble()
            val e = cell.getNumberProperty("east")?.toDouble()
            val n = cell.getNumberProperty("north")?.toDouble()
            val before = map.cameraPosition.zoom
            if (w != null && s != null && e != null && n != null && (e > w || n > s)) {
                try {
                    map.moveCamera(CameraUpdateFactory.newLatLngBounds(LatLngBounds.from(n, e, s, w), px(48f)))
                } catch (ex: Exception) {
                    // A box the map will not take: the zoom below still goes one step in.
                }
            } else map.moveCamera(CameraUpdateFactory.newLatLng(at))
            // At least a step in, so a tap always gets closer to the photographs in it.
            if (map.cameraPosition.zoom < before + 1) map.moveCamera(CameraUpdateFactory.zoomTo((before + 1).coerceAtMost(map.maxZoomLevel)))
            return@addOnMapClickListener true
        }
        // A fingertip is wider than a pin: every pin near the tap counts, nearest first, so pins on top of one
        // another can all be reached.
        val r = 20f * density
        val near = map.queryRenderedFeatures(RectF(point.x - r, point.y - r, point.x + r, point.y + r), "photo-points")
        if (near.isNotEmpty()) {
            onNote(null)
            val sorted = near.mapNotNull { f ->
                val id = f.getStringProperty("id") ?: return@mapNotNull null
                val p = f.geometry() as? Point ?: return@mapNotNull null
                val there: PointF = map.projection.toScreenLocation(LatLng(p.latitude(), p.longitude()))
                val dx = there.x - point.x
                val dy = there.y - point.y
                id to (dx * dx + dy * dy)
            }.sortedBy { it.second }.map { it.first }.distinct()
            onPhotos(sorted, sorted.firstOrNull())
            return@addOnMapClickListener true
        }
        val line = map.queryRenderedFeatures(RectF(point.x - r / 2, point.y - r / 2, point.x + r / 2, point.y + r / 2), "tracks-line", "tracks-google").firstOrNull()
        if (line != null) {
            onNote(trackNote(line))
            return@addOnMapClickListener true
        }
        onNote(null)
        false
    }

    // A map too big to send whole is asked for what is in view each time it settles, as the website's map is.
    if (!data.photos.complete) {
        var asking: Job? = null
        val ask = {
            asking?.cancel()
            val region = map.projection.visibleRegion.latLngBounds
            val zoom = map.cameraPosition.zoom
            asking = scope.launch {
                // A short wait, so a map still being moved about asks once, when it stops.
                delay(250)
                val answer = askAlbum(onProblem) { api.mapView(of, region.longitudeWest, region.latitudeSouth, region.longitudeEast, region.latitudeNorth, zoom) }
                if (answer != null && !view.isDestroyed) {
                    photos.setGeoJson(MapJson.pinsJson(answer.pins))
                    cells.setGeoJson(MapJson.cellsJson(answer.cells))
                    onShown(answer)
                }
            }
        }
        map.addOnCameraIdleListener { ask() }
        ask()
    }
}

private fun trackNote(f: Feature): String {
    val activity = if (f.hasProperty("activityTitle")) f.getStringProperty("activityTitle") else null
    val name = if (f.hasProperty("name")) f.getStringProperty("name") else null
    val distance = if (f.hasProperty("distanceM")) f.getNumberProperty("distanceM")?.toDouble() else null
    return MapJson.trackLabel(activity, name, distance)
}
