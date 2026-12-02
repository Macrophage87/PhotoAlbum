package com.cieply.album

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/*
 * How the app looks: its colours, its letters and its corners. Everything on a screen takes these from here, so the
 * app reads as one thing, in the light and in the dark.
 *
 * The family's older eyes come first. Nothing is written smaller than 15sp (and that only for the few words in a
 * photo's corner); what explains a button is 16sp, and ordinary words 18sp. Every pair of colours that carries words
 * is at least 4.5:1, and most are over 7:1; what marks the edge of something to tap is at least 3:1.
 */

/** The album's navy, as the website's. In the dark it is the pale blue that reads on a dark page. */
val Navy: Color
    @Composable @ReadOnlyComposable get() = MaterialTheme.colorScheme.primary

/** The colour of problems and warnings, dark enough to read as words on the page (over 6:1 light, over 7:1 dark). */
val Rust: Color
    @Composable @ReadOnlyComposable get() = MaterialTheme.colorScheme.error

/** The colour of "it went well". */
val Good: Color
    @Composable @ReadOnlyComposable get() = LocalAlbumColors.current.good

/** What is behind a picture until it has been fetched. */
val Pale: Color
    @Composable @ReadOnlyComposable get() = MaterialTheme.colorScheme.surfaceContainerHighest

/** The colours Material has no name for. */
data class AlbumColors(
    val good: Color,
    /** Behind a line that says something went well, and the words on it. */
    val goodContainer: Color,
    val onGoodContainer: Color,
    /** A marked favorite's heart. */
    val heart: Color,
    /** The same heart on the black of a photo being looked at. */
    val heartOnBlack: Color,
    /** On the same black: the lesser words (a photo's day and place), a warning, and "it is on the TV". */
    val softOnBlack: Color = Color(0xFFD5DAE2),
    val warnOnBlack: Color = Color(0xFFFFB4A0),
    val goodOnBlack: Color = Color(0xFF8FD6A3),
)

val LocalAlbumColors = staticCompositionLocalOf {
    AlbumColors(Color(0xFF1E6B3A), Color(0xFFD9F0DF), Color(0xFF0E3B1F), Color(0xFFB3261E), Color(0xFFFF8A80))
}

private val LightAlbum = AlbumColors(
    good = Color(0xFF1E6B3A),
    goodContainer = Color(0xFFD9F0DF),
    onGoodContainer = Color(0xFF0E3B1F),
    heart = Color(0xFFB3261E),
    heartOnBlack = Color(0xFFFF8A80),
)

private val DarkAlbum = AlbumColors(
    good = Color(0xFF8FD6A4),
    goodContainer = Color(0xFF1B4A2B),
    onGoodContainer = Color(0xFFCBEFD4),
    heart = Color(0xFFFF8A80),
    heartOnBlack = Color(0xFFFF8A80),
)

// A warm paper white with the album's navy on it, and honey for what is switched on or picked out.
private val Light = lightColorScheme(
    primary = Color(0xFF1F3A5F),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD6E4F7),
    onPrimaryContainer = Color(0xFF0B2545),
    inversePrimary = Color(0xFFA9C7F0),
    secondary = Color(0xFF6B4E0E),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFF6E3BD),
    onSecondaryContainer = Color(0xFF3A2A05),
    tertiary = Color(0xFF8A3A1C),
    onTertiary = Color.White,
    tertiaryContainer = Color(0xFFFFDBCF),
    onTertiaryContainer = Color(0xFF3A1206),
    background = Color(0xFFFBF9F5),
    onBackground = Color(0xFF1B1C1E),
    surface = Color(0xFFFBF9F5),
    onSurface = Color(0xFF1B1C1E),
    surfaceVariant = Color(0xFFE6E2DA),
    onSurfaceVariant = Color(0xFF44474C),
    surfaceTint = Color(0xFF1F3A5F),
    inverseSurface = Color(0xFF303133),
    inverseOnSurface = Color(0xFFF3F0EB),
    error = Color(0xFFA3311A),
    onError = Color.White,
    errorContainer = Color(0xFFFFDAD3),
    onErrorContainer = Color(0xFF410E05),
    outline = Color(0xFF6F7379),
    outlineVariant = Color(0xFFCBC7BF),
    scrim = Color.Black,
    surfaceBright = Color(0xFFFFFFFF),
    surfaceDim = Color(0xFFDDD9D2),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF6F3EE),
    surfaceContainer = Color(0xFFF1EDE7),
    surfaceContainerHigh = Color(0xFFEBE7E0),
    surfaceContainerHighest = Color(0xFFE5E1DA),
)

