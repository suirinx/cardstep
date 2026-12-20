package io.github.suirinx.cardstep.ui.components

import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.core.graphics.drawable.toDrawable
import androidx.core.view.WindowCompat
import io.github.suirinx.cardstep.security.DeviceLockState
import io.github.suirinx.cardstep.security.LockErrorKind
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import kotlinx.coroutines.delay

/**
 * Defense-in-depth signal provided across the mounted app shell while locked.
 * Every screen dialog, sheet, or menu gates its window creation on `!LocalAppLocked.current`
 * while keeping its own state flags intact across lock/unlock.
 */
val LocalAppLocked = compositionLocalOf { false }

/** Renders a child Compose [Dialog] strictly when the app is NOT locked. */
@Composable
fun GuardedDialog(
    visible: Boolean,
    onDismissRequest: () -> Unit,
    properties: DialogProperties = DialogProperties(usePlatformDefaultWidth = false),
    content: @Composable () -> Unit,
) {
    if (!visible || LocalAppLocked.current) return
    Dialog(
        onDismissRequest = onDismissRequest,
        properties = properties,
        content = content,
    )
}

internal fun configureFailClosedLockWindow(
    window: Window,
    decorView: View,
    backgroundColorArgb: Int,
    isDarkSurface: Boolean,
) {
    window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    window.setDimAmount(0f)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    window.setBackgroundDrawable(backgroundColorArgb.toDrawable())
    WindowCompat.getInsetsController(window, decorView).apply {
        isAppearanceLightStatusBars = !isDarkSurface
        isAppearanceLightNavigationBars = !isDarkSurface
    }
}

/**
 * Top-most, full-screen, non-dismissible Compose [Dialog] hosting the Fail-Closed lock screen.
 * `SecureFlagPolicy.SecureOn` applies strictly to this Lock Dialog while locked — normal unlocked
 * screenshots remain permitted.
 */
@Composable
fun FailClosedLockDialog(
    lockState: DeviceLockState,
    isChinese: Boolean,
    onRequestBiometricUnlock: () -> Unit,
    onSubmitPin: (String) -> Unit,
    isVerifyingPin: Boolean = false,
) {
    val colors = CardStepThemeTokens.colors
    val canvasArgb = colors.canvas.toArgb()
    val isDarkSurface = colors.canvas.luminance() < 0.5f

    Dialog(
        onDismissRequest = {},
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnBackPress = false,
            dismissOnClickOutside = false,
            securePolicy = SecureFlagPolicy.SecureOn,
        ),
    ) {
        val dialogView = LocalView.current
        SideEffect {
            val window = (dialogView.parent as? DialogWindowProvider)?.window
            if (window != null) {
                configureFailClosedLockWindow(
                    window = window,
                    decorView = dialogView,
                    backgroundColorArgb = canvasArgb,
                    isDarkSurface = isDarkSurface,
                )
            }
        }
        FailClosedLockOverlay(
            lockState = lockState,
            isChinese = isChinese,
            onRequestBiometricUnlock = onRequestBiometricUnlock,
            onSubmitPin = onSubmitPin,
            isVerifyingPin = isVerifyingPin,
        )
    }
}

