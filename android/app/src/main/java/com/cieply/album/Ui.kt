package com.cieply.album

import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.unit.Density
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CardColors
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/*
 * The pieces every screen is built from, so that a button, a heading or a row looks and behaves the same wherever it
 * is. They are made for the family's older members first: everything to tap is at least 48dp high (most are 52dp or
 * more), nothing is said by colour alone, and each says what it is to a screen reader.
 *
 * Button, OutlinedButton, TextButton and Card carry the names of Material's own on purpose: a screen that writes
 * `Button(...)` gets the album's, with no way to pick up the smaller Material one by mistake.
 */

/** The side margin of every screen. */
val ScreenEdge: Dp = 16.dp

private val ButtonPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp)

/*
 * A button fills the width it is given unless told otherwise: the wider it is, the easier it is to press. Buttons
 * that share a row are given equal shares of it (`ButtonRow`, or `Modifier.weight(1f)` each); only a small button
 * beside a line of words asks for `Modifier` to keep to the size of its own words.
 */

/** The one thing a screen most wants done: filled. */
@Composable
fun Button(
    onClick: () -> Unit,
    modifier: Modifier = Modifier.fillMaxWidth(),
    enabled: Boolean = true,
    colors: ButtonColors = ButtonDefaults.buttonColors(),
    border: BorderStroke? = null,
    contentPadding: PaddingValues = ButtonPadding,
    content: @Composable RowScope.() -> Unit,
) {
    androidx.compose.material3.Button(
        onClick = onClick,
        modifier = modifier.heightIn(min = 52.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.medium,
        colors = colors,
        border = border,
        contentPadding = contentPadding,
        content = content,
    )
}

/** Something else that can be done here: an outline, drawn dark enough to be seen as a button. */
@Composable
fun OutlinedButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier.fillMaxWidth(),
    enabled: Boolean = true,
    border: BorderStroke? = null,
    contentPadding: PaddingValues = ButtonPadding,
    content: @Composable RowScope.() -> Unit,
) {
    androidx.compose.material3.OutlinedButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 52.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.medium,
        border = border ?: BorderStroke(1.5.dp, if (enabled) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.outlineVariant),
        contentPadding = contentPadding,
        content = content,
    )
}

/** A quieter second choice beside a filled button: tinted, with no outline. */
@Composable
fun TonalButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier.fillMaxWidth(),
    enabled: Boolean = true,
    contentPadding: PaddingValues = ButtonPadding,
    content: @Composable RowScope.() -> Unit,
) {
    androidx.compose.material3.FilledTonalButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 52.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.medium,
        colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer),
        contentPadding = contentPadding,
        content = content,
    )
}

/** The least of a screen's buttons: words alone, still with a full-sized place to tap. */
@Composable
fun TextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    androidx.compose.material3.TextButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 48.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.medium,
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
        content = content,
    )
}

/** A button's picture, before its words. The words say what the button does, so the picture is not read out. */
@Composable
fun ButtonIcon(icon: ImageVector) {
    Icon(icon, contentDescription = null, modifier = Modifier.size(22.dp))
    Spacer(Modifier.width(8.dp))
}

/** A panel that holds a few things that belong together: a quiet tint and a thin edge, no shadow. */
@Composable
fun Card(
    modifier: Modifier = Modifier,
    colors: CardColors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow, contentColor = MaterialTheme.colorScheme.onSurface),
    border: BorderStroke? = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    content: @Composable ColumnScope.() -> Unit,
) {
    androidx.compose.material3.Card(modifier = modifier, shape = MaterialTheme.shapes.medium, colors = colors, border = border, content = content)
}

/**
 * The top of a screen: the way back, what the screen is, and the one or two things it can do. It stays put while
 * what is under it scrolls, so Back is always where it was. The title is the screen's heading to a screen reader.
 */
@Composable
fun TopBar(title: String, onBack: (() -> Unit)? = null, actions: @Composable RowScope.() -> Unit = {}) {
    Surface(color = MaterialTheme.colorScheme.surface) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = if (onBack == null) ScreenEdge else 4.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) {
                IconButton(onClick = onBack, modifier = Modifier.size(56.dp)) {
                    Icon(AlbumIcons.Back, contentDescription = "Back", modifier = Modifier.size(28.dp), tint = MaterialTheme.colorScheme.onSurface)
                }
            }
            Text(
                title,
                style = if (onBack == null) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(vertical = 8.dp).semantics { heading() },
            )
            actions()
        }
    }
}