private val Dark = darkColorScheme(
    primary = Color(0xFFA9C7F0),
    onPrimary = Color(0xFF0B2545),
    primaryContainer = Color(0xFF2C4A72),
    onPrimaryContainer = Color(0xFFD6E4F7),
    inversePrimary = Color(0xFF1F3A5F),
    secondary = Color(0xFFE6C77E),
    onSecondary = Color(0xFF3A2A05),
    secondaryContainer = Color(0xFF574210),
    onSecondaryContainer = Color(0xFFF6E3BD),
    tertiary = Color(0xFFFFB59B),
    onTertiary = Color(0xFF55200C),
    tertiaryContainer = Color(0xFF6F2F17),
    onTertiaryContainer = Color(0xFFFFDBCF),
    background = Color(0xFF121416),
    onBackground = Color(0xFFE4E2DE),
    surface = Color(0xFF121416),
    onSurface = Color(0xFFE4E2DE),
    surfaceVariant = Color(0xFF44474C),
    onSurfaceVariant = Color(0xFFC6C6CB),
    surfaceTint = Color(0xFFA9C7F0),
    inverseSurface = Color(0xFFE4E2DE),
    inverseOnSurface = Color(0xFF2F3033),
    error = Color(0xFFFFB4A5),
    onError = Color(0xFF5F1607),
    errorContainer = Color(0xFF7D2A16),
    onErrorContainer = Color(0xFFFFDAD3),
    outline = Color(0xFF909399),
    outlineVariant = Color(0xFF44474C),
    scrim = Color.Black,
    surfaceBright = Color(0xFF383A3D),
    surfaceDim = Color(0xFF121416),
    surfaceContainerLowest = Color(0xFF0D0F10),
    surfaceContainerLow = Color(0xFF1A1C1E),
    surfaceContainer = Color(0xFF1E2023),
    surfaceContainerHigh = Color(0xFF282A2D),
    surfaceContainerHighest = Color(0xFF333538),
)

/**
 * Atkinson Hyperlegible, drawn by the Braille Institute so that letters which are easily confused (I, l, 1; O, 0)
 * are told apart at a glance. Bundled rather than downloaded, so it is there on the first screen. It has two
 * weights, so anything asked for heavier than medium is drawn in its bold.
 */
private val Atkinson = FontFamily(
    Font(R.font.atkinson_hyperlegible_regular, FontWeight.Normal),
    Font(R.font.atkinson_hyperlegible_italic, FontWeight.Normal, FontStyle.Italic),
    Font(R.font.atkinson_hyperlegible_bold, FontWeight.Bold),
)

private fun letters(size: Int, line: Int, bold: Boolean = false) =
    TextStyle(fontFamily = Atkinson, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal, fontSize = size.sp, lineHeight = line.sp, letterSpacing = 0.sp)

// Bigger all round than Material's own: its 12sp "small" is too small for the family's older readers.
private val AlbumTypography = Typography(
    displayLarge = letters(44, 52, bold = true),
    displayMedium = letters(38, 46, bold = true),
    displaySmall = letters(32, 40, bold = true),
    headlineLarge = letters(30, 38, bold = true),
    headlineMedium = letters(28, 36, bold = true),
    headlineSmall = letters(26, 32, bold = true),
    titleLarge = letters(22, 28, bold = true),
    titleMedium = letters(19, 26, bold = true),
    titleSmall = letters(17, 24, bold = true),
    bodyLarge = letters(18, 26),
    bodyMedium = letters(17, 24),
    bodySmall = letters(16, 22),
    labelLarge = letters(17, 22, bold = true),
    labelMedium = letters(16, 20, bold = true),
    labelSmall = letters(15, 18, bold = true),
)

private val AlbumShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

/** The app's looks. It follows the phone's light or dark setting unless told which to be (the pictures of screens do). */
@Composable
fun AlbumTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalAlbumColors provides if (dark) DarkAlbum else LightAlbum) {
        MaterialTheme(
            colorScheme = if (dark) Dark else Light,
            typography = AlbumTypography,
            shapes = AlbumShapes,
            content = content,
        )
    }
}

/**
 * For a line that says how something went (a result, a problem): TalkBack reads it out when it appears or changes,
 * without the member having to find it.
 */
fun Modifier.announced(): Modifier = semantics { liveRegion = LiveRegionMode.Polite }
