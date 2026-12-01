package com.cieply.album.screens

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.window.DialogProperties
import com.cieply.album.AlbumTheme
import com.cieply.album.DialogBody
import com.cieply.album.Hint
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** TEMPORARY: finds which part of a dialog keeps the screenshot tests from settling. Removed once that is known. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h892dp-xhdpi")
class DialogProbeTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Before
    fun start() {
        rule.mainClock.autoAdvance = false
    }

    private fun show(content: @Composable () -> Unit) = rule.setContent { AlbumTheme(dark = false) { Surface(Modifier.fillMaxSize()) { content() } } }

    @Test
    fun alertWithWords() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { Text("Words") }) }

    @Test
    fun alertThatStaysOnOutsideTap() = show { AlertDialog(onDismissRequest = {}, properties = DialogProperties(dismissOnClickOutside = false), confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { Text("Words") }) }

    @Test
    fun alertWithBox() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { OutlinedTextField(value = "", onValueChange = {}, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth()) }) }

    @Test
    fun alertWithScrollingWords() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { DialogBody { Text("Words") } }) }

    @Test
    fun alertWithScrollingBox() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { DialogBody { OutlinedTextField(value = "", onValueChange = {}, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth()) } }) }

    @Test
    fun scrollingBoxOnThePage() = show { DialogBody { OutlinedTextField(value = "", onValueChange = {}, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth()); Hint("A hint.") } }

    @Test
    fun alertWithTitleAndDismiss() = show { AlertDialog(onDismissRequest = {}, title = { Text("New trip") }, confirmButton = { Button(enabled = false, onClick = {}) { Text("Make the trip") } }, dismissButton = { Button(onClick = {}) { Text("Cancel") } }, text = { Text("Words") }) }
}