@Composable
fun FailClosedLockOverlay(
    lockState: DeviceLockState,
    isChinese: Boolean,
    onRequestBiometricUnlock: () -> Unit,
    onSubmitPin: (String) -> Unit,
    modifier: Modifier = Modifier,
    isVerifyingPin: Boolean = false,
) {
    val colors = CardStepThemeTokens.colors
    var pinInput by rememberSaveable { mutableStateOf("") }
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }

    val remainingMs = (lockState.lockoutUntilMs - nowMs).coerceAtLeast(0L)
    LaunchedEffect(lockState.lockoutUntilMs) {
        while (lockState.lockoutUntilMs > System.currentTimeMillis()) {
            nowMs = System.currentTimeMillis()
            delay(500L)
        }
        nowMs = System.currentTimeMillis()
    }

    BackHandler(enabled = true) {}

    Surface(
        modifier = modifier
            .fillMaxSize()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = {},
            )
            .testTag("overlay_device_lock"),
        color = colors.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(28.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(colors.accentSoft)
                    .border(1.dp, colors.accentBorder, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Lock,
                    contentDescription = null,
                    tint = colors.accentText,
                    modifier = Modifier.size(34.dp),
                )
            }
            Spacer(Modifier.height(18.dp))
            Text(
                text = if (isChinese) "卡阶已锁定" else "CardStep Locked",
                style = MaterialTheme.typography.headlineSmall,
                color = colors.inkPrimary,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (isChinese) "请验证本地 PIN 码以访问您的账本" else "Verify your local PIN to unlock your card ledger",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.inkSecondary,
                textAlign = TextAlign.Center,
            )

            val errorText = when {
                remainingMs > 0L -> {
                    val secs = ((remainingMs + 999L) / 1000L)
                    if (isChinese) "尝试次数过多，请 ${secs} 秒后再试。" else "Too many failed attempts. Try again in ${secs}s."
                }
                lockState.customErrorMessage != null -> lockState.customErrorMessage
                lockState.errorKind == LockErrorKind.WRONG_PIN ->
                    if (isChinese) "PIN 码不正确（第 ${lockState.failedPinAttempts} 次）。" else "Incorrect PIN (attempt ${lockState.failedPinAttempts})."
                lockState.errorKind == LockErrorKind.PIN_CORRUPTED ->
                    if (isChinese) "本地 PIN 校验数据异常，已保持锁定。" else "Local PIN record corrupted; access stays locked."
                lockState.errorKind == LockErrorKind.BIOMETRIC_UNAVAILABLE ->
                    if (isChinese) "生物识别暂不可用，请使用本地 PIN 码。" else "Biometrics unavailable. Use your local PIN."
                lockState.errorKind == LockErrorKind.BIOMETRIC_FAILED ->
                    if (isChinese) "生物识别未通过，请重试或输入 PIN 码。" else "Biometric check failed. Retry or use PIN."
                else -> null
            }

            if (errorText != null) {
                Spacer(Modifier.height(14.dp))
                Text(
                    text = errorText,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.testTag("text_lock_error"),
                )
            }

            Spacer(Modifier.height(22.dp))

            if (lockState.pinConfigured) {
                OutlinedTextField(
                    value = pinInput,
                    onValueChange = { pinInput = it },
                    label = { Text(if (isChinese) "本地 PIN 码" else "Local PIN") },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                    enabled = remainingMs <= 0L && !isVerifyingPin,
                    colors = cardStepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_lock_pin"),
                )
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = {
                        val submitted = pinInput
                        pinInput = ""
                        onSubmitPin(submitted)
                    },
                    enabled = pinInput.trim().length >= 4 && remainingMs <= 0L && !isVerifyingPin,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 50.dp)
                        .testTag("btn_pin_unlock"),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    if (isVerifyingPin) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            strokeWidth = 2.dp,
                            color = colors.onAccent,
                        )
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(
                        text = if (isChinese) "解锁" else "Unlock",
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }

            if (lockState.biometricAllowedNow && remainingMs <= 0L) {
                Spacer(Modifier.height(12.dp))
                OutlinedButton(
                    onClick = onRequestBiometricUnlock,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 50.dp)
                        .testTag("btn_biometric_unlock"),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accentText),
                ) {
                    Icon(Icons.Rounded.Fingerprint, contentDescription = null, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(if (isChinese) "使用生物识别解锁" else "Unlock with Biometrics")
                }
            }
        }
    }
}

@Composable
fun cardStepFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = CardStepThemeTokens.colors.accentText,
    unfocusedBorderColor = CardStepThemeTokens.colors.border,
    focusedLabelColor = CardStepThemeTokens.colors.accentText,
    unfocusedLabelColor = CardStepThemeTokens.colors.inkSecondary,
    cursorColor = CardStepThemeTokens.colors.accentText,
    focusedTextColor = CardStepThemeTokens.colors.inkPrimary,
    unfocusedTextColor = CardStepThemeTokens.colors.inkPrimary,
)

