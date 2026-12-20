package io.github.suirinx.cardstep.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import io.github.suirinx.cardstep.BuildConfig
import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.InstallmentStatus
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.data.repository.AppThemeMode
import io.github.suirinx.cardstep.domain.CardLedgerEngine
import io.github.suirinx.cardstep.domain.CardTime
import io.github.suirinx.cardstep.domain.Money
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import io.github.suirinx.cardstep.sync.CardSyncClient
import io.github.suirinx.cardstep.sync.SafCloudSyncFileStore
import io.github.suirinx.cardstep.sync.SyncOverwriteDirection
import io.github.suirinx.cardstep.sync.SyncOverwritePreview
import io.github.suirinx.cardstep.sync.SyncPreviewFormatter
import io.github.suirinx.cardstep.ui.components.CardStepIcons
import io.github.suirinx.cardstep.ui.components.EmptyPlaceholder
import io.github.suirinx.cardstep.ui.components.GuardedDialog
import io.github.suirinx.cardstep.ui.components.PrivacyAwareTextField
import io.github.suirinx.cardstep.ui.components.SectionCard
import io.github.suirinx.cardstep.ui.components.StatusPill
import io.github.suirinx.cardstep.ui.components.cardStepFieldColors
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.update.CardUpdateAsset
import io.github.suirinx.cardstep.viewmodel.CardStepUiState
import io.github.suirinx.cardstep.viewmodel.SyncOverwriteUiState
import io.github.suirinx.cardstep.viewmodel.UpdateUiState
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.time.LocalDate
import java.time.YearMonth

object MoreRoutes {
    const val INSTALLMENTS = "more/installments"
    const val SYNC = "more/sync"
    const val SECURITY = "more/security"
    const val REMINDERS = "more/reminders"
    const val GUIDE = "more/guide"
    const val UPDATES = "more/updates"
}

@Composable
fun MoreHubScreen(
    state: CardStepUiState,
    onNavigate: (String) -> Unit,
    onSetLocale: (AppLocale) -> Unit,
    onSetThemeMode: (AppThemeMode) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_more"),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "menu_group") {
            SectionCard(contentPadding = 4.dp) {
                MoreRow(
                    icon = CardStepIcons.CalendarMonth,
                    title = if (isZh) "分期管理" else "Installments",
                    subtitle = if (isZh) "追踪每期本金与手续费，一键记一期已还" else "Track terms, monthly burden, and 1-tap pay",
                    onClick = { onNavigate(MoreRoutes.INSTALLMENTS) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = CardStepIcons.CloudSync,
                    title = if (isZh) "同步与备份" else "Sync & Backup",
                    subtitle = if (isZh) "云盘同步（Google Drive / OneDrive / iCloud）、WebDAV、局域网与 .csbackup" else "Cloud Drive (Google/OneDrive/iCloud), WebDAV, LAN & .csbackup",
                    onClick = { onNavigate(MoreRoutes.SYNC) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = CardStepIcons.Security,
                    title = if (isZh) "隐私与安全" else "Privacy & Security",
                    subtitle = if (isZh) "隐私隐藏、本地 PIN 锁与生物识别解锁" else "Privacy mask, local PIN lock & biometrics",
                    onClick = { onNavigate(MoreRoutes.SECURITY) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = CardStepIcons.Notifications,
                    title = if (isZh) "提醒设置" else "Reminders",
                    subtitle = if (isZh) "还款日与账单日隐私安全通知" else "Privacy-safe due & statement alerts",
                    onClick = { onNavigate(MoreRoutes.REMINDERS) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = CardStepIcons.MenuBook,
                    title = if (isZh) "简易说明书" else "User Guide",
                    subtitle = if (isZh) "免息期计算、防超还机制与跨端同步说明" else "How grace periods, safeguards, and sync work",
                    onClick = { onNavigate(MoreRoutes.GUIDE) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = CardStepIcons.SystemUpdate,
                    title = if (isZh) "软件更新" else "Software Updates",
                    subtitle = if (isZh) "当前版本 v${BuildConfig.VERSION_NAME}" else "Current version v${BuildConfig.VERSION_NAME}",
                    onClick = { onNavigate(MoreRoutes.UPDATES) },
                )
            }
        }

        item(key = "appearance") {
            SectionCard {
                Text(
                    if (isZh) "外观与语言" else "Appearance & Language",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.inkPrimary,
                )
                Spacer(Modifier.height(10.dp))
                Text(if (isZh) "主题" else "Theme", style = MaterialTheme.typography.labelMedium, color = colors.inkSecondary)
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = state.prefs.themeMode == AppThemeMode.SYSTEM,
                        onClick = { onSetThemeMode(AppThemeMode.SYSTEM) },
                        label = { Text(if (isZh) "跟随系统" else "System") },
                    )
                    FilterChip(
                        selected = state.prefs.themeMode == AppThemeMode.DARK,
                        onClick = { onSetThemeMode(AppThemeMode.DARK) },
                        label = { Text(if (isZh) "深色" else "Dark") },
                    )
                    FilterChip(
                        selected = state.prefs.themeMode == AppThemeMode.LIGHT,
                        onClick = { onSetThemeMode(AppThemeMode.LIGHT) },
                        label = { Text(if (isZh) "浅色" else "Light") },
                    )
                }
                Spacer(Modifier.height(10.dp))
                Text(if (isZh) "语言" else "Language", style = MaterialTheme.typography.labelMedium, color = colors.inkSecondary)
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = state.prefs.locale == AppLocale.ZH_CN,
                        onClick = { onSetLocale(AppLocale.ZH_CN) },
                        label = { Text("简体中文") },
                    )
                    FilterChip(
                        selected = state.prefs.locale == AppLocale.EN,
                        onClick = { onSetLocale(AppLocale.EN) },
                        label = { Text("English") },
                    )
                }
            }
        }
    }
}

@Composable
private fun MoreRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = colors.accentText, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(14.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
        }
        Icon(CardStepIcons.ChevronRight, contentDescription = null, tint = colors.inkMuted)
    }
}

@Composable
private fun SubScreenHeader(title: String, isZh: Boolean, onBack: () -> Unit) {
    val colors = CardStepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) {
            Icon(
                imageVector = CardStepIcons.ArrowBack,
                contentDescription = if (isZh) "返回" else "Back",
                tint = colors.inkPrimary,
            )
        }
        Spacer(Modifier.width(4.dp))
        Text(title, style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
    }
}

// ---- Installments Sub-Screen ----------------------------------------------------------------