/** One of a top bar's actions: a picture alone, so it always carries the words a screen reader says. */
@Composable
fun BarAction(icon: ImageVector, says: String, enabled: Boolean = true, tint: Color = MaterialTheme.colorScheme.onSurface, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(52.dp)) {
        Icon(icon, contentDescription = says, modifier = Modifier.size(26.dp), tint = if (enabled) tint else tint.copy(alpha = 0.38f))
    }
}

/** How wide words and forms are let to run on a tablet, so a line is never too long to read; photos use the full width. */
val ReadingWidth: Dp = 720.dp

/**
 * A whole screen: its top bar, and under it whatever the screen holds. On a tablet a page of words and buttons is
 * kept to a comfortable width in the middle; `wide` is for pages of photos, which use all the room there is.
 */
@Composable
fun Page(title: String, onBack: (() -> Unit)?, wide: Boolean = false, actions: @Composable RowScope.() -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    // Its name is said by a screen reader when it opens: screens here change without anything else saying so.
    Column(Modifier.fillMaxSize().semantics { paneTitle = title }) {
        // The bar keeps to the screen's edges, so Back is always in the corner; what is under it is kept narrow.
        TopBar(title, onBack, actions)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
            Column((if (wide) Modifier else Modifier.widthIn(max = ReadingWidth)).fillMaxSize()) { content() }
        }
    }
}

/** Whether the screen is as wide as a tablet's (or a phone on its side wide enough to be laid out like one). */
@Composable
fun isWide(): Boolean = LocalConfiguration.current.let { it.screenWidthDp >= 600 && it.screenHeightDp >= 480 }

/** Whether the phone's "Font size" is turned up far enough that buttons side by side would squeeze their words. */
@Composable
fun bigText(): Boolean = LocalDensity.current.fontScale > 1.3f

/**
 * Buttons that share a row, each given its share of the width; with the phone's letters turned up large they are
 * stacked instead, each the full width, so no word is squeezed or cut.
 */
@Composable
fun ButtonRow(modifier: Modifier = Modifier, vararg buttons: Pair<Float, @Composable (Modifier) -> Unit>) {
    if (buttons.isEmpty()) return
    if (bigText()) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) { for ((_, button) in buttons) button(Modifier.fillMaxWidth()) }
    } else {
        Row(modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) { for ((share, button) in buttons) button(Modifier.weight(share).fillMaxHeight()) }
    }
}

/** One button of a ButtonRow, with its share of the row's width. */
fun share(weight: Float, button: @Composable (Modifier) -> Unit): Pair<Float, @Composable (Modifier) -> Unit> = weight to button

/**
 * A word under a picture in the bar: it grows with the phone's letters only so far, as its place in the bar cannot,
 * and where the bar is narrow (a small phone, or "Display size" turned up) it is drawn a little smaller to fit rather
 * than being cut off, never below the app's least size.
 */
@Composable
private fun BarLabel(text: String) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(1.3f))) {
        val style = MaterialTheme.typography.labelMedium.copy(color = LocalContentColor.current)
        androidx.compose.foundation.text.BasicText(
            text,
            style = style,
            maxLines = 1,
            softWrap = false,
            autoSize = androidx.compose.foundation.text.TextAutoSize.StepBased(minFontSize = 15.sp, maxFontSize = style.fontSize),
        )
    }
}

/** How many dp wide a photo's square should at least be in a grid: bigger on a tablet, so they are not specks. */
@Composable
fun tileSize(): Dp = if (isWide()) 148.dp else 108.dp

/** A big heading inside a page (the app's name on the sign-in screen, say). */
@Composable
internal fun Heading(text: String) {
    Text(text, style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.semantics { heading() })
}

/** The heading of one part of a page: "Trips", "Who is in it". */
@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface, modifier = modifier.padding(top = 8.dp).semantics { heading() })
}

/** Words that explain what is beside them: a little smaller and quieter than the rest, never small. */
@Composable
fun Hint(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = modifier)
}

@Composable
private fun Note(text: String, icon: ImageVector, container: Color, content: Color, modifier: Modifier) {
    Row(
        modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).background(container).padding(horizontal = 12.dp, vertical = 10.dp).announced(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(icon, contentDescription = null, tint = content, modifier = Modifier.size(22.dp))
        Text(text, color = content, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
    }
}

/** "It went well", said so that it is seen (a tick as well as the colour) and read out by a screen reader. */
@Composable
fun Said(text: String, modifier: Modifier = Modifier) {
    val colors = LocalAlbumColors.current
    Note(text, AlbumIcons.CheckCircle, colors.goodContainer, colors.onGoodContainer, modifier)
}

/** Something went wrong or needs attention, said the same way. */
@Composable
fun Problem(text: String, modifier: Modifier = Modifier) {
    Note(text, AlbumIcons.Warning, MaterialTheme.colorScheme.errorContainer, MaterialTheme.colorScheme.onErrorContainer, modifier)
}

/** What went wrong with fetching something, and a button to ask again. */
@Composable
fun TryAgain(problem: String, onRetry: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Problem(problem)
        OutlinedButton(onClick = onRetry) { Text("Try again") }
    }
}