/** TextField that masks sensitive values visually whenever Privacy Mode is enabled. */
@Composable
fun PrivacyAwareTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    singleLine: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        placeholder = placeholder?.let { { Text(it) } },
        singleLine = singleLine,
        keyboardOptions = keyboardOptions,
        visualTransformation = if (privacyMasked) PasswordVisualTransformation() else VisualTransformation.None,
        colors = cardStepFieldColors(),
        modifier = modifier,
    )
}

/** CardStep layered card-step geometric vector mark rendered cleanly on Canvas (no Emoji). */
@Composable
fun CardStepBrandMark(modifier: Modifier = Modifier, size: Dp = 32.dp) {
    Canvas(modifier = modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val bgRadius = CornerRadius(w * 0.24f, h * 0.24f)
        drawRoundRect(color = Color(0xFF161C20), cornerRadius = bgRadius)
        val cw = w * 0.48f
        val ch = h * 0.30f
        val cr = CornerRadius(w * 0.06f, h * 0.06f)
        drawRoundRect(Color(0xFFB89242), Offset(w * 0.38f, h * 0.20f), Size(cw, ch), cr)
        drawRoundRect(Color(0xFFD6B872), Offset(w * 0.26f, h * 0.35f), Size(cw, ch), cr)
        drawRoundRect(Color(0xFFF3EBD8), Offset(w * 0.14f, h * 0.50f), Size(cw, ch), cr)
        drawRoundRect(
            color = Color(0xFF2B353C),
            cornerRadius = bgRadius,
            style = Stroke(width = w * 0.03f, cap = StrokeCap.Round),
        )
    }
}

@Composable
fun SectionCard(
    modifier: Modifier = Modifier,
    accentBorder: Boolean = false,
    contentPadding: Dp = 16.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, if (accentBorder) colors.accentBorder else colors.border),
    ) {
        Column(
            modifier = Modifier.padding(contentPadding),
            content = content,
        )
    }
}

@Composable
fun StatusPill(
    text: String,
    color: Color,
    background: Color,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(background)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
fun UtilizationBar(
    bps: Long,
    masked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = CardStepThemeTokens.colors
    val fraction = if (masked) 0.25f else (bps.coerceIn(0L, 10_000L) / 10_000f)
    val fillColor = when {
        masked -> colors.inkMuted
        bps >= 8000L -> colors.danger
        bps >= 5000L -> colors.warning
        else -> colors.accent
    }
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(8.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(colors.surfaceElevated),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth(fraction.coerceAtLeast(if (bps > 0) 0.02f else 0f))
                .height(8.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(fillColor),
        )
    }
}

@Composable
fun EmptyPlaceholder(
    icon: ImageVector,
    title: String,
    subtitle: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val colors = CardStepThemeTokens.colors
    SectionCard {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(CircleShape)
                    .background(colors.accentSoft),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = colors.accentText, modifier = Modifier.size(26.dp))
            }
            Spacer(Modifier.height(12.dp))
            Text(title, style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
            Spacer(Modifier.height(4.dp))
            Text(
                subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkSecondary,
                textAlign = TextAlign.Center,
            )
            if (actionLabel != null && onAction != null) {
                Spacer(Modifier.height(14.dp))
                Button(
                    onClick = onAction,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Text(actionLabel)
                }
            }
        }
    }
}

val CARD_ACCENT_SWATCHES = listOf(
    "#D6B872",
    "#B89242",
    "#3B82A6",
    "#2F855A",
    "#805AD5",
    "#C53030",
    "#4A5568",
)

fun parseAccentColor(hex: String, fallback: Color = Color(0xFFD6B872)): Color {
    val clean = hex.trim().removePrefix("#")
    val parsed = clean.toLongOrNull(16) ?: return fallback
    return when (clean.length) {
        6 -> Color((0xFF000000L or parsed).toInt())
        8 -> Color(parsed.toInt())
        else -> fallback
    }
}