@Composable
fun InstallmentsScreen(
    state: CardStepUiState,
    onBack: () -> Unit,
    onSavePlan: (InstallmentPlan) -> Unit,
    onMarkTermPaid: (String) -> Unit,
    onCancelPlan: (String) -> Unit,
    onDeletePlan: (String) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN
    val masked = state.prefs.privacyMasked
    val cardsById = state.snapshot.cards.associateBy { it.id }
    var showAddDialog by rememberSaveable { mutableStateOf(false) }

    val activePlans = state.snapshot.installments.filter { it.status == InstallmentStatus.ACTIVE }
    val primaryCurrency = state.snapshot.activeCards.firstOrNull()?.currency ?: "CNY"
    val burdenByCurrency = activePlans
        .groupBy { cardsById[it.cardId]?.currency ?: primaryCurrency }
        .mapValues { (_, plans) -> CardLedgerEngine.monthlyInstallmentBurden(plans) }
        .toSortedMap()

    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            SubScreenHeader(if (isZh) "分期管理" else "Installments", isZh, onBack)
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 88.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item(key = "inst_summary") {
                    SectionCard(accentBorder = true) {
                        Text(
                            if (isZh) "当前在期月供合计" else "Active Monthly Installment Burden",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.inkSecondary,
                        )
                        Spacer(Modifier.height(6.dp))
                        if (burdenByCurrency.isEmpty()) {
                            Text(
                                PrivacyFormatters.amount(0L, primaryCurrency, masked),
                                style = MaterialTheme.typography.headlineMedium,
                                color = colors.inkPrimary,
                            )
                        } else {
                            burdenByCurrency.forEach { (cur, burdenMinor) ->
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        PrivacyFormatters.amount(burdenMinor, cur, masked),
                                        style = MaterialTheme.typography.headlineSmall,
                                        color = colors.inkPrimary,
                                    )
                                    StatusPill(cur, colors.accentText, colors.accentSoft)
                                }
                            }
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            if (isZh) "进行中 ${activePlans.size} 笔分期计划" else "${activePlans.size} active plan(s)",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
                if (state.snapshot.installments.isEmpty()) {
                    item(key = "inst_empty") {
                        EmptyPlaceholder(
                            icon = CardStepIcons.CalendarMonth,
                            title = if (isZh) "暂无分期计划" else "No installment plans",
                            subtitle = if (isZh) "添加账单分期或商品分期后，可清晰掌握剩余本金与每期还款进度。" else "Add a plan to track remaining principal and mark each term paid in one tap.",
                        )
                    }
                } else {
                    items(state.snapshot.installments, key = { it.id }) { plan ->
                        val card = cardsById[plan.cardId]
                        val cur = card?.currency ?: primaryCurrency
                        val prog = state.installmentProgress[plan.id] ?: CardLedgerEngine.installmentProgress(plan)
                        SectionCard {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(plan.title, style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                                    Text(
                                        "${card?.name.orEmpty()} · ${plan.startMonth}" +
                                            (prog.endMonth?.let { " ~ ${CardTime.ym(it)}" } ?: ""),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                }
                                val (pColor, pSoft) = when (plan.status) {
                                    InstallmentStatus.COMPLETED -> colors.success to colors.successSoft
                                    InstallmentStatus.CANCELLED -> colors.inkMuted to colors.surfaceElevated
                                    else -> colors.accentText to colors.accentSoft
                                }
                                StatusPill("${plan.paidTerms}/${plan.totalTerms}", pColor, pSoft)
                            }
                            Spacer(Modifier.height(10.dp))
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Column {
                                    Text(if (isZh) "剩余本金" else "Remaining", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                    Text(PrivacyFormatters.amount(prog.remainingPrincipalMinor, cur, masked), style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                }
                                Column(horizontalAlignment = Alignment.End) {
                                    Text(if (isZh) "下期应还(含息费)" else "Next Term", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                    Text(PrivacyFormatters.amount(prog.monthlyBurdenMinor, cur, masked), style = MaterialTheme.typography.titleSmall, color = colors.accentText)
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                IconButton(onClick = { onDeletePlan(plan.id) }) {
                                    Icon(CardStepIcons.DeleteOutline, contentDescription = if (isZh) "删除" else "Delete", tint = colors.danger)
                                }
                                if (plan.status == InstallmentStatus.ACTIVE) {
                                    OutlinedButton(onClick = { onCancelPlan(plan.id) }) {
                                        Text(if (isZh) "提前结清/取消" else "Cancel")
                                    }
                                    Spacer(Modifier.width(8.dp))
                                    Button(
                                        onClick = { onMarkTermPaid(plan.id) },
                                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                    ) {
                                        Icon(CardStepIcons.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text(if (isZh) "记一期已还" else "Mark Paid")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (state.snapshot.activeCards.isNotEmpty()) {
            FloatingActionButton(
                onClick = { showAddDialog = true },
                containerColor = colors.accent,
                contentColor = colors.onAccent,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(16.dp),
            ) {
                Icon(CardStepIcons.Add, contentDescription = if (isZh) "新增分期" else "Add Installment")
            }
        }
    }

    AddInstallmentDialog(
        visible = showAddDialog,
        cards = state.snapshot.activeCards,
        isZh = isZh,
        privacyMasked = masked,
        onDismiss = { showAddDialog = false },
        onSave = { onSavePlan(it); showAddDialog = false },
    )
}

@Composable
private fun AddInstallmentDialog(
    visible: Boolean,
    cards: List<CreditCard>,
    isZh: Boolean,
    privacyMasked: Boolean,
    onDismiss: () -> Unit,
    onSave: (InstallmentPlan) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    var cardId by rememberSaveable(visible) { mutableStateOf(cards.firstOrNull()?.id.orEmpty()) }
    var title by rememberSaveable(visible) { mutableStateOf("") }
    var principalText by rememberSaveable(visible) { mutableStateOf("") }
    var termsText by rememberSaveable(visible) { mutableStateOf("12") }
    var feeText by rememberSaveable(visible) { mutableStateOf("0") }
    var startMonth by rememberSaveable(visible) { mutableStateOf(CardTime.ym(YearMonth.now())) }
    var errorMsg by rememberSaveable(visible) { mutableStateOf<String?>(null) }

    val selectedCard = cards.firstOrNull { it.id == cardId } ?: cards.firstOrNull()

    GuardedDialog(visible = visible, onDismissRequest = onDismiss) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            shape = RoundedCornerShape(22.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(if (isZh) "新增分期计划" else "New Installment Plan", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                    cards.forEach { card ->
                        FilterChip(selected = card.id == selectedCard?.id, onClick = { cardId = card.id }, label = { Text(card.name) })
                    }
                }
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text(if (isZh) "分期名称 *" else "Title *") },
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                PrivacyAwareTextField(
                    value = principalText,
                    onValueChange = { principalText = it },
                    label = if (isZh) "分期总本金 *" else "Total Principal *",
                    privacyMasked = privacyMasked,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = termsText,
                        onValueChange = { termsText = it.filter(Char::isDigit).take(3) },
                        label = { Text(if (isZh) "总期数 (1-120)" else "Terms (1-120)") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        colors = cardStepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                    PrivacyAwareTextField(
                        value = feeText,
                        onValueChange = { feeText = it },
                        label = if (isZh) "每期手续费" else "Monthly Fee",
                        privacyMasked = privacyMasked,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        modifier = Modifier.weight(1f),
                    )
                }
                OutlinedTextField(
                    value = startMonth,
                    onValueChange = { startMonth = it },
                    label = { Text(if (isZh) "起始月份 (YYYY-MM)" else "Start Month (YYYY-MM)") },
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                errorMsg?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger) }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = onDismiss) { Text(if (isZh) "取消" else "Cancel") }
                    Spacer(Modifier.width(10.dp))
                    Button(
                        onClick = {
                            val card = selectedCard ?: return@Button
                            val t = title.trim()
                            val terms = termsText.toIntOrNull()
                            val ym = CardTime.parseYm(startMonth)
                            if (t.isEmpty() || terms == null || terms !in 1..120 || ym == null) {
                                errorMsg = if (isZh) "请检查名称、期数(1-120)与起始月份" else "Check title, terms (1–120), and month"
                                return@Button
                            }
                            val principal = runCatching { Money.parseMinor(principalText, card.currency) }.getOrNull()
                            if (principal == null || principal <= 0L) {
                                errorMsg = if (isZh) "请输入有效分期本金" else "Enter valid principal"
                                return@Button
                            }
                            val fee = if (feeText.isBlank()) 0L else runCatching { Money.parseMinor(feeText, card.currency) }.getOrElse {
                                errorMsg = if (isZh) "每期手续费格式不正确" else "Invalid monthly fee"
                                return@Button
                            }
                            val monthly = CardLedgerEngine.suggestedMonthlyPrincipal(principal, terms)
                            val now = CardTime.nowIso()
                            onSave(
                                InstallmentPlan(
                                    id = CardTime.newId(),
                                    cardId = card.id,
                                    title = t,
                                    totalPrincipalMinor = principal,
                                    totalTerms = terms,
                                    paidTerms = 0,
                                    monthlyPrincipalMinor = monthly,
                                    monthlyFeeMinor = fee,
                                    startMonth = CardTime.ym(ym),
                                    status = InstallmentStatus.ACTIVE,
                                    createdAt = now,
                                    updatedAt = now,
                                ),
                            )
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) { Text(if (isZh) "保存" else "Save") }
                }
            }
        }
    }
}

// ---- Sync & Backup Sub-Screen ---------------------------------------------------------------

private enum class CloudGuideProvider(val key: String, val labelZh: String, val labelEn: String) {
    GOOGLE_DRIVE("google_drive", "Google Drive", "Google Drive"),
    ONEDRIVE("onedrive", "OneDrive", "OneDrive"),
    ICLOUD_DRIVE("icloud_drive", "iCloud Drive", "iCloud Drive"),
    LOCAL_FOLDER("custom", "本地 / 其他网盘", "Local / Other"),
}

@Composable
fun SyncAndBackupScreen(
    state: CardStepUiState,
    syncOverwriteState: SyncOverwriteUiState,
    pendingPairingUri: String?,
    onConsumePairingUri: () -> Unit,
    onBack: () -> Unit,
    onBeforeExternalActivity: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit,
    onExportBackup: (String, () -> OutputStream?) -> Unit,
    onRestoreBackup: (String, () -> InputStream?) -> Unit,
    onSaveCloudBinding: (String, String, Boolean, String, String?) -> Unit,
    onSaveCloudPassphrase: (String) -> Unit,
    onClearCloudBinding: () -> Unit,
    onPreviewCloudOverwrite: (SyncOverwriteDirection, String?) -> Unit,
    onSaveWebDav: (String, String, String?, String?) -> Unit,
    onClearWebDav: () -> Unit,
    onPreviewWebDavOverwrite: (SyncOverwriteDirection) -> Unit,
    onPreviewLanOverwrite: (String, Int, String, SyncOverwriteDirection) -> Unit,
    onConfirmOverwrite: (Boolean) -> Unit,
    onCancelOverwrite: () -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val context = LocalContext.current
    val isZh = state.prefs.locale == AppLocale.ZH_CN
    val masked = state.prefs.privacyMasked
    val syncBusy = syncOverwriteState.loadingPreview || syncOverwriteState.executing

    var exportPassphrase by rememberSaveable { mutableStateOf("") }
    var exportConfirm by rememberSaveable { mutableStateOf("") }
    var showExportDialog by rememberSaveable { mutableStateOf(false) }
    var pendingExportPass by rememberSaveable { mutableStateOf("") }

    var pendingRestoreUri by rememberSaveable { mutableStateOf<String?>(null) }
    var restorePassphrase by rememberSaveable { mutableStateOf("") }

    var selectedCloudProviderKey by rememberSaveable(state.prefs.cloudSyncProvider) {
        mutableStateOf(
            CloudGuideProvider.entries.firstOrNull { it.key == state.prefs.cloudSyncProvider }?.key
                ?: CloudGuideProvider.GOOGLE_DRIVE.key,
        )
    }
    var cloudPassphrase by rememberSaveable { mutableStateOf("") }

    var webDavUrl by rememberSaveable(state.prefs.webDavUrl) { mutableStateOf(state.prefs.webDavUrl) }
    var webDavUser by rememberSaveable(state.prefs.webDavUsername) { mutableStateOf(state.prefs.webDavUsername) }
    var webDavPass by rememberSaveable { mutableStateOf("") }
    var syncPassphrase by rememberSaveable { mutableStateOf("") }

    var lanHost by rememberSaveable { mutableStateOf("") }
    var lanPort by rememberSaveable { mutableStateOf("") }
    var lanCode by rememberSaveable { mutableStateOf("") }
    var lanUriInput by rememberSaveable { mutableStateOf("") }
    var lanDirectionName by rememberSaveable { mutableStateOf(SyncOverwriteDirection.PULL_OVERWRITE.name) }
    val lanDirection = SyncOverwriteDirection.entries.firstOrNull { it.name == lanDirectionName }
        ?: SyncOverwriteDirection.PULL_OVERWRITE

    LaunchedEffect(pendingPairingUri) {
        if (!pendingPairingUri.isNullOrBlank()) {
            CardSyncClient.parsePairingUri(pendingPairingUri)?.let { parsed ->
                lanHost = parsed.host
                lanPort = parsed.port.toString()
                lanCode = parsed.code
                parsed.direction?.let { lanDirectionName = it.name }
            }
            onConsumePairingUri()
        }
    }

    DisposableEffect(showExportDialog, pendingRestoreUri) {
        onSensitiveScreenChanged(showExportDialog || pendingRestoreUri != null)
        onDispose { onSensitiveScreenChanged(false) }
    }

    fun persistSafUriPermission(uri: Uri) {
        val rwFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        runCatching { context.contentResolver.takePersistableUriPermission(uri, rwFlags) }
            .onFailure {
                runCatching {
                    context.contentResolver.takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION,
                    )
                }
            }
    }

    val openCloudFileLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri: Uri? ->
        if (uri != null) {
            persistSafUriPermission(uri)
            val label = SafCloudSyncFileStore.resolveSafDisplayLabel(context, uri)
            onSaveCloudBinding(
                uri.toString(),
                label,
                false,
                selectedCloudProviderKey,
                cloudPassphrase.ifEmpty { null },
            )
            cloudPassphrase = ""
        }
    }

    val createCloudFileLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream"),
    ) { uri: Uri? ->
        if (uri != null) {
            persistSafUriPermission(uri)
            val label = SafCloudSyncFileStore.resolveSafDisplayLabel(context, uri)
            onSaveCloudBinding(
                uri.toString(),
                label,
                false,
                selectedCloudProviderKey,
                cloudPassphrase.ifEmpty { null },
            )
            cloudPassphrase = ""
        }
    }

    val openCloudFolderLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocumentTree(),
    ) { uri: Uri? ->
        if (uri != null) {
            persistSafUriPermission(uri)
            val label = SafCloudSyncFileStore.resolveSafDisplayLabel(context, uri)
            onSaveCloudBinding(
                uri.toString(),
                label,
                true,
                selectedCloudProviderKey,
                cloudPassphrase.ifEmpty { null },
            )
            cloudPassphrase = ""
        }
    }

    val createBackupLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream"),
    ) { uri: Uri? ->
        val pass = pendingExportPass
        pendingExportPass = ""
        if (uri != null && pass.isNotEmpty()) {
            onExportBackup(pass) { context.contentResolver.openOutputStream(uri) }
        }
    }

    val openBackupLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri: Uri? ->
        if (uri != null) {
            pendingRestoreUri = uri.toString()
        }
    }

    val selectedProvider = CloudGuideProvider.entries.firstOrNull { it.key == selectedCloudProviderKey }
        ?: CloudGuideProvider.GOOGLE_DRIVE

    Column(modifier = Modifier.fillMaxSize()) {
        SubScreenHeader(if (isZh) "同步与备份" else "Sync & Backup", isZh, onBack)
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .testTag("screen_sync_backup"),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Direct Overwrite Policy Notice
            item(key = "overwrite_policy_banner") {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = colors.warningSoft,
                    border = BorderStroke(1.dp, colors.warning.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = CardStepIcons.WarningAmber,
                            contentDescription = null,
                            tint = colors.warning,
                            modifier = Modifier.size(20.dp),
                        )
                        Spacer(Modifier.width(10.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (isZh) "直接覆盖同步模式（弹窗确认）" else "Direct Overwrite Sync (Confirmation Required)",
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (isZh) {
                                    "每次同步将直接覆盖历史数据，拉取覆盖本机前会自动保存本地恢复备份。"
                                } else {
                                    "Every sync directly overwrites existing data. A local recovery backup is saved automatically before pulling over this device."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }

            // 1. Cloud Drive File Sync (Google Drive / OneDrive / iCloud Drive via SAF)
            item(key = "cloud_drive_card") {
                SectionCard(accentBorder = true) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(CardStepIcons.CloudSync, contentDescription = null, tint = colors.accentText)
                            Spacer(Modifier.width(8.dp))
                            Text(
                                if (isZh) "云盘文件同步" else "Cloud Drive File Sync",
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.inkPrimary,
                            )
                        }
                        StatusPill(
                            text = "CSSYNC01",
                            color = colors.accentText,
                            background = colors.accentSoft,
                        )
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) {
                            "支持 Google Drive、OneDrive、iCloud Drive 及本地同步目录，读写端到端加密文件 cardstep-sync-v1.enc，与电脑端完全互通。"
                        } else {
                            "Syncs encrypted cardstep-sync-v1.enc via Android SAF with Google Drive, OneDrive, iCloud Drive, or any synced folder — 100% compatible with Desktop."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(10.dp))

                    // Dedicated Google Drive / OneDrive / iCloud Drive Quick-Start Selector
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                    ) {
                        CloudGuideProvider.entries.forEach { provider ->
                            FilterChip(
                                selected = selectedProvider == provider,
                                onClick = { selectedCloudProviderKey = provider.key },
                                label = { Text(if (isZh) provider.labelZh else provider.labelEn) },
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.surfaceElevated,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = when (selectedProvider) {
                                    CloudGuideProvider.GOOGLE_DRIVE ->
                                        if (isZh) "Google Drive 快速绑定指引" else "Google Drive Quick Start"
                                    CloudGuideProvider.ONEDRIVE ->
                                        if (isZh) "OneDrive 快速绑定指引" else "OneDrive Quick Start"
                                    CloudGuideProvider.ICLOUD_DRIVE ->
                                        if (isZh) "iCloud Drive 快速绑定指引" else "iCloud Drive Quick Start"
                                    CloudGuideProvider.LOCAL_FOLDER ->
                                        if (isZh) "本地 / 第三方同步目录指引" else "Local / Synced Folder Guide"
                                },
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.accentText,
                            )
                            Text(
                                text = when (selectedProvider) {
                                    CloudGuideProvider.GOOGLE_DRIVE -> if (isZh) {
                                        "1. 安装并登录 Google Drive 应用；\n2. 点击「绑定同步目录」选择 Google Drive 根目录（将自动读写 CardStepSync/cardstep-sync-v1.enc），或直接绑定/新建单文件；\n3. 桌面端（Windows / macOS）同步到同一 Google Drive 目录即可互通。"
                                    } else {
                                        "1. Sign in to the Google Drive app;\n2. Tap 'Bind Sync Folder' on your Drive root (automatically uses CardStepSync/cardstep-sync-v1.enc), or bind/create the file directly;\n3. Point CardStep Desktop (Windows / macOS) at the same Google Drive folder."
                                    }
                                    CloudGuideProvider.ONEDRIVE -> if (isZh) {
                                        "1. 登录 OneDrive 应用或本地同步目录；\n2. 点击「绑定同步目录」选择 OneDrive 根目录（自动读写 CardStepSync/cardstep-sync-v1.enc），或直接绑定文件；\n3. 桌面端（Windows / macOS）选择本地 OneDrive 对应目录即可互通。"
                                    } else {
                                        "1. Sign in to OneDrive or your local OneDrive sync folder;\n2. Bind the OneDrive folder (auto-targets CardStepSync/cardstep-sync-v1.enc) or pick the file directly;\n3. Select the matching OneDrive folder on CardStep Desktop (Windows / macOS)."
                                    }
                                    CloudGuideProvider.ICLOUD_DRIVE -> if (isZh) {
                                        "1. 在支持 iCloud Drive 的文件提供器或同步目录中定位 CardStepSync/cardstep-sync-v1.enc；\n2. 点击「绑定已有文件」或「绑定同步目录」授权持久访问；\n3. 与桌面端（Windows / macOS）iCloud Drive 中的同名密文完全兼容。"
                                    } else {
                                        "1. Locate CardStepSync/cardstep-sync-v1.enc in your iCloud Drive provider or synced folder;\n2. Bind the file or folder with persistable SAF permission below;\n3. Uses the exact CSSYNC01 file format shared with Desktop (Windows / macOS) iCloud Drive."
                                    }
                                    CloudGuideProvider.LOCAL_FOLDER -> if (isZh) {
                                        "支持 Syncthing、Nextcloud、坚果云或本机存储目录：点击「绑定同步目录」后将自动读写 CardStepSync/cardstep-sync-v1.enc（亦兼容根目录同名文件）。"
                                    } else {
                                        "Works with Syncthing, Nextcloud, or local storage: bind a folder to read and overwrite CardStepSync/cardstep-sync-v1.enc (also reads root cardstep-sync-v1.enc)."
                                    }
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }

                    Spacer(Modifier.height(10.dp))
                    // Current binding status
                    if (state.prefs.cloudSyncUri.isNotBlank()) {
                        val boundDisplay = if (masked) {
                            PrivacyFormatters.MASK_TEXT
                        } else {
                            state.prefs.cloudSyncLabel.ifBlank { CardSyncClient.SYNC_OBJECT_NAME }
                        }
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = colors.accentSoft,
                            border = BorderStroke(1.dp, colors.accentBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (state.prefs.cloudSyncIsTree) {
                                            if (isZh) "已绑定云盘目录：$boundDisplay" else "Bound folder: $boundDisplay"
                                        } else {
                                            if (isZh) "已绑定同步文件：$boundDisplay" else "Bound file: $boundDisplay"
                                        },
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = if (state.prefs.cloudSyncIsTree) {
                                            if (isZh) "目标密文：CardStepSync/cardstep-sync-v1.enc" else "Target blob: CardStepSync/cardstep-sync-v1.enc"
                                        } else {
                                            if (isZh) "目标密文：cardstep-sync-v1.enc" else "Target blob: cardstep-sync-v1.enc"
                                        },
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkSecondary,
                                    )
                                }
                                OutlinedButton(onClick = onClearCloudBinding, enabled = !syncBusy) {
                                    Text(if (isZh) "解绑" else "Unbind", style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                    }

                    // SAF Binding Buttons
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            enabled = !syncBusy,
                            onClick = {
                                onBeforeExternalActivity()
                                openCloudFileLauncher.launch(arrayOf("*/*"))
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(if (isZh) "绑定已有文件" else "Bind File", style = MaterialTheme.typography.labelMedium)
                        }
                        OutlinedButton(
                            enabled = !syncBusy,
                            onClick = {
                                onBeforeExternalActivity()
                                createCloudFileLauncher.launch(CardSyncClient.SYNC_OBJECT_NAME)
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(if (isZh) "新建同步文件" else "Create File", style = MaterialTheme.typography.labelMedium)
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    OutlinedButton(
                        enabled = !syncBusy,
                        onClick = {
                            onBeforeExternalActivity()
                            openCloudFolderLauncher.launch(null)
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(CardStepIcons.FolderOpen, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (isZh) "绑定同步目录（自动读写 CardStepSync/cardstep-sync-v1.enc）" else "Bind Sync Folder (CardStepSync/cardstep-sync-v1.enc)")
                    }

                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(
                        value = cloudPassphrase,
                        onValueChange = { cloudPassphrase = it },
                        label = {
                            Text(
                                if (state.prefs.hasCloudSyncPassphrase || state.prefs.hasSyncPassphrase) {
                                    if (isZh) "端到端同步口令（已加密保存，留空沿用）" else "E2E Sync Passphrase (saved; blank to reuse)"
                                } else {
                                    if (isZh) "端到端同步口令（至少 6 位）*" else "E2E Sync Passphrase (min 6 chars) *"
                                },
                            )
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (cloudPassphrase.length >= CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
                        Spacer(Modifier.height(6.dp))
                        OutlinedButton(
                            enabled = !syncBusy,
                            onClick = {
                                onSaveCloudPassphrase(cloudPassphrase)
                                cloudPassphrase = ""
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(if (isZh) "保存云盘同步口令到密钥库" else "Save Passphrase to Keystore")
                        }
                    }

                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            enabled = !syncBusy && state.prefs.cloudSyncUri.isNotBlank(),
                            onClick = {
                                onPreviewCloudOverwrite(
                                    SyncOverwriteDirection.PUSH_OVERWRITE,
                                    cloudPassphrase.ifEmpty { null },
                                )
                            },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(CardStepIcons.CloudUpload, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isZh) "覆盖上传" else "Push Overwrite")
                        }
                        OutlinedButton(
                            enabled = !syncBusy && state.prefs.cloudSyncUri.isNotBlank(),
                            onClick = {
                                onPreviewCloudOverwrite(
                                    SyncOverwriteDirection.PULL_OVERWRITE,
                                    cloudPassphrase.ifEmpty { null },
                                )
                            },
                            modifier = Modifier.weight(1f),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accentText),
                        ) {
                            Icon(CardStepIcons.CloudDownload, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isZh) "拉取覆盖" else "Pull Overwrite")
                        }
                    }
                }
            }

            // 2. LAN Wi-Fi Direct Overwrite
            item(key = "lan_sync_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(CardStepIcons.Wifi, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "局域网 Wi-Fi 直连覆盖同步" else "LAN Wi-Fi Direct Overwrite", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "在电脑端开启局域网同步后粘贴配对链接或手动输入，选择推送覆盖电脑或拉取覆盖本机，每次执行前均会弹窗确认。"
                        else "Start LAN sync on Desktop, paste the pairing URI (including optional mode) or enter details, pick overwrite direction, and confirm.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(10.dp))
                    PrivacyAwareTextField(
                        value = lanUriInput,
                        onValueChange = { raw ->
                            lanUriInput = raw
                            CardSyncClient.parsePairingUri(raw)?.let { p ->
                                lanHost = p.host
                                lanPort = p.port.toString()
                                lanCode = p.code
                                p.direction?.let { lanDirectionName = it.name }
                            }
                        },
                        label = if (isZh) "粘贴配对链接（cardstep://pair?...）" else "Paste pairing URI (cardstep://pair?...)",
                        privacyMasked = masked,
                        modifier = Modifier.fillMaxWidth().testTag("input_lan_uri"),
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PrivacyAwareTextField(
                            value = lanHost,
                            onValueChange = { lanHost = it },
                            label = if (isZh) "局域网 IP" else "LAN IP",
                            privacyMasked = masked,
                            modifier = Modifier.weight(1.4f).testTag("input_lan_host"),
                        )
                        PrivacyAwareTextField(
                            value = lanPort,
                            onValueChange = { lanPort = it.filter(Char::isDigit).take(5) },
                            label = if (isZh) "端口" else "Port",
                            privacyMasked = masked,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1f).testTag("input_lan_port"),
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    PrivacyAwareTextField(
                        value = lanCode,
                        onValueChange = { lanCode = it.filter(Char::isDigit).take(6) },
                        label = if (isZh) "6 位一次性配对码" else "6-Digit Pairing Code",
                        privacyMasked = masked,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth().testTag("input_lan_code"),
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = lanDirection == SyncOverwriteDirection.PULL_OVERWRITE,
                            onClick = { lanDirectionName = SyncOverwriteDirection.PULL_OVERWRITE.name },
                            label = { Text(if (isZh) "拉取覆盖本机" else "Pull -> Phone") },
                        )
                        FilterChip(
                            selected = lanDirection == SyncOverwriteDirection.PUSH_OVERWRITE,
                            onClick = { lanDirectionName = SyncOverwriteDirection.PUSH_OVERWRITE.name },
                            label = { Text(if (isZh) "推送覆盖电脑" else "Push -> Desktop") },
                        )
                    }
                    Spacer(Modifier.height(10.dp))
                    Button(
                        enabled = !syncBusy && lanHost.isNotBlank() && lanPort.toIntOrNull() != null && lanCode.length == 6,
                        onClick = { onPreviewLanOverwrite(lanHost, lanPort.toInt(), lanCode, lanDirection) },
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Icon(CardStepIcons.Sync, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(
                            if (lanDirection == SyncOverwriteDirection.PUSH_OVERWRITE) {
                                if (isZh) "推送覆盖电脑端" else "Push Overwrite Desktop"
                            } else {
                                if (isZh) "拉取覆盖本机" else "Pull Overwrite Phone"
                            },
                        )
                    }
                }
            }

            // 3. Encrypted WebDAV Direct Overwrite
            item(key = "webdav_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(CardStepIcons.CloudSync, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "加密 WebDAV 覆盖同步" else "Encrypted WebDAV Overwrite", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "强制 HTTPS 传输；密码与口令经硬件密钥库加密保存，远端仅存放密文对象 cardstep-sync-v1.enc。"
                        else "HTTPS required; credentials are stored encrypted via Android Keystore. Remote stores only encrypted cardstep-sync-v1.enc.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(10.dp))
                    PrivacyAwareTextField(
                        value = webDavUrl,
                        onValueChange = { webDavUrl = it },
                        label = if (isZh) "WebDAV 地址 (https://...)" else "WebDAV URL (https://...)",
                        privacyMasked = masked,
                        modifier = Modifier.fillMaxWidth().testTag("input_webdav_url"),
                    )
                    Spacer(Modifier.height(8.dp))
                    PrivacyAwareTextField(
                        value = webDavUser,
                        onValueChange = { webDavUser = it },
                        label = if (isZh) "用户名" else "Username",
                        privacyMasked = masked,
                        modifier = Modifier.fillMaxWidth().testTag("input_webdav_user"),
                    )
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = webDavPass,
                        onValueChange = { webDavPass = it },
                        label = {
                            Text(
                                if (state.prefs.hasWebDavPassword) {
                                    if (isZh) "WebDAV 密码（已加密保存，留空不修改）" else "WebDAV Password (saved; blank to keep)"
                                } else {
                                    if (isZh) "WebDAV 密码" else "WebDAV Password"
                                },
                            )
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = syncPassphrase,
                        onValueChange = { syncPassphrase = it },
                        label = {
                            Text(
                                if (state.prefs.hasSyncPassphrase) {
                                    if (isZh) "端到端同步口令（已加密保存，留空不修改）" else "E2E Sync Passphrase (saved; blank to keep)"
                                } else {
                                    if (isZh) "端到端同步口令（至少 6 位）*" else "E2E Sync Passphrase (min 6 chars) *"
                                },
                            )
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        enabled = !syncBusy,
                        onClick = {
                            onSaveWebDav(
                                webDavUrl,
                                webDavUser,
                                webDavPass.ifEmpty { null },
                                syncPassphrase.ifEmpty { null },
                            )
                            webDavPass = ""
                            syncPassphrase = ""
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text(if (isZh) "保存 WebDAV 配置" else "Save WebDAV Settings") }
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            enabled = !syncBusy && state.prefs.webDavUrl.isNotBlank(),
                            onClick = { onPreviewWebDavOverwrite(SyncOverwriteDirection.PUSH_OVERWRITE) },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(CardStepIcons.CloudUpload, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isZh) "覆盖上传" else "Push Overwrite")
                        }
                        OutlinedButton(
                            enabled = !syncBusy && state.prefs.webDavUrl.isNotBlank(),
                            onClick = { onPreviewWebDavOverwrite(SyncOverwriteDirection.PULL_OVERWRITE) },
                            modifier = Modifier.weight(1f),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accentText),
                        ) {
                            Icon(CardStepIcons.CloudDownload, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isZh) "拉取覆盖" else "Pull Overwrite")
                        }
                    }
                    if (state.prefs.webDavUrl.isNotBlank() || state.prefs.lastSyncAt.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (state.prefs.lastSyncAt.isNotBlank()) {
                                    val ts = if (masked) PrivacyFormatters.MASK_TEXT else state.prefs.lastSyncAt.take(19).replace('T', ' ')
                                    (if (isZh) "上次同步：" else "Last sync: ") + ts
                                } else {
                                    if (isZh) "尚未执行同步" else "Not synced yet"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkSecondary,
                            )
                            if (state.prefs.webDavUrl.isNotBlank()) {
                                OutlinedButton(onClick = onClearWebDav, enabled = !syncBusy) {
                                    Text(if (isZh) "清除配置" else "Clear", style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    }
                }
            }

            // 4. Encrypted Local Backup (.csbackup)
            item(key = "csbackup_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(CardStepIcons.Backup, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "加密备份 (.csbackup)" else "Encrypted Backup (.csbackup)", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "使用端到端 AES-256-GCM 加密，与桌面端（Windows / macOS）完全互通；恢复前先做隔离完整性校验。"
                        else "End-to-end AES-256-GCM encrypted and 100% compatible with CardStep Desktop (Windows / macOS). Verified in isolation before restore.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            onClick = { showExportDialog = true },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Text(if (isZh) "导出备份" else "Export")
                        }
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                openBackupLauncher.launch(arrayOf("*/*"))
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(if (isZh) "导入恢复" else "Restore")
                        }
                    }
                }
            }
        }
    }

    // Mandatory Direct Overwrite Confirmation Modal (gated by !LocalAppLocked.current via GuardedDialog)
    SyncOverwriteConfirmDialog(
        preview = syncOverwriteState.pendingPreview,
        executing = syncOverwriteState.executing,
        isZh = isZh,
        privacyMasked = masked,
        onCancel = onCancelOverwrite,
        onConfirm = { onConfirmOverwrite(true) },
    )

    // Export Passphrase Dialog
    GuardedDialog(visible = showExportDialog, onDismissRequest = { showExportDialog = false }) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(if (isZh) "设置备份加密口令" else "Set Backup Passphrase", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                OutlinedTextField(
                    value = exportPassphrase,
                    onValueChange = { exportPassphrase = it },
                    label = { Text(if (isZh) "口令（至少 6 位）" else "Passphrase (min 6 chars)") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = exportConfirm,
                    onValueChange = { exportConfirm = it },
                    label = { Text(if (isZh) "确认口令" else "Confirm Passphrase") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                val valid = exportPassphrase.length >= CardBackupCrypto.MIN_PASSPHRASE_LENGTH &&
                    exportPassphrase == exportConfirm
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = { showExportDialog = false; exportPassphrase = ""; exportConfirm = "" }) {
                        Text(if (isZh) "取消" else "Cancel")
                    }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        enabled = valid,
                        onClick = {
                            pendingExportPass = exportPassphrase
                            exportPassphrase = ""
                            exportConfirm = ""
                            showExportDialog = false
                            onBeforeExternalActivity()
                            createBackupLauncher.launch("cardstep-backup-${LocalDate.now()}.csbackup")
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) { Text(if (isZh) "选择保存位置" else "Choose File") }
                }
            }
        }
    }

    // Restore Passphrase Dialog
    GuardedDialog(visible = pendingRestoreUri != null, onDismissRequest = { pendingRestoreUri = null; restorePassphrase = "" }) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(if (isZh) "输入备份解密口令" else "Enter Backup Passphrase", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                OutlinedTextField(
                    value = restorePassphrase,
                    onValueChange = { restorePassphrase = it },
                    label = { Text(if (isZh) "备份口令" else "Passphrase") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = { pendingRestoreUri = null; restorePassphrase = "" }) {
                        Text(if (isZh) "取消" else "Cancel")
                    }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        enabled = restorePassphrase.isNotEmpty(),
                        onClick = {
                            val uri = pendingRestoreUri!!.toUri()
                            val p = restorePassphrase
                            pendingRestoreUri = null
                            restorePassphrase = ""
                            onRestoreBackup(p) { context.contentResolver.openInputStream(uri) }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) { Text(if (isZh) "校验并恢复" else "Verify & Restore") }
                }
            }
        }
    }
}

