package com.cieply.album.screens

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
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

    private val box: @Composable () -> Unit = { OutlinedTextField(value = "", onValueChange = {}, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth()) }

    private fun settle() = repeat(20) {
        Thread.sleep(20)
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        rule.mainClock.advanceTimeBy(100)
    }

    /** Shown without waiting for it to settle, so that something can be done to its window first. */
    private fun showThen(content: @Composable () -> Unit, then: (android.app.Dialog) -> Unit) {
        rule.runOnUiThread { rule.activity.setContent { AlbumTheme(dark = false) { Surface(Modifier.fillMaxSize()) { content() } } } }
        settle()
        val dialog = org.robolectric.shadows.ShadowDialog.getLatestDialog() ?: error("no dialog was shown")
        rule.runOnUiThread { then(dialog) }
        settle()
        rule.waitForIdle()
    }

    private val alertWithABox: @Composable () -> Unit = { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = box) }

    @Test
    fun boxLeftAloneAfterShowing() = showThen(alertWithABox) {}

    @Test
    fun boxWithFocusBlocked() = showThen(alertWithABox) {
        val decor = it.window!!.decorView as android.view.ViewGroup
        decor.descendantFocusability = android.view.ViewGroup.FOCUS_BLOCK_DESCENDANTS
        decor.clearFocus()
    }

    @Test
    fun boxInWindowThatTakesNoFocus() = showThen(alertWithABox) { it.window!!.addFlags(android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) }

    @Test
    fun boxSwitchedOff() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { OutlinedTextField(value = "", onValueChange = {}, enabled = false, label = { Text("Title") }, singleLine = true) }) }

    @Test
    fun boxReadOnly() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { OutlinedTextField(value = "", onValueChange = {}, readOnly = true, label = { Text("Title") }, singleLine = true) }) }

    @Test
    fun boxWithoutLabel() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { OutlinedTextField(value = "", onValueChange = {}, singleLine = true) }) }

    @Test
    fun plainBox() = show { AlertDialog(onDismissRequest = {}, confirmButton = { Button(onClick = {}) { Text("OK") } }, text = { androidx.compose.foundation.text.BasicTextField(value = "", onValueChange = {}) }) }

    @Test
    fun alertWithBox() = show(alertWithABox)
}