/** Something is being fetched or done: a turning ring, and what is being waited for. */
@Composable
internal fun Progress(text: String) {
    Row(Modifier.padding(vertical = 8.dp).announced(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 3.dp)
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * A row in a list. With `chosen` left out it is something to open or do, and shows an arrow. With `chosen` given it
 * is one choice among several: a ring that fills with a tick when it is the one in force, said to a screen reader as
 * selected or not.
 */
@Composable
internal fun Line(title: String, detail: String = "", chosen: Boolean? = null, icon: ImageVector? = null, onClick: () -> Unit) {
    val picked = chosen == true
    val shape = MaterialTheme.shapes.medium
    val tap = if (chosen == null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier.selectable(selected = picked, onClick = onClick)
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp).clip(shape)
            .background(if (picked) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerLow)
            .border(if (picked) 2.dp else 1.dp, if (picked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline, shape)
            .then(tap).heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (chosen != null) {
            Icon(
                if (picked) AlbumIcons.CheckCircle else AlbumIcons.Circle,
                contentDescription = null,
                tint = if (picked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
                modifier = Modifier.size(26.dp),
            )
        } else if (icon != null) {
            Box(Modifier.size(40.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSecondaryContainer, modifier = Modifier.size(24.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = if (picked) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface)
            if (detail.isNotEmpty()) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = if (picked) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (chosen == null) Icon(AlbumIcons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(24.dp))
    }
}

/**
 * One of a few short choices side by side ("By day", "2024", a person's name): filled, with a tick, when it is on.
 * `multi` says several can be on at once, which a screen reader then calls a checkbox and not a radio button.
 */
@Composable
fun ChoiceChip(label: String, chosen: Boolean, modifier: Modifier = Modifier, multi: Boolean = false, onClick: () -> Unit) {
    val shape = RoundedCornerShape(26.dp)
    Row(
        modifier.heightIn(min = 48.dp).clip(shape)
            .background(if (chosen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface)
            .border(1.5.dp, if (chosen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline, shape)
            .then(if (multi) Modifier.toggleable(value = chosen, role = Role.Checkbox, onValueChange = { onClick() }) else Modifier.selectable(selected = chosen, role = Role.RadioButton, onClick = onClick))
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
    ) {
        if (chosen) Icon(AlbumIcons.Check, contentDescription = null, tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size(20.dp))
        Text(label, style = MaterialTheme.typography.labelLarge, fontWeight = if (chosen) FontWeight.Bold else FontWeight.Normal, color = if (chosen) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}

/**
 * Choices or buttons in rows of equal widths that fill the page: `narrow` to a row on a phone, `wide` on a tablet.
 * Wide, even places to tap are easier to hit than ones sized by their words, and no label is cut short to fit.
 */
/** One place in `EvenRows`, given the width it is to fill. */
fun cell(content: @Composable (Modifier) -> Unit): @Composable (Modifier) -> Unit = content

@Composable
fun EvenRows(cells: List<@Composable (Modifier) -> Unit>, narrow: Int = 2, wide: Int = 4, modifier: Modifier = Modifier) {
    val perRow = if (bigText()) 1 else if (androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp >= 600) wide else narrow
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in cells.chunked(perRow)) {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (cell in row) cell(Modifier.weight(1f).fillMaxHeight())
                repeat(perRow - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

/** Two or three choices that fill one row between them, exactly one of them on: "Trips | Collections". */
@Composable
fun Segmented(options: List<String>, selected: Int, modifier: Modifier = Modifier, onSelect: (Int) -> Unit) {
    val shape = MaterialTheme.shapes.medium
    Row(modifier.fillMaxWidth().height(IntrinsicSize.Min).clip(shape).background(MaterialTheme.colorScheme.surfaceContainerHigh).border(1.dp, MaterialTheme.colorScheme.outline, shape).padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        options.forEachIndexed { i, label ->
            val on = i == selected
            Row(
                Modifier.weight(1f).fillMaxHeight().heightIn(min = 48.dp).clip(MaterialTheme.shapes.small)
                    .background(if (on) MaterialTheme.colorScheme.primary else Color.Transparent)
                    .selectable(selected = on, role = Role.Tab, onClick = { onSelect(i) })
                    .padding(horizontal = 8.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
            ) {
                // A tick as well as the colour, so which is on is not told by colour alone.
                if (on) Icon(AlbumIcons.Check, contentDescription = null, tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size(20.dp))
                Text(label, style = MaterialTheme.typography.labelLarge, color = if (on) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/**
 * A setting that is on or off. The whole row is the switch, so a tap anywhere flips it and a screen reader says
 * what it is for with "on" or "off".
 */
@Composable
fun SwitchRow(title: String, detail: String, on: Boolean, modifier: Modifier = Modifier, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = onChange).heightIn(min = 56.dp).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            if (detail.isNotEmpty()) Hint(detail)
        }
        Switch(checked = on, onCheckedChange = null, enabled = enabled)
    }
}

/** The box words to look for are typed in: a magnifying glass, the words, and a cross to rub them out. */
@Composable
fun SearchField(value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, onSearch: () -> Unit) {
    // Saying the words instead of typing them: the phone's own voice typing listens, and what it hears is looked for
    // straight away. Nothing is recorded or kept by the app.
    val context = androidx.compose.ui.platform.LocalContext.current
    val change = androidx.compose.runtime.rememberUpdatedState(onChange)
    val find = androidx.compose.runtime.rememberUpdatedState(onSearch)
    val listener = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
        val heard = result.data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim()
        if (result.resultCode == android.app.Activity.RESULT_OK && !heard.isNullOrEmpty()) {
            change.value(heard)
            find.value()
        }
    }
    val listen = {
        try {
            listener.launch(
                android.content.Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "Say what to look for"),
            )
        } catch (e: Exception) {
            android.widget.Toast.makeText(context, "This phone has no voice typing to listen with.", android.widget.Toast.LENGTH_LONG).show()
        }
    }
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        placeholder = { Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        singleLine = true,
        shape = RoundedCornerShape(28.dp),
        // With the letters made large the magnifying glass goes, so the words typed have its room.
        leadingIcon = if (bigText()) null else { { Icon(AlbumIcons.Search, contentDescription = null) } },
        trailingIcon = {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(end = 4.dp)) {
                if (value.isNotEmpty()) {
                    IconButton(onClick = { onChange("") }, modifier = Modifier.size(48.dp)) { Icon(AlbumIcons.Close, contentDescription = "Clear the words") }
                }
                IconButton(onClick = listen, modifier = Modifier.size(48.dp)) { Icon(AlbumIcons.Mic, contentDescription = "Say what to look for", tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp)) }
            }
        },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onSearch() }),
        // The words in the empty box are its name; once something is typed over them it is named for a screen reader.
        modifier = if (value.isEmpty()) modifier else modifier.semantics { contentDescription = label },
    )
}

/** A photo's square in a grid: rounded a little, with the grey that shows until the picture has come. */
@Composable
fun Modifier.photoTile(): Modifier = aspectRatio(1f).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceContainerHighest)

/** Over a photo that has been chosen: a tint and a large tick, so it is plain at a glance which ones are. */
@Composable
fun PickedOverlay() {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)).border(4.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(6.dp))) {
        Box(Modifier.align(Alignment.TopEnd).padding(6.dp).size(30.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary), contentAlignment = Alignment.Center) {
            Icon(AlbumIcons.Check, contentDescription = null, tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size(22.dp))
        }
    }
}

/** Over a photo that cannot be chosen (somebody else's, or already in the album): washed out. */
@Composable
fun DimOverlay() {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface.copy(alpha = 0.65f)))
}

/** The small label in a tile's corner. Only "Not yours" is read out: the others repeat what the tile already says. */
@Composable
internal fun TileMark(mark: String, modifier: Modifier = Modifier, good: Boolean = false) {
    val box = modifier.padding(4.dp).clip(RoundedCornerShape(6.dp)).background(if (good) Color(0xFF14522B) else Color(0xD9000000)).padding(horizontal = 6.dp, vertical = 2.dp)
    Text(mark, color = Color.White, style = MaterialTheme.typography.labelSmall, modifier = if (mark == "Not yours") box else box.clearAndSetSemantics { })
}

/** One of the places the bottom bar goes. */
enum class Tab(val label: String, val icon: ImageVector) {
    HOME("Home", AlbumIcons.Home),
    PHOTOS("Photos", AlbumIcons.Photo),
    ADD("Add", AlbumIcons.Add),
    TRIPS("Trips", AlbumIcons.Albums),
    MORE("More", AlbumIcons.Menu),
}

/**
 * One of the app's four main pages with the way to the other three: a bar along the bottom on a phone, and a rail
 * down the side on a tablet, where the bottom is a long way from the hands. In the middle of it is "Add", which is
 * not a page but the way to put photos in the album, so that is one tap from anywhere too.
 */
@Composable
fun TabFrame(at: Tab, onGo: (Tab) -> Unit, content: @Composable () -> Unit) {
    // A phone on its side is too short for the bottom bar and the photos both: it has the rail at the side, which
    // scrolls when the screen is too short for all of it.
    val sideways = LocalConfiguration.current.let { it.screenWidthDp > it.screenHeightDp && it.screenHeightDp < 480 }
    if (isWide() || sideways) {
        Row(Modifier.fillMaxSize()) {
            NavigationRail(containerColor = MaterialTheme.colorScheme.surfaceContainer, modifier = Modifier.width(104.dp).fillMaxHeight().background(MaterialTheme.colorScheme.surfaceContainer).verticalScroll(rememberScrollState())) {
                Spacer(Modifier.size(12.dp))
                for (tab in Tab.values()) {
                    NavigationRailItem(
                        selected = tab == at,
                        onClick = { onGo(tab) },
                        icon = { if (tab == Tab.ADD) AddMark() else Icon(tab.icon, contentDescription = null, modifier = Modifier.size(28.dp)) },
                        label = { BarLabel(tab.label) },
                        colors = NavigationRailItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.onPrimary,
                            selectedTextColor = MaterialTheme.colorScheme.primary,
                            indicatorColor = MaterialTheme.colorScheme.primary,
                            unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        ),
                        modifier = Modifier.padding(vertical = 6.dp).then(if (tab == Tab.ADD) Modifier.semantics { role = Role.Button } else Modifier),
                    )
                }
            }
            // While the album is on a television, a bar along the top says so, with Stop (see `TvBar`).
            Column(Modifier.weight(1f).fillMaxSize()) {
                TvBar()
                Box(Modifier.weight(1f).fillMaxWidth()) { content() }
            }
        }
    } else {
        Column(Modifier.fillMaxSize()) {
            TvBar()
            Box(Modifier.weight(1f).fillMaxWidth()) { content() }

            TabBar(at, onGo)
        }
    }
}

/** The plus in the bar: filled in, so it is seen to be something to do rather than somewhere to go. */
@Composable
private fun AddMark() {
    // Drawn behind the plus without taking room, so the word under it lines up with the other four.
    val honey = MaterialTheme.colorScheme.secondaryContainer
    Icon(
        AlbumIcons.Add,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = Modifier.size(26.dp).drawBehind {
            val w = 60.dp.toPx()
            val h = 32.dp.toPx()
            drawRoundRect(honey, topLeft = Offset((size.width - w) / 2, (size.height - h) / 2), size = Size(w, h), cornerRadius = CornerRadius(h / 2))
        },
    )
}

/** The bar along the bottom of the app's four main pages, so each is one tap from any other. */
@Composable
private fun TabBar(at: Tab, onGo: (Tab) -> Unit) {
    NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceContainer, tonalElevation = 0.dp) {
        for (tab in Tab.values()) {
            NavigationBarItem(
                // Adding is something to do, not a page to be on.
                modifier = if (tab == Tab.ADD) Modifier.semantics { role = Role.Button } else Modifier,
                selected = tab == at,
                onClick = { onGo(tab) },
                icon = { if (tab == Tab.ADD) AddMark() else Icon(tab.icon, contentDescription = null, modifier = Modifier.size(26.dp)) },
                label = { BarLabel(tab.label) },
                colors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.onPrimary,
                    selectedTextColor = MaterialTheme.colorScheme.primary,
                    indicatorColor = MaterialTheme.colorScheme.primary,
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                ),
            )
        }
    }
}

/** A square to tap with a picture and a word or two: the front page's ways into the album. */
@Composable
fun ShortcutTile(icon: ImageVector, label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val shape = MaterialTheme.shapes.medium
    Column(
        modifier.clip(shape).background(MaterialTheme.colorScheme.surfaceContainerLow).border(1.dp, MaterialTheme.colorScheme.outline, shape)
            .clickable(role = Role.Button, onClick = onClick).defaultMinSize(minHeight = 92.dp).padding(horizontal = 8.dp, vertical = 12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
    ) {
        Box(Modifier.size(44.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSecondaryContainer, modifier = Modifier.size(26.dp))
        }
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurface, textAlign = androidx.compose.ui.text.style.TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

