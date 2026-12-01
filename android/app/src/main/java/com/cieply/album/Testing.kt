package com.cieply.album

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/*
 * "For testing": trying one file, to see what Android hands over and what the album makes of it. It was at the foot
 * of Settings, where a member scrolling down met their own photos and tapped one expecting to see it; it is a step
 * further back now, behind a line that says what it is for.
 */

@Composable
internal fun TestingScreen(onBack: () -> Unit, onPick: (Uri, Origin) -> Unit) {
    val context = LocalContext.current
    val systemPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) onPick(uri, Origin.SYSTEM_PICKER)
    }
    val fileChooser = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) onPick(uri, Origin.FILE_CHOOSER)
    }
    val access = remember { Media.libraryAccess(context) }
    val library by produceState(initialValue = emptyList<LibraryItem>()) {
        value = withContext(Dispatchers.IO) { Media.recent(context) }
    }

    Page("For testing", onBack, wide = true) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 104.dp),
            modifier = Modifier.fillMaxSize().padding(horizontal = ScreenEdge),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                Column(Modifier.padding(top = 4.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Hint("This page is for checking how the app treats one photo or video. To add photos, use \"Add photos and videos\" instead.")
                    Text("Try one file", style = MaterialTheme.typography.titleSmall)
                    Hint("Pick one thing to see what Android hands over and what the album makes of it. Each way of picking is tested separately, because Android treats them differently.")
                    OutlinedButton(
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { systemPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) },
                    ) { Text("Pick with Android's photo picker") }
                    OutlinedButton(
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { fileChooser.launch(arrayOf("image/*", "video/*")) },
                    ) { Text("Pick with Android's file chooser") }
                    Text("Or tap one from this phone's library:", style = MaterialTheme.typography.titleSmall)
                    if (library.isEmpty()) {
                        Hint(if (access == LibraryAccess.NONE) "Allow access to photos in Settings to see the library here." else "Nothing to show yet.")
                    }
                }
            }
            items(library, key = { it.uri.toString() }) { entry ->
                Box(Modifier.photoTile().clickable(onClickLabel = "try this one", role = Role.Button) { onPick(entry.uri, Origin.LIBRARY) }) {
                    Thumbnail(entry.uri, Modifier.fillMaxSize(), description = if (entry.video) "Video" else "Photo")
                    if (entry.video) TileMark("Video", Modifier.align(Alignment.BottomStart))
                }
            }
        }
    }
}
