package io.github.suirinx.cardstep.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import io.github.suirinx.cardstep.data.repository.AppThemeMode

/**
 * CardStep institutional palette (Contract §1):
 * Warm Gold + Obsidian Ink, contrast >= 4.5:1 across both Dark and Light surfaces.
 */
@Immutable
data class CardStepColors(
    val canvas: Color,
    val surface: Color,
    val surfaceElevated: Color,
    val border: Color,
    val accent: Color,
    val accentText: Color, // >= 4.5:1 text/icon accent on surface & canvas
    val accentSoft: Color,
    val accentBorder: Color,
    val onAccent: Color,
    val inkPrimary: Color,
    val inkSecondary: Color,
    val inkMuted: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val isDark: Boolean,
)

private val DarkCardStepColors = CardStepColors(
    canvas = Color(0xFF0E1214),
    surface = Color(0xFF161C20),
    surfaceElevated = Color(0xFF1E262C),
    border = Color(0xFF2B353C),
    accent = Color(0xFFD6B872),
    accentText = Color(0xFFD6B872),
    accentSoft = Color(0x26D6B872),
    accentBorder = Color(0x66D6B872),
    onAccent = Color(0xFF0E1214),
    inkPrimary = Color(0xFFF3EFE6),
    inkSecondary = Color(0xFFB4BFC7),
    inkMuted = Color(0xFF8C98A1),
    success = Color(0xFF5AC78F),
    successSoft = Color(0x245AC78F),
    warning = Color(0xFFE6B450),
    warningSoft = Color(0x24E6B450),
    danger = Color(0xFFEB7B7E),
    dangerSoft = Color(0x26EB7B7E),
    isDark = true,
)

private val LightCardStepColors = CardStepColors(
    canvas = Color(0xFFF7F5F0),
    surface = Color(0xFFFFFFFF),
    surfaceElevated = Color(0xFFF0ECE1),
    border = Color(0xFFDFD8C8),
    accent = Color(0xFFB89242),
    accentText = Color(0xFF7D5D18), // contrast > 5.5:1 on #FFFFFF and #F7F5F0
    accentSoft = Color(0x22B89242),
    accentBorder = Color(0x669C7A2F),
    onAccent = Color(0xFF0E1214),
    inkPrimary = Color(0xFF15191C),
    inkSecondary = Color(0xFF4B555D),
    inkMuted = Color(0xFF636E77),
    success = Color(0xFF18794E),
    successSoft = Color(0x1C18794E),
    warning = Color(0xFF9A5B00),
    warningSoft = Color(0x1E9A5B00),
    danger = Color(0xFFB92B2F),
    dangerSoft = Color(0x1AB92B2F),
    isDark = false,
)

val LocalCardStepColors = staticCompositionLocalOf { DarkCardStepColors }

object CardStepThemeTokens {
    val colors: CardStepColors
        @Composable get() = LocalCardStepColors.current
}

@Composable
fun AppThemeMode.usesDarkPalette(): Boolean = when (this) {
    AppThemeMode.DARK -> true
    AppThemeMode.LIGHT -> false
    AppThemeMode.SYSTEM -> isSystemInDarkTheme()
}

private val CardStepTypography = Typography(
    headlineMedium = TextStyle(
        fontSize = 24.sp,
        lineHeight = 32.sp,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    ),
    headlineSmall = TextStyle(
        fontSize = 20.sp,
        lineHeight = 28.sp,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    ),
    titleLarge = TextStyle(
        fontSize = 18.sp,
        lineHeight = 24.sp,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    ),
    titleMedium = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    ),
    titleSmall = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    ),
    bodyLarge = TextStyle(
        fontSize = 15.sp,
        lineHeight = 22.sp,
        fontFeatureSettings = "tnum",
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontFeatureSettings = "tnum",
    ),
    bodySmall = TextStyle(
        fontSize = 12.sp,
        lineHeight = 17.sp,
        fontFeatureSettings = "tnum",
    ),
    labelLarge = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum",
    ),
    labelSmall = TextStyle(
        fontSize = 11.sp,
        lineHeight = 14.sp,
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum",
    ),
)

@Composable
fun CardStepTheme(
    themeMode: AppThemeMode,
    content: @Composable () -> Unit,
) {
    val dark = themeMode.usesDarkPalette()
    val tokens = if (dark) DarkCardStepColors else LightCardStepColors
    val m3 = if (dark) {
        darkColorScheme(
            primary = tokens.accent,
            onPrimary = tokens.onAccent,
            background = tokens.canvas,
            onBackground = tokens.inkPrimary,
            surface = tokens.surface,
            onSurface = tokens.inkPrimary,
            surfaceVariant = tokens.surfaceElevated,
            onSurfaceVariant = tokens.inkSecondary,
            outline = tokens.border,
            error = tokens.danger,
        )
    } else {
        lightColorScheme(
            primary = tokens.accentText,
            onPrimary = Color.White,
            background = tokens.canvas,
            onBackground = tokens.inkPrimary,
            surface = tokens.surface,
            onSurface = tokens.inkPrimary,
            surfaceVariant = tokens.surfaceElevated,
            onSurfaceVariant = tokens.inkSecondary,
            outline = tokens.border,
            error = tokens.danger,
        )
    }

    CompositionLocalProvider(LocalCardStepColors provides tokens) {
        MaterialTheme(
            colorScheme = m3,
            typography = CardStepTypography,
            content = content,
        )
    }
}