@Composable
internal fun SyncOverwriteConfirmDialog(
    preview: SyncOverwritePreview?,
    executing: Boolean,
    isZh: Boolean,
    privacyMasked: Boolean,
    onCancel: () -> Unit,
    onConfirm: () -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    GuardedDialog(
        visible = preview != null,
        onDismissRequest = { if (!executing) onCancel() },
    ) {
        val current = preview ?: return@GuardedDialog
        val copy = SyncPreviewFormatter.formatConfirmation(
            preview = current,
            isChinese = isZh,
            privacyMasked = privacyMasked,
        )
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(20.dp)
                .testTag("dialog_sync_overwrite_confirm"),
            shape = RoundedCornerShape(22.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = CardStepIcons.WarningAmber,
                        contentDescription = null,
                        tint = colors.danger,
                        modifier = Modifier.size(24.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = copy.title,
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.inkPrimary,
                    )
                }

                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.dangerSoft,
                    border = BorderStroke(1.dp, colors.danger.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = copy.warningBanner,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkPrimary,
                        modifier = Modifier.padding(12.dp),
                    )
                }

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(copy.directionLine, style = MaterialTheme.typography.titleSmall, color = colors.accentText)
                    Text(copy.targetLine, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                    HorizontalDivider(color = colors.border)
                    Text(copy.localSummaryLine, style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                    Text(copy.remoteSummaryLine, style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                }

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(
                        enabled = !executing,
                        onClick = onCancel,
                        modifier = Modifier.testTag("btn_cancel_sync_overwrite"),
                    ) {
                        Text(if (isZh) "取消" else "Cancel")
                    }
                    Spacer(Modifier.width(10.dp))
                    val isPull = current.direction == SyncOverwriteDirection.PULL_OVERWRITE
                    val confirmBg = if (isPull) colors.danger else colors.accent
                    val confirmFg = if (isPull) {
                        if (colors.isDark) colors.onAccent else Color.White
                    } else {
                        colors.onAccent
                    }
                    Button(
                        enabled = !executing,
                        onClick = onConfirm,
                        modifier = Modifier.testTag("btn_confirm_sync_overwrite"),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = confirmBg,
                            contentColor = confirmFg,
                        ),
                    ) {
                        if (executing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                                color = confirmFg,
                            )
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(copy.confirmButtonLabel)
                    }
                }
            }
        }
    }
}

