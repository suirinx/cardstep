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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Backup
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.automirrored.rounded.MenuBook
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Wifi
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import io.github.suirinx.cardstep.BuildConfig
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
import io.github.suirinx.cardstep.ui.components.EmptyPlaceholder
import io.github.suirinx.cardstep.ui.components.GuardedDialog
import io.github.suirinx.cardstep.ui.components.PrivacyAwareTextField
import io.github.suirinx.cardstep.ui.components.SectionCard
import io.github.suirinx.cardstep.ui.components.StatusPill
import io.github.suirinx.cardstep.ui.components.cardStepFieldColors
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.update.CardUpdateAsset
import io.github.suirinx.cardstep.viewmodel.CardStepUiState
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
                    icon = Icons.Rounded.CalendarMonth,
                    title = if (isZh) "分期管理" else "Installments",
                    subtitle = if (isZh) "追踪每期本金与手续费，一键记一期已还" else "Track terms, monthly burden, and 1-tap pay",
                    onClick = { onNavigate(MoreRoutes.INSTALLMENTS) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = Icons.Rounded.CloudSync,
                    title = if (isZh) "同步与备份" else "Sync & Backup",
                    subtitle = if (isZh) "加密 .csbackup 备份、WebDAV 与局域网直连同步" else "Encrypted .csbackup, WebDAV & LAN direct sync",
                    onClick = { onNavigate(MoreRoutes.SYNC) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = Icons.Rounded.Security,
                    title = if (isZh) "隐私与安全" else "Privacy & Security",
                    subtitle = if (isZh) "隐私隐藏、本地 PIN 锁与生物识别解锁" else "Privacy mask, local PIN lock & biometrics",
                    onClick = { onNavigate(MoreRoutes.SECURITY) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = Icons.Rounded.Notifications,
                    title = if (isZh) "提醒设置" else "Reminders",
                    subtitle = if (isZh) "还款日与账单日隐私安全通知" else "Privacy-safe due & statement alerts",
                    onClick = { onNavigate(MoreRoutes.REMINDERS) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = Icons.AutoMirrored.Rounded.MenuBook,
                    title = if (isZh) "简易说明书" else "User Guide",
                    subtitle = if (isZh) "免息期计算、防超还机制与跨端同步说明" else "How grace periods, safeguards, and sync work",
                    onClick = { onNavigate(MoreRoutes.GUIDE) },
                )
                HorizontalDivider(color = colors.border)
                MoreRow(
                    icon = Icons.Rounded.SystemUpdate,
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
        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = colors.inkMuted)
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
                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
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
                            icon = Icons.Rounded.CalendarMonth,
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
                                    Icon(Icons.Rounded.DeleteOutline, contentDescription = if (isZh) "删除" else "Delete", tint = colors.danger)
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
                                        Icon(Icons.Rounded.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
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
                Icon(Icons.Rounded.Add, contentDescription = if (isZh) "新增分期" else "Add Installment")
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

@Composable
fun SyncAndBackupScreen(
    state: CardStepUiState,
    pendingPairingUri: String?,
    onConsumePairingUri: () -> Unit,
    onBack: () -> Unit,
    onBeforeExternalActivity: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit,
    onExportBackup: (String, () -> OutputStream?) -> Unit,
    onRestoreBackup: (String, () -> InputStream?) -> Unit,
    onSaveWebDav: (String, String, String?, String?) -> Unit,
    onClearWebDav: () -> Unit,
    onRunWebDavSync: () -> Unit,
    onRunLanSync: (String, Int, String) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val context = LocalContext.current
    val isZh = state.prefs.locale == AppLocale.ZH_CN

    var exportPassphrase by rememberSaveable { mutableStateOf("") }
    var exportConfirm by rememberSaveable { mutableStateOf("") }
    var showExportDialog by rememberSaveable { mutableStateOf(false) }
    var pendingExportPass by rememberSaveable { mutableStateOf("") }

    var pendingRestoreUri by rememberSaveable { mutableStateOf<String?>(null) }
    var restorePassphrase by rememberSaveable { mutableStateOf("") }

    var webDavUrl by rememberSaveable(state.prefs.webDavUrl) { mutableStateOf(state.prefs.webDavUrl) }
    var webDavUser by rememberSaveable(state.prefs.webDavUsername) { mutableStateOf(state.prefs.webDavUsername) }
    var webDavPass by rememberSaveable { mutableStateOf("") }
    var syncPassphrase by rememberSaveable { mutableStateOf("") }

    var lanHost by rememberSaveable { mutableStateOf("") }
    var lanPort by rememberSaveable { mutableStateOf("") }
    var lanCode by rememberSaveable { mutableStateOf("") }
    var lanUriInput by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(pendingPairingUri) {
        if (!pendingPairingUri.isNullOrBlank()) {
            CardSyncClient.parsePairingUri(pendingPairingUri)?.let { parsed ->
                lanHost = parsed.host
                lanPort = parsed.port.toString()
                lanCode = parsed.code
            }
            onConsumePairingUri()
        }
    }

    DisposableEffect(showExportDialog, pendingRestoreUri) {
        onSensitiveScreenChanged(showExportDialog || pendingRestoreUri != null)
        onDispose { onSensitiveScreenChanged(false) }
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

    Column(modifier = Modifier.fillMaxSize()) {
        SubScreenHeader(if (isZh) "同步与备份" else "Sync & Backup", isZh, onBack)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // 1. Encrypted .csbackup
            item(key = "csbackup_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.Backup, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "加密备份 (.csbackup)" else "Encrypted Backup (.csbackup)", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "使用端到端 AES-256-GCM 加密，与 Windows 桌面端完全互通；恢复前先做隔离完整性校验。"
                        else "End-to-end AES-256-GCM encrypted and 100% compatible with CardStep Desktop. Verified in isolation before restore.",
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

            // 2. LAN Wi-Fi Direct Sync
            item(key = "lan_sync_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.Wifi, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "局域网 Wi-Fi 直连同步" else "LAN Wi-Fi Direct Sync", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "在电脑端开启局域网同步后，输入配对地址或粘贴配对链接，使用一次性 6 位配对码加密交换合并数据。"
                        else "Start LAN sync on Desktop, then enter Host, Port, and the 6-digit one-time pairing code (or paste pairing URI).",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(
                        value = lanUriInput,
                        onValueChange = { raw ->
                            lanUriInput = raw
                            CardSyncClient.parsePairingUri(raw)?.let { p ->
                                lanHost = p.host
                                lanPort = p.port.toString()
                                lanCode = p.code
                            }
                        },
                        label = { Text(if (isZh) "粘贴配对链接（可选 cardstep://pair?...）" else "Paste pairing URI (optional)") },
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = lanHost,
                            onValueChange = { lanHost = it },
                            label = { Text(if (isZh) "局域网 IP" else "LAN IP") },
                            singleLine = true,
                            colors = cardStepFieldColors(),
                            modifier = Modifier.weight(1.4f),
                        )
                        OutlinedTextField(
                            value = lanPort,
                            onValueChange = { lanPort = it.filter(Char::isDigit).take(5) },
                            label = { Text(if (isZh) "端口" else "Port") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            colors = cardStepFieldColors(),
                            modifier = Modifier.weight(1f),
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = lanCode,
                        onValueChange = { lanCode = it.filter(Char::isDigit).take(6) },
                        label = { Text(if (isZh) "6 位一次性配对码" else "6-Digit Pairing Code") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(10.dp))
                    Button(
                        enabled = lanHost.isNotBlank() && lanPort.toIntOrNull() != null && lanCode.length == 6,
                        onClick = { onRunLanSync(lanHost, lanPort.toInt(), lanCode) },
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Icon(Icons.Rounded.Sync, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (isZh) "立即局域网同步" else "Sync Over LAN Now")
                    }
                }
            }

            // 3. Encrypted WebDAV Sync
            item(key = "webdav_card") {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.CloudSync, contentDescription = null, tint = colors.accentText)
                        Spacer(Modifier.width(8.dp))
                        Text(if (isZh) "加密 WebDAV 同步" else "Encrypted WebDAV Sync", style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (isZh) "强制 HTTPS 传输；密码与同步口令经系统硬件密钥库加密保存，远端仅存放密文对象 cardstep-sync-v1.enc。"
                        else "HTTPS required; credentials are stored encrypted via Android Keystore. Remote stores only encrypted cardstep-sync-v1.enc.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(
                        value = webDavUrl,
                        onValueChange = { webDavUrl = it },
                        label = { Text(if (isZh) "WebDAV 地址 (https://...)" else "WebDAV URL (https://...)") },
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = webDavUser,
                        onValueChange = { webDavUser = it },
                        label = { Text(if (isZh) "用户名" else "Username") },
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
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
                                    if (isZh) "端到端同步口令 *" else "E2E Sync Passphrase *"
                                },
                            )
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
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
                            modifier = Modifier.weight(1f),
                        ) { Text(if (isZh) "保存配置" else "Save") }
                        Button(
                            onClick = onRunWebDavSync,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) { Text(if (isZh) "立即同步" else "Sync Now") }
                    }
                    if (state.prefs.webDavUrl.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (state.prefs.lastSyncAt.isNotBlank()) {
                                    (if (isZh) "上次同步：" else "Last sync: ") + state.prefs.lastSyncAt.take(19).replace('T', ' ')
                                } else {
                                    if (isZh) "尚未执行同步" else "Not synced yet"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkSecondary,
                            )
                            OutlinedButton(onClick = onClearWebDav) {
                                Text(if (isZh) "清除配置" else "Clear", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
            }
        }
    }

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
                    label = { Text(if (isZh) "口令（至少 4 位）" else "Passphrase (min 4 chars)") },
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
                val valid = exportPassphrase.length >= 4 && exportPassphrase == exportConfirm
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
                        Icon(Icons.Rounded.Lock, contentDescription = null, tint = colors.accentText)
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
                            Icon(Icons.Rounded.Lock, contentDescription = null, modifier = Modifier.size(18.dp))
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
            "本地优先与跨端加密同步" to "全部数据默认仅保存在设备本地 SQLite 数据库中。您可随时导出加密 .csbackup 备份，或通过 HTTPS WebDAV 与局域网 Wi-Fi 直连与电脑端端到端加密合并。",
            "隐私模式与本地应用锁" to "点击顶部眼睛图标即可隐藏全部金额、卡号后四位与备注。开启本地 PIN 锁后支持生物识别辅助解锁，系统提醒通知绝不泄露敏感金额与备注。",
        )
    } else {
        listOf(
            "Best Card Today (Grace Period)" to "Purchases made right after a card's billing date land on next month's statement for the longest interest-free window. Overview ranks active cards automatically.",
            "Transactions, Statements & Safeguards" to "Track individual transactions or statement snapshots. Repaying a linked statement enforces exact minor-unit conservation and blocks overpayment; reversals keep an immutable trail.",
            "Installments & Annual Fee Waivers" to "Track remaining principal and monthly burden with 1-tap term payments, plus rolling 12-month swipe-count or spend-amount annual fee progress.",
            "Local-First Backups & Encrypted Sync" to "Your ledger stays strictly on-device by default. Export encrypted .csbackup archives anytime or sync end-to-end encrypted with CardStep Desktop via HTTPS WebDAV or LAN Wi-Fi Direct.",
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
                        Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = colors.inkMuted)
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
                                    Icon(Icons.Rounded.Download, contentDescription = null, modifier = Modifier.size(18.dp))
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
