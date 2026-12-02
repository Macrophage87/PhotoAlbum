package com.cieply.album

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CalendarContract
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The events in the phone's calendars (Google Calendar's among them, as the phone keeps a copy), read only, for
 * choosing photos by an event's days. Nothing read here leaves the phone.
 */
object CalendarEvents {
    /** How far back the list reaches: far enough for most trips and birthdays anyone would still be adding. */
    private const val YEARS_BACK = 5L

    /** The most events listed, newest first. */
    const val LIMIT = 2000

    fun allowed(context: Context) = ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED

    /** Events from five years ago up to the end of today, newest first. Blocking. */
    fun recent(context: Context, nowMs: Long = System.currentTimeMillis()): List<CalendarEvent> {
        if (!allowed(context)) return emptyList()
        val begin = nowMs - YEARS_BACK * 366 * 24 * 60 * 60 * 1000
        val end = nowMs + 24 * 60 * 60 * 1000
        val columns = arrayOf(
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY,
            CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
        )
        val found = ArrayList<CalendarEvent>()
        try {
            CalendarContract.Instances.query(context.contentResolver, columns, begin, end)?.use { cursor ->
                while (cursor.moveToNext()) {
                    val title = if (cursor.isNull(0)) "" else cursor.getString(0).trim()
                    val start = cursor.getLong(1)
                    if (start > nowMs) continue
                    found += CalendarEvent(
                        title = title.ifEmpty { "(No title)" },
                        beginMs = start,
                        endMs = if (cursor.isNull(2)) start else cursor.getLong(2),
                        allDay = !cursor.isNull(3) && cursor.getInt(3) == 1,
                        calendar = if (cursor.isNull(4)) "" else cursor.getString(4),
                    )
                }
            }
        } catch (e: Exception) {
            // A calendar that cannot be read lists nothing; the screen says so.
        }
        return found.sortedByDescending { it.beginMs }.take(LIMIT)
    }
}

/**
 * "From an event in my calendar": the phone's calendar events, newest first, with a box to find one by name. Asks for
 * the calendar the first time. `onPick` is given the event chosen.
 */
@Composable
internal fun EventsPage(onPick: (CalendarEvent) -> Unit, onBack: () -> Unit) {
    val context = LocalContext.current
    var asked by remember { mutableIntStateOf(0) }
    var refused by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        refused = !ok
        asked++
    }
    val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { asked++ }
    val allowed = remember(asked) { CalendarEvents.allowed(context) }
    val events by produceState<List<CalendarEvent>?>(initialValue = null, allowed) {
        value = if (allowed) withContext(Dispatchers.IO) { CalendarEvents.recent(context) } else emptyList()
    }
    var words by remember { mutableStateOf("") }
    BackHandler(onBack = onBack)
    LaunchedEffect(Unit) { if (!allowed) permission.launch(Manifest.permission.READ_CALENDAR) }

    Page("Choose an event", onBack) {
        Column(Modifier.padding(horizontal = ScreenEdge, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!allowed) {
                Text("To list your events, the app needs to read this phone's calendar. It only reads it, and nothing from it leaves the phone.")
                Button(onClick = { permission.launch(Manifest.permission.READ_CALENDAR) }) { Text("Allow the calendar") }
                if (refused) {
                    Hint("If tapping the button does nothing, Android has stopped asking. Tap below, then Permissions, then Calendar, and choose Allow.")
                    OutlinedButton(onClick = {
                        try {
                            settings.launch(Battery.appPage(context))
                        } catch (e: ActivityNotFoundException) {
                            // A phone without that page: the words above still say where to go.
                        }
                    }) { Text("Open the app's settings") }
                }
            } else {
                SearchField(words, { words = it }, "Find an event by name", Modifier.fillMaxWidth(), onSearch = {})
            }
        }
        val all = events
        if (allowed) {
            if (all == null) {
                Column(Modifier.padding(horizontal = ScreenEdge)) { Progress("Reading your calendar…") }
            } else {
                val shown = remember(all, words) { PickFilters.matching(all, words) }
                LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(horizontal = ScreenEdge)) {
                    if (all.isEmpty()) {
                        item { Hint("No events were found in this phone's calendars from the last five years.", Modifier.padding(vertical = 12.dp)) }
                    } else if (shown.isEmpty()) {
                        item { Hint("No event has that name. Try fewer words.", Modifier.padding(vertical = 12.dp)) }
                    }
                    items(shown.take(300)) { event ->
                        val (from, to) = PickFilters.eventDays(event)
                        Line(event.title, listOf(PickFilters.daysText(from, to), event.calendar).filter { it.isNotBlank() }.joinToString(" · ")) { onPick(event) }
                    }
                    if (shown.size > 300) item { Hint("Showing the newest 300. Type part of the name to find an older one.", Modifier.padding(vertical = 12.dp)) }
                }
            }
        }
    }
}