// ---- Privacy & Security Sub-Screen ----------------------------------------------------------

@Composable
fun SecurityScreen(
    state: CardStepUiState,
    onBack: () -> Unit,
    onTogglePrivacy: () -> Unit,
    onConfigurePin: (String, String?, (Boolean) -> Unit) -> Unit,
    onDisablePin: (String, (Boolean) -> Unit) -> Unit,
    onSetBiometric: (Boolean) -> Unit,
    onLockNow: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN

    var showSetPinDialog by rememberSaveable { mutableStateOf(false) }
    var showDisablePinDialog by rememberSaveable { mutableStateOf(false) }
    var currentPinForChange by rememberSaveable { mutableStateOf("") }
    var pin1 by rememberSaveable { mutableStateOf("") }
    var pin2 by rememberSaveable { mutableStateOf("") }
    var verifyPin by rememberSaveable { mutableStateOf("") }

    DisposableEffect(showSetPinDialog, showDisablePinDialog) {
        onSensitiveScreenChanged(showSetPinDialog || showDisablePinDialog)
        onDispose { onSensitiveScreenChanged(false) }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubScreenHeader(if (isZh) "隐私与安全" else "Privacy & Security", isZh, onBack)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item(key = "privacy_card") {
                SectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(if (isZh) "隐私隐藏模式" else "Privacy Mask Mode", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                            Text(
                                if (isZh) "一键隐藏所有金额、额度、卡号后四位、备注及弹窗输入框内容（不影响正常截屏）。"
                                else "Masks all amounts, limits, last4 digits, memos, and modal inputs without blocking normal screenshots.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                        Spacer(Modifier.width(10.dp))
                        Switch(
                            checked = state.prefs.privacyMasked,
                            onCheckedChange = { onTogglePrivacy() },
                            modifier = Modifier.testTag("switch_privacy_mode"),
                        )
                    }
                }
            }

            item(key = "app_lock_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(CardStepIcons.Lock, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "本地应用锁" else "Local App Lock", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "使用加盐 scrypt 算法校验本地 PIN，连续错误 5 次自动触发指数退避冷却；切至后台自动锁定。"
                        else "Salted scrypt PIN verification with exponential backoff after 5 failed attempts. Locks automatically in background.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            onClick = { currentPinForChange = ""; pin1 = ""; pin2 = ""; showSetPinDialog = true },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Text(
                                if (state.prefs.pinLockEnabled) {
                                    if (isZh) "修改 PIN 码" else "Change PIN"
                                } else {
                                    if (isZh) "设置 PIN 码" else "Set PIN"
                                },
                            )
                        }
                        if (state.prefs.pinLockEnabled) {
                            OutlinedButton(
                                onClick = { verifyPin = ""; showDisablePinDialog = true },
                                modifier = Modifier.weight(1f),
                            ) { Text(if (isZh) "关闭应用锁" else "Disable Lock") }
                        }
                    }

                    if (state.prefs.pinLockEnabled) {
                        Spacer(Modifier.height(12.dp))
                        HorizontalDivider(color = colors.border)
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(if (isZh) "生物识别快捷解锁" else "Biometric Unlock", style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                Text(
                                    if (isZh) "指纹或面容不可用时始终保持锁定，需通过本地 PIN 码解锁。" else "Fail-closed: always requires local PIN if biometrics fail or are unavailable.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                            Switch(
                                checked = state.prefs.biometricLockEnabled,
                                onCheckedChange = onSetBiometric,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = onLockNow,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Icon(CardStepIcons.Lock, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isZh) "立即锁定应用" else "Lock Now")
                        }
                    }
                }
            }
        }
    }

    GuardedDialog(visible = showSetPinDialog, onDismissRequest = { showSetPinDialog = false }) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    if (state.prefs.pinLockEnabled) {
                        if (isZh) "修改本地 PIN 码" else "Change Local PIN"
                    } else {
                        if (isZh) "设置本地 PIN 码" else "Configure Local PIN"
                    },
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.inkPrimary,
                )
                if (state.prefs.pinLockEnabled) {
                    OutlinedTextField(
                        value = currentPinForChange,
                        onValueChange = { currentPinForChange = it },
                        label = { Text(if (isZh) "当前 PIN 码" else "Current PIN") },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                OutlinedTextField(
                    value = pin1,
                    onValueChange = { pin1 = it },
                    label = { Text(if (isZh) "输入新 PIN（4–32 位）" else "New PIN (4–32 chars)") },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = pin2,
                    onValueChange = { pin2 = it },
                    label = { Text(if (isZh) "再次输入确认" else "Confirm PIN") },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                val currentOk = !state.prefs.pinLockEnabled || currentPinForChange.trim().length >= 4
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = { showSetPinDialog = false }) { Text(if (isZh) "取消" else "Cancel") }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        enabled = currentOk && pin1.trim().length in 4..32 && pin1 == pin2,
                        onClick = {
                            val submittedNew = pin1
                            val submittedCur = currentPinForChange.takeIf { state.prefs.pinLockEnabled }
                            onConfigurePin(submittedNew, submittedCur) { ok -> if (ok) showSetPinDialog = false }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) { Text(if (isZh) "保存并启用" else "Save") }
                }
            }
        }
    }

    GuardedDialog(visible = showDisablePinDialog, onDismissRequest = { showDisablePinDialog = false }) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(if (isZh) "验证当前 PIN 码以关闭应用锁" else "Verify current PIN to disable lock", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                OutlinedTextField(
                    value = verifyPin,
                    onValueChange = { verifyPin = it },
                    label = { Text(if (isZh) "当前 PIN 码" else "Current PIN") },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = { showDisablePinDialog = false }) { Text(if (isZh) "取消" else "Cancel") }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        enabled = verifyPin.trim().length >= 4,
                        onClick = {
                            val submitted = verifyPin
                            onDisablePin(submitted) { ok -> if (ok) showDisablePinDialog = false }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.danger),
                    ) { Text(if (isZh) "关闭应用锁" else "Disable") }
                }
            }
        }
    }
}

