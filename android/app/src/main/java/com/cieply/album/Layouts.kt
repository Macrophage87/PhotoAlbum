package com.cieply.album

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/*
 * Pieces of layout that keep working when the phone's "Font size" is turned right up: a dialog's form that scrolls
 * rather than losing its last lines, and a line of words with a button beside it that goes under the words instead of
 * squeezing them to nothing.
 */

/**
 * The fields of a dialog that asks for something. A dialog does not scroll its words by itself, so on a small phone,
 * with the keyboard up or at a large font, the last fields and any problem would be cut off: this scrolls instead.
 */
@Composable
fun DialogBody(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
}

/**
 * A line of words with a button that goes with it ("Looking for “beach”." and Clear). Side by side when there is room;
 * with the letters made large, the words take the whole width and the button goes full width under them.
 */
@Composable
fun WordsAndButton(words: String, modifier: Modifier = Modifier, button: @Composable (Modifier) -> Unit) {
    if (bigText()) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(words, style = MaterialTheme.typography.bodyMedium)
            button(Modifier.fillMaxWidth())
        }
    } else {
        Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(words, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            button(Modifier)
        }
    }
}

/**
 * The box to type what to look for, with "Find" beside it; at a large font "Find" goes full width under the box, so
 * the box keeps the whole width for the words being typed.
 */
@Composable
fun SearchRow(value: String, onChange: (String) -> Unit, label: String, onSearch: () -> Unit, modifier: Modifier = Modifier) {
    if (bigText()) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SearchField(value, onChange, label, Modifier.fillMaxWidth(), onSearch = onSearch)
            Button(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), onClick = onSearch) { Text("Find") }
        }
    } else {
        Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SearchField(value, onChange, label, Modifier.weight(1f), onSearch = onSearch)
            Button(modifier = Modifier.heightIn(min = 56.dp), onClick = onSearch) { Text("Find") }
        }
    }
}

/*
 * Moving chosen photos to a trip, an activity or a collection. What is still to be done is said in words above the
 * button, and the button keeps saying what it does: a greyed-out button is too faint to read, so the instruction was
 * lost on it.
 */

/** The move button's words: what it does, with how many when some are chosen. */
fun moveLabel(busy: Boolean, chosen: Int): String = when {
    busy -> "Putting them there…"
    chosen == 0 -> "Put them there"
    else -> "Put $chosen there"
}

/** What is still to do before photos can be moved, or null when nothing is. */
fun moveStep(chosen: Int, whereChosen: Boolean): String? = when {
    chosen == 0 -> "First tap photos to choose them."
    !whereChosen -> "Now tap the line above to say where the ${if (chosen == 1) "photo goes" else "$chosen go"}."
    else -> null
}

/** The step still to do before moving, said plainly above the button. */
@Composable
fun MoveHint(chosen: Int, whereChosen: Boolean) {
    moveStep(chosen, whereChosen)?.let { Text(it, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.announced()) }
}
