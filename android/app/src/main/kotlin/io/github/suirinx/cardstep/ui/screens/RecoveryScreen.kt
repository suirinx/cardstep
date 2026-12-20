package io.github.suirinx.cardstep.ui.screens

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.ui.components.CardStepIcons
import io.github.suirinx.cardstep.ui.components.GuardedDialog
import io.github.suirinx.cardstep.ui.components.SectionCard
import io.github.suirinx.cardstep.ui.components.cardStepFieldColors
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.viewmodel.AsyncActionFeedback
import java.io.InputStream

/**
 * Fail-closed read-only recovery screen shown when local SQLite integrity check fails on startup.
 * Raw database files are NEVER overwritten automatically.
 */
@Composable
fun RecoveryScreen(
    corrupted: VaultBootState.CorruptedReadOnly,
    isZh: Boolean,
    feedback: AsyncActionFeedback = AsyncActionFeedback(),
    onClearFeedback: () -> Unit = {},
    onBeforeExternalActivity: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit = {},
    onRestoreBackup: (String, () -> InputStream?) -> Unit,
    onQuarantineAndReset: () -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val context = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }
    var pendingUri by rememberSaveable { mutableStateOf<String?>(null) }
    var passphrase by rememberSaveable { mutableStateOf("") }
    var confirmReset by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(feedback.message) {
        val msg = feedback.message ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        onClearFeedback()
    }

    DisposableEffect(pendingUri) {
        onSensitiveScreenChanged(pendingUri != null)
        onDispose { onSensitiveScreenChanged(false) }
    }

    val openBackupLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) {
            pendingUri = uri.toString()
        }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_recovery"),
        containerColor = colors.canvas,
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(
                imageVector = CardStepIcons.WarningAmber,
                contentDescription = null,
                tint = colors.danger,
                modifier = Modifier.size(56.dp),
            )
            Spacer(Modifier.height(14.dp))
            Text(
                text = if (isZh) "本地数据只读恢复模式" else "Read-Only Recovery Mode",
                style = MaterialTheme.typography.headlineSmall,
                color = colors.inkPrimary,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (isZh) {
                    "检测到本地数据库校验异常。为保护原始数据，卡阶已进入只读保护状态，不会自动覆盖文件。"
                } else {
                    "Local database verification failed. CardStep entered read-only recovery without overwriting raw files."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = colors.inkSecondary,
            )
            Spacer(Modifier.height(14.dp))
            SectionCard {
                Text(
                    text = corrupted.reason,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger,
                )
            }
            Spacer(Modifier.height(18.dp))
            Button(
                enabled = !feedback.busy,
                onClick = {
                    onBeforeExternalActivity()
                    openBackupLauncher.launch(arrayOf("*/*"))
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("btn_recovery_restore"),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
            ) {
                if (feedback.busy) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = colors.onAccent,
                    )
                } else {
                    Icon(CardStepIcons.Restore, contentDescription = null, modifier = Modifier.size(18.dp))
                }
                Spacer(Modifier.width(8.dp))
                Text(if (isZh) "从加密备份 (.csbackup) 恢复" else "Restore from .csbackup")
            }
            Spacer(Modifier.height(10.dp))
            OutlinedButton(
                enabled = !feedback.busy,
                onClick = { confirmReset = true },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("btn_recovery_quarantine"),
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, colors.danger.copy(alpha = 0.6f)),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.danger),
            ) {
                Text(if (isZh) "隔离损坏文件并新建空白账本" else "Quarantine & Start Clean")
            }
        }
    }

    GuardedDialog(visible = pendingUri != null, onDismissRequest = { if (!feedback.busy) { pendingUri = null; passphrase = "" } }) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (isZh) "输入备份口令" else "Enter Backup Passphrase", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                OutlinedTextField(
                    value = passphrase,
                    onValueChange = { passphrase = it },
                    label = { Text(if (isZh) "备份口令" else "Passphrase") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(enabled = !feedback.busy, onClick = { pendingUri = null; passphrase = "" }) {
                        Text(if (isZh) "取消" else "Cancel")
                    }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        enabled = !feedback.busy && passphrase.isNotEmpty(),
                        onClick = {
                            val uri = pendingUri!!.toUri()
                            val p = passphrase
                            pendingUri = null
                            passphrase = ""
                            onRestoreBackup(p) { context.contentResolver.openInputStream(uri) }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "校验并恢复" else "Verify & Restore")
                    }
                }
            }
        }
    }

    GuardedDialog(visible = confirmReset, onDismissRequest = { if (!feedback.busy) confirmReset = false }) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (isZh) "确认隔离损坏文件？" else "Quarantine corrupted file?", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                Text(
                    if (isZh) "损坏的数据库将被移至隔离目录保存，同时创建全新空白账本。" else "The corrupted file will be moved to a quarantine folder and a fresh ledger will be initialized.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkSecondary,
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(enabled = !feedback.busy, onClick = { confirmReset = false }) { Text(if (isZh) "取消" else "Cancel") }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        enabled = !feedback.busy,
                        onClick = { confirmReset = false; onQuarantineAndReset() },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.danger,
                            contentColor = if (colors.isDark) colors.onAccent else Color.White,
                        ),
                    ) {
                        Text(if (isZh) "确认隔离并重建" else "Quarantine & Reset")
                    }
                }
            }
        }
    }
}