// ---- Reminders Sub-Screen -------------------------------------------------------------------

@Composable
fun RemindersScreen(
    state: CardStepUiState,
    onBack: () -> Unit,
    onToggleGlobal: (Boolean) -> Unit,
    onToggleCardReminder: (CreditCard, Boolean) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN

    Column(modifier = Modifier.fillMaxSize()) {
        SubScreenHeader(if (isZh) "提醒设置" else "Reminders", isZh, onBack)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "global_rem") {
                SectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(if (isZh) "全局还款与账单日提醒" else "Global Due & Statement Reminders", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                            Text(
                                if (isZh) "系统通知严格不展示任何金额、额度、卡号后四位或备注，防止锁屏泄密。"
                                else "OS notifications never include amounts, limits, last4 digits, or memos.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                        Spacer(Modifier.width(10.dp))
                        Switch(checked = state.prefs.remindersEnabled, onCheckedChange = onToggleGlobal)
                    }
                }
            }
            if (state.snapshot.activeCards.isNotEmpty()) {
                item(key = "per_card_header") {
                    Text(
                        if (isZh) "按卡片开关" else "Per-Card Reminders",
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.inkSecondary,
                    )
                }
                items(state.snapshot.activeCards, key = { it.id }) { card ->
                    SectionCard(contentPadding = 14.dp) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(card.name, style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                Text(
                                    if (isZh) "提前 ${card.remindDays().joinToString("/")} 天提醒" else "Remind ${card.remindDays().joinToString("/")}d before due",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                            Switch(
                                checked = card.isReminderEnabled,
                                enabled = state.prefs.remindersEnabled,
                                onCheckedChange = { onToggleCardReminder(card, it) },
                            )
                        }
                    }
                }
            }
        }
    }
}

