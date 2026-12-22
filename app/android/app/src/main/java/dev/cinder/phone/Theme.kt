package dev.cinder.phone

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Ember = Color(0xFFF08A3C)

private val scheme = darkColorScheme(
    primary = Ember, onPrimary = Color(0xFF1C1208),
    primaryContainer = Color(0xFF4A2A10), onPrimaryContainer = Color(0xFFFFDCC2),
    secondary = Color(0xFFD9A066),
    background = Color(0xFF18181A), onBackground = Color(0xFFEAE6E0),
    surface = Color(0xFF212124), onSurface = Color(0xFFEAE6E0),
    surfaceVariant = Color(0xFF2D2D31), onSurfaceVariant = Color(0xFFB5B0A8),
    outline = Color(0xFF55555B), error = Color(0xFFFF8A80),
)

@Composable
fun CinderTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = scheme, content = content)