// ---- User Guide Sub-Screen ------------------------------------------------------------------

@Composable
fun UserGuideScreen(isZh: Boolean, onBack: () -> Unit) {
    val colors = CardStepThemeTokens.colors
    val sections = if (isZh) {
        listOf(
            "今天刷哪张最划算" to "在账单日次日消费，交易会记入下一期账单并享有最长免息期。总览页自动按今日免息天数与可用额度对在用卡片排序。",
            "流水与账单双轨记账" to "既可直接录入出账金额，也可逐笔记录消费、退款与还款。当还款关联具体账单时，系统会严格拦截超额还款，冲正操作保留完整历史记录。",
            "分期与免年费进度" to "分期计划自动计算剩余本金与每月月供，支持一键「记一期已还」；年费支持按刷卡笔数或消费金额滚动 12 个月自动累计。",
            "本地优先与跨端加密同步" to "全部数据默认仅保存在设备本地 SQLite 数据库中。您可随时导出加密 .csbackup 备份，或通过 Google Drive / OneDrive / iCloud Drive 云盘文件、HTTPS WebDAV 与局域网 Wi-Fi 直连与电脑端端到端加密覆盖同步；每次同步均弹窗确认，拉取覆盖本机前自动保存本地恢复备份。",
            "隐私模式与本地应用锁" to "点击顶部眼睛图标即可隐藏全部金额、卡号后四位与备注。开启本地 PIN 锁后支持生物识别辅助解锁，系统提醒通知绝不泄露敏感金额与备注。",
        )
    } else {
        listOf(
            "Best Card Today (Grace Period)" to "Purchases made right after a card's billing date land on next month's statement for the longest interest-free window. Overview ranks active cards automatically.",
            "Transactions, Statements & Safeguards" to "Track individual transactions or statement snapshots. Repaying a linked statement enforces exact minor-unit conservation and blocks overpayment; reversals keep an immutable trail.",
            "Installments & Annual Fee Waivers" to "Track remaining principal and monthly burden with 1-tap term payments, plus rolling 12-month swipe-count or spend-amount annual fee progress.",
            "Local-First Backups & Encrypted Sync" to "Your ledger stays strictly on-device by default. Export encrypted .csbackup archives anytime or run confirmed end-to-end encrypted direct overwrite sync with CardStep Desktop via Google Drive / OneDrive / iCloud Drive, HTTPS WebDAV, or LAN Wi-Fi Direct; pull overwrites always save an automatic local recovery backup first.",
            "Privacy Mask & App Lock" to "Tap the eye icon to hide all amounts, last4 digits, and memos across screens and inputs. Enable salted local PIN lock with optional biometrics; OS reminders never show sensitive numbers.",
        )
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubScreenHeader(if (isZh) "简易说明书" else "User Guide", isZh, onBack)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(sections) { (title, body) ->
                SectionCard {
                    Text(title, style = MaterialTheme.typography.titleMedium, color = colors.accentText)
                    Spacer(Modifier.height(6.dp))
                    Text(body, style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                }
            }
        }
    }
}

// ---- Software Updates Sub-Screen ------------------------------------------------------------

@Composable
fun UpdatesScreen(
    isZh: Boolean,
    updateState: UpdateUiState,
    onBack: () -> Unit,
    onBeforeExternalActivity: () -> Unit,
    onCheckUpdates: () -> Unit,
    onDownloadUpdate: (CardUpdateAsset, (File) -> Unit) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val context = LocalContext.current

    fun launchApkInstall(file: File) {
        onBeforeExternalActivity()
        val uri = FileProvider.getUriForFile(context, "${BuildConfig.APPLICATION_ID}.updates", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubScreenHeader(if (isZh) "软件更新" else "Software Updates", isZh, onBack)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item(key = "upd_card") {
                SectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text(if (isZh) "卡阶 · CardStep" else "CardStep", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                            Text("v${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodyMedium, color = colors.accentText)
                        }
                        Icon(CardStepIcons.ChevronRight, contentDescription = null, tint = colors.inkMuted)
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(
                        if (isZh) "仅向 GitHub Releases 查询最新版本，自动匹配设备 CPU 架构安装包并校验 SHA-256 摘要。"
                        else "Checks GitHub Releases only, matches your device ABI package automatically, and verifies SHA-256 before install.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(14.dp))
                    Button(
                        onClick = onCheckUpdates,
                        enabled = !updateState.checking && !updateState.downloading,
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        if (updateState.checking) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.onAccent)
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(if (isZh) "检查更新" else "Check for Updates")
                    }

                    updateState.error?.let { err ->
                        Spacer(Modifier.height(10.dp))
                        Text(err, style = MaterialTheme.typography.bodySmall, color = colors.danger)
                    }

                    updateState.releaseInfo?.let { info ->
                        Spacer(Modifier.height(14.dp))
                        HorizontalDivider(color = colors.border)
                        Spacer(Modifier.height(12.dp))
                        if (!info.isNewer) {
                            Text(
                                if (isZh) "当前已是最新版本 (v${info.version})。" else "You are up to date (v${info.version}).",
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.success,
                            )
                        } else {
                            Text(
                                if (isZh) "发现新版本 v${info.version}" else "New version available: v${info.version}",
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.accentText,
                            )
                            if (info.notes.isNotBlank()) {
                                Spacer(Modifier.height(6.dp))
                                Text(info.notes, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                            }
                            if (updateState.downloading) {
                                Spacer(Modifier.height(10.dp))
                                LinearProgressIndicator(
                                    progress = { updateState.downloadPercent / 100f },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Text("${updateState.downloadPercent}%", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                            }
                            info.apk?.let { asset ->
                                Spacer(Modifier.height(10.dp))
                                Button(
                                    enabled = !updateState.downloading,
                                    onClick = {
                                        val cached = updateState.verifiedApkFile
                                        if (cached != null && cached.isFile) {
                                            launchApkInstall(cached)
                                        } else {
                                            onDownloadUpdate(asset) { file -> launchApkInstall(file) }
                                        }
                                    },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Icon(CardStepIcons.Download, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        if (updateState.verifiedApkFile != null) {
                                            if (isZh) "安装已校验版本 (${asset.name})" else "Install Verified (${asset.name})"
                                        } else {
                                            if (isZh) "下载并校验 (${asset.name})" else "Download & Verify (${asset.name})"
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
