package io.github.suirinx.cardstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.suirinx.cardstep.data.model.AnnualFeeMode
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.RepayMode
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.domain.CardTime
import io.github.suirinx.cardstep.domain.Money
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import io.github.suirinx.cardstep.ui.components.CARD_ACCENT_SWATCHES
import io.github.suirinx.cardstep.ui.components.EmptyPlaceholder
import io.github.suirinx.cardstep.ui.components.GuardedDialog
import io.github.suirinx.cardstep.ui.components.PrivacyAwareTextField
import io.github.suirinx.cardstep.ui.components.SectionCard
import io.github.suirinx.cardstep.ui.components.StatusPill
import io.github.suirinx.cardstep.ui.components.UtilizationBar
import io.github.suirinx.cardstep.ui.components.cardStepFieldColors
import io.github.suirinx.cardstep.ui.components.parseAccentColor
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.viewmodel.CardStepUiState

@Composable
fun CardsScreen(
    state: CardStepUiState,
    openCreateTrigger: Int,
    onConsumeCreateTrigger: () -> Unit,
    onSaveCard: (CreditCard) -> Unit,
    onArchiveCard: (String, Boolean) -> Unit,
    onDeleteCard: (String) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN
    val masked = state.prefs.privacyMasked
    var showArchived by rememberSaveable { mutableStateOf(false) }
    var editorVisible by rememberSaveable { mutableStateOf(false) }
    var editingCardId by rememberSaveable { mutableStateOf<String?>(null) }
    var confirmDeleteCardId by rememberSaveable { mutableStateOf<String?>(null) }

    if (openCreateTrigger > 0) {
        editingCardId = null
        editorVisible = true
        onConsumeCreateTrigger()
    }

    val displayedCards = if (showArchived) {
        state.snapshot.cards.filter { it.isArchived }
    } else {
        state.snapshot.activeCards
    }
    val editingCard = editingCardId?.let { id -> state.snapshot.cards.firstOrNull { it.id == id } }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_cards"),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 88.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "filter_row") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = !showArchived,
                        onClick = { showArchived = false },
                        label = { Text(if (isZh) "在用 (${state.snapshot.activeCards.size})" else "Active (${state.snapshot.activeCards.size})") },
                    )
                    val archivedCount = state.snapshot.cards.count { it.isArchived }
                    FilterChip(
                        selected = showArchived,
                        onClick = { showArchived = true },
                        label = { Text(if (isZh) "已归档 ($archivedCount)" else "Archived ($archivedCount)") },
                    )
                }
            }

            if (displayedCards.isEmpty()) {
                item(key = "empty_cards") {
                    EmptyPlaceholder(
                        icon = Icons.Rounded.CreditCard,
                        title = if (showArchived) {
                            if (isZh) "暂无已归档卡片" else "No archived cards"
                        } else {
                            if (isZh) "尚未添加信用卡" else "No credit cards"
                        },
                        subtitle = if (showArchived) {
                            if (isZh) "归档后的卡片将保留历史账单与流水，但不参与免息期推荐。" else "Archived cards preserve history while staying out of daily advice."
                        } else {
                            if (isZh) "点击右下角按钮添加卡片，支持自定义账单日、还款日与年费达标条件。" else "Tap + to add a card with cycle dates, reminders, and annual-fee waiver rules."
                        },
                        actionLabel = if (!showArchived) {
                            if (isZh) "新增信用卡" else "Add Card"
                        } else null,
                        onAction = if (!showArchived) {
                            { editingCardId = null; editorVisible = true }
                        } else null,
                    )
                }
            } else {
                items(displayedCards, key = { it.id }) { card ->
                    val bal = state.balancesByCard[card.id]
                    val cyc = state.cyclesByCard[card.id]
                    val fee = state.annualFeeByCard[card.id]

                    SectionCard {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(
                                modifier = Modifier
                                    .width(5.dp)
                                    .height(40.dp)
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(parseAccentColor(card.accentColor)),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = buildCardDisplayTitle(card, masked),
                                    style = MaterialTheme.typography.titleMedium,
                                    color = colors.inkPrimary,
                                )
                                val subtitleParts = buildList {
                                    if (card.issuer.isNotBlank()) add(card.issuer)
                                    add(
                                        if (card.repayMode == RepayMode.AUTO_DEBIT) {
                                            if (isZh) "自动扣款" else "Auto-debit"
                                        } else {
                                            if (isZh) "手动还款" else "Manual repay"
                                        },
                                    )
                                }
                                Text(
                                    text = subtitleParts.joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                            IconButton(onClick = { editingCardId = card.id; editorVisible = true }) {
                                Icon(
                                    Icons.Rounded.Edit,
                                    contentDescription = if (isZh) "编辑" else "Edit",
                                    tint = colors.inkSecondary,
                                )
                            }
                            IconButton(onClick = { onArchiveCard(card.id, !card.isArchived) }) {
                                Icon(
                                    imageVector = if (card.isArchived) Icons.Rounded.Unarchive else Icons.Rounded.Archive,
                                    contentDescription = if (card.isArchived) {
                                        if (isZh) "取消归档" else "Unarchive"
                                    } else {
                                        if (isZh) "归档" else "Archive"
                                    },
                                    tint = colors.inkSecondary,
                                )
                            }
                            IconButton(onClick = { confirmDeleteCardId = card.id }) {
                                Icon(
                                    Icons.Rounded.DeleteOutline,
                                    contentDescription = if (isZh) "删除" else "Delete",
                                    tint = colors.danger,
                                )
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column {
                                Text(
                                    if (isZh) "已用 / 额度" else "Used / Limit",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkSecondary,
                                )
                                Text(
                                    "${PrivacyFormatters.amount(bal?.effectiveUsedMinor ?: 0L, card.currency, masked)} / ${PrivacyFormatters.amount(card.creditLimitMinor, card.currency, masked)}",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    if (isZh) "账单日 / 还款日" else "Bill / Due Day",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkSecondary,
                                )
                                Text(
                                    if (isZh) "${card.billingDay}日 / ${card.dueDay}日" else "Day ${card.billingDay} / ${card.dueDay}",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.accentText,
                                )
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        UtilizationBar(bps = bal?.utilizationBps ?: 0L, masked = masked)

                        if (cyc != null) {
                            Spacer(Modifier.height(8.dp))
                            Text(
                                text = if (isZh) {
                                    "下个账单日 ${cyc.nextStatementDate} · 下个还款日 ${cyc.upcomingDueDate}（剩余 ${cyc.daysUntilDue} 天）"
                                } else {
                                    "Next statement ${cyc.nextStatementDate} · Next due ${cyc.upcomingDueDate} (${cyc.daysUntilDue}d left)"
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }

                        // Annual fee progress
                        if (fee != null && card.annualFeeMode != AnnualFeeMode.NONE) {
                            Spacer(Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = if (isZh) "年费进度" else "Annual Fee Waiver",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.inkSecondary,
                                )
                                val badgeText = when {
                                    fee.waived -> if (isZh) "已达标 / 免年费" else "Waived"
                                    card.annualFeeMode == AnnualFeeMode.SWIPE_COUNT ->
                                        if (isZh) "${PrivacyFormatters.count(fee.current, masked)} / ${PrivacyFormatters.count(fee.target, masked)} 笔"
                                        else "${PrivacyFormatters.count(fee.current, masked)} / ${PrivacyFormatters.count(fee.target, masked)} swipes"
                                    card.annualFeeMode == AnnualFeeMode.SPEND_AMOUNT ->
                                        "${PrivacyFormatters.amount(fee.current, card.currency, masked)} / ${PrivacyFormatters.amount(fee.target, card.currency, masked)}"
                                    else -> PrivacyFormatters.amount(card.annualFeeMinor, card.currency, masked)
                                }
                                StatusPill(
                                    text = badgeText,
                                    color = if (fee.waived) colors.success else colors.accentText,
                                    background = if (fee.waived) colors.successSoft else colors.accentSoft,
                                )
                            }
                        }

                        if (card.memo.isNotBlank()) {
                            Spacer(Modifier.height(8.dp))
                            Text(
                                text = PrivacyFormatters.text(card.memo, masked),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                }
            }
        }

        FloatingActionButton(
            onClick = { editingCardId = null; editorVisible = true },
            containerColor = colors.accent,
            contentColor = colors.onAccent,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(16.dp)
                .testTag("fab_add_card"),
        ) {
            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "新增卡片" else "Add Card")
        }
    }

    CardEditorDialog(
        visible = editorVisible,
        initial = editingCard,
        isZh = isZh,
        privacyMasked = masked,
        onDismiss = { editorVisible = false },
        onSave = {
            onSaveCard(it)
            editorVisible = false
        },
    )

    GuardedDialog(
        visible = confirmDeleteCardId != null,
        onDismissRequest = { confirmDeleteCardId = null },
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
            shape = RoundedCornerShape(20.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(modifier = Modifier.padding(20.dp)) {
                Text(
                    if (isZh) "确认删除卡片？" else "Delete this card?",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.inkPrimary,
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    if (isZh) "删除后将一并清除该卡下的流水、账单与分期记录，且在同步后也会移除。" else "This permanently deletes the card and its transactions, statements, and installments across synced devices.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkSecondary,
                )
                Spacer(Modifier.height(16.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = { confirmDeleteCardId = null }) {
                        Text(if (isZh) "取消" else "Cancel")
                    }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            confirmDeleteCardId?.let(onDeleteCard)
                            confirmDeleteCardId = null
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.danger),
                    ) {
                        Text(if (isZh) "删除" else "Delete")
                    }
                }
            }
        }
    }
}

@Composable
private fun CardEditorDialog(
    visible: Boolean,
    initial: CreditCard?,
    isZh: Boolean,
    privacyMasked: Boolean,
    onDismiss: () -> Unit,
    onSave: (CreditCard) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    var name by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.name.orEmpty()) }
    var issuer by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.issuer.orEmpty()) }
    var last4 by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.last4.orEmpty()) }
    var currency by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.currency ?: "CNY") }
    var limitText by rememberSaveable(visible, initial?.id) {
        mutableStateOf(if (initial != null && initial.creditLimitMinor > 0) Money.toPlain(initial.creditLimitMinor, initial.currency) else "")
    }
    var billingDayText by rememberSaveable(visible, initial?.id) { mutableStateOf((initial?.billingDay ?: 5).toString()) }
    var dueDayText by rememberSaveable(visible, initial?.id) { mutableStateOf((initial?.dueDay ?: 25).toString()) }
    var repayMode by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.repayMode ?: RepayMode.MANUAL) }
    var reminderEnabled by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.isReminderEnabled ?: true) }
    var remindDaysText by rememberSaveable(visible, initial?.id) {
        mutableStateOf((initial?.remindDays() ?: listOf(3, 1, 0)).joinToString(","))
    }
    var feeMode by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.annualFeeMode ?: AnnualFeeMode.NONE) }
    var feeAmountText by rememberSaveable(visible, initial?.id) {
        mutableStateOf(if (initial != null && initial.annualFeeMinor > 0) Money.toPlain(initial.annualFeeMinor, initial.currency) else "")
    }
    var feeTargetCountText by rememberSaveable(visible, initial?.id) {
        mutableStateOf(if (initial != null && initial.annualFeeTargetCount > 0) initial.annualFeeTargetCount.toString() else "6")
    }
    var feeTargetAmountText by rememberSaveable(visible, initial?.id) {
        mutableStateOf(if (initial != null && initial.annualFeeTargetMinor > 0) Money.toPlain(initial.annualFeeTargetMinor, initial.currency) else "")
    }
    var feeManualSwipesText by rememberSaveable(visible, initial?.id) {
        mutableStateOf((initial?.annualFeeManualSwipes ?: 0L).toString())
    }
    var feeCycleStart by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.annualFeeCycleStart.orEmpty()) }
    var feeWaived by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.annualFeeWaived == 1) }
    var accentColor by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.accentColor ?: "#D6B872") }
    var memo by rememberSaveable(visible, initial?.id) { mutableStateOf(initial?.memo.orEmpty()) }
    var errorMsg by rememberSaveable(visible, initial?.id) { mutableStateOf<String?>(null) }

    GuardedDialog(visible = visible, onDismissRequest = onDismiss) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            shape = RoundedCornerShape(22.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = if (initial == null) {
                        if (isZh) "新增信用卡" else "Add Credit Card"
                    } else {
                        if (isZh) "编辑信用卡" else "Edit Credit Card"
                    },
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.inkPrimary,
                )

                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(if (isZh) "卡片名称 *" else "Card Name *") },
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth().testTag("input_card_name"),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = issuer,
                        onValueChange = { issuer = it },
                        label = { Text(if (isZh) "发卡行" else "Issuer") },
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                    PrivacyAwareTextField(
                        value = last4,
                        onValueChange = { last4 = it.filter(Char::isDigit).take(4) },
                        label = if (isZh) "后四位" else "Last 4",
                        privacyMasked = privacyMasked,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.width(110.dp),
                    )
                }

                // Currency picker
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    Money.SUPPORTED_CURRENCIES.forEach { cur ->
                        FilterChip(
                            selected = currency == cur,
                            onClick = { currency = cur },
                            label = { Text(cur) },
                        )
                    }
                }

                PrivacyAwareTextField(
                    value = limitText,
                    onValueChange = { limitText = it },
                    label = if (isZh) "信用额度 ($currency)" else "Credit Limit ($currency)",
                    privacyMasked = privacyMasked,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth().testTag("input_card_limit"),
                )

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = billingDayText,
                        onValueChange = { billingDayText = it.filter(Char::isDigit).take(2) },
                        label = { Text(if (isZh) "账单日 (1-31)" else "Bill Day (1-31)") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        colors = cardStepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = dueDayText,
                        onValueChange = { dueDayText = it.filter(Char::isDigit).take(2) },
                        label = { Text(if (isZh) "还款日 (1-31)" else "Due Day (1-31)") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        colors = cardStepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                }

                // Repay mode
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = repayMode == RepayMode.MANUAL,
                        onClick = { repayMode = RepayMode.MANUAL },
                        label = { Text(if (isZh) "手动还款" else "Manual") },
                    )
                    FilterChip(
                        selected = repayMode == RepayMode.AUTO_DEBIT,
                        onClick = { repayMode = RepayMode.AUTO_DEBIT },
                        label = { Text(if (isZh) "自动扣款" else "Auto-debit") },
                    )
                }

                // Reminder settings
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(if (isZh) "开启还款与账单提醒" else "Enable card reminders", color = colors.inkPrimary)
                    Switch(checked = reminderEnabled, onCheckedChange = { reminderEnabled = it })
                }
                if (reminderEnabled) {
                    OutlinedTextField(
                        value = remindDaysText,
                        onValueChange = { remindDaysText = it },
                        label = { Text(if (isZh) "提前提醒天数（逗号分隔，如 3,1,0）" else "Remind days before due (e.g. 3,1,0)") },
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                // Annual fee waiver mode
                Text(
                    if (isZh) "年费与免年费规则" else "Annual Fee Policy",
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkPrimary,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    listOf(
                        AnnualFeeMode.NONE to (if (isZh) "无年费" else "None"),
                        AnnualFeeMode.SWIPE_COUNT to (if (isZh) "按刷卡笔数" else "By Swipes"),
                        AnnualFeeMode.SPEND_AMOUNT to (if (isZh) "按消费金额" else "By Spend"),
                        AnnualFeeMode.FIXED to (if (isZh) "刚性年费" else "Fixed"),
                    ).forEach { (mode, label) ->
                        FilterChip(
                            selected = feeMode == mode,
                            onClick = { feeMode = mode },
                            label = { Text(label) },
                        )
                    }
                }
                if (feeMode != AnnualFeeMode.NONE) {
                    PrivacyAwareTextField(
                        value = feeAmountText,
                        onValueChange = { feeAmountText = it },
                        label = if (isZh) "年费金额 ($currency)" else "Annual Fee ($currency)",
                        privacyMasked = privacyMasked,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (feeMode == AnnualFeeMode.SWIPE_COUNT) {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedTextField(
                                value = feeTargetCountText,
                                onValueChange = { feeTargetCountText = it.filter(Char::isDigit).take(4) },
                                label = { Text(if (isZh) "免年费目标笔数" else "Target Swipes") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                colors = cardStepFieldColors(),
                                modifier = Modifier.weight(1f),
                            )
                            OutlinedTextField(
                                value = feeManualSwipesText,
                                onValueChange = { feeManualSwipesText = it.filter(Char::isDigit).take(4) },
                                label = { Text(if (isZh) "已计入历史笔数" else "Manual Swipes") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                colors = cardStepFieldColors(),
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                    if (feeMode == AnnualFeeMode.SPEND_AMOUNT) {
                        PrivacyAwareTextField(
                            value = feeTargetAmountText,
                            onValueChange = { feeTargetAmountText = it },
                            label = if (isZh) "免年费目标金额 ($currency)" else "Target Spend ($currency)",
                            privacyMasked = privacyMasked,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    OutlinedTextField(
                        value = feeCycleStart,
                        onValueChange = { feeCycleStart = it },
                        label = { Text(if (isZh) "年费周期起算日 (YYYY-MM-DD，可空)" else "Cycle start (YYYY-MM-DD, optional)") },
                        singleLine = true,
                        colors = cardStepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(if (isZh) "本周期已手动标记免年费" else "Mark waived this cycle", color = colors.inkPrimary)
                        Switch(checked = feeWaived, onCheckedChange = { feeWaived = it })
                    }
                }

                // Accent swatch picker
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CARD_ACCENT_SWATCHES.forEach { hex ->
                        val selected = accentColor.equals(hex, ignoreCase = true)
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .background(parseAccentColor(hex))
                                .then(
                                    if (selected) Modifier.border(2.5.dp, colors.inkPrimary, CircleShape)
                                    else Modifier,
                                )
                                .clickable { accentColor = hex },
                        )
                    }
                }

                PrivacyAwareTextField(
                    value = memo,
                    onValueChange = { memo = it },
                    label = if (isZh) "备注（隐私模式下自动隐藏）" else "Memo (hidden in Privacy Mode)",
                    privacyMasked = privacyMasked,
                    modifier = Modifier.fillMaxWidth(),
                )

                errorMsg?.let { err ->
                    Text(err, style = MaterialTheme.typography.bodySmall, color = colors.danger)
                }

                Spacer(Modifier.height(4.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = onDismiss) {
                        Text(if (isZh) "取消" else "Cancel")
                    }
                    Spacer(Modifier.width(10.dp))
                    Button(
                        onClick = {
                            val trimmedName = name.trim()
                            val bDay = billingDayText.toIntOrNull()
                            val dDay = dueDayText.toIntOrNull()
                            if (trimmedName.isEmpty()) {
                                errorMsg = if (isZh) "请输入卡片名称" else "Card name is required"
                                return@Button
                            }
                            if (bDay == null || bDay !in 1..31 || dDay == null || dDay !in 1..31) {
                                errorMsg = if (isZh) "账单日与还款日需在 1–31 之间" else "Billing and due day must be 1–31"
                                return@Button
                            }
                            val limitMinor = if (limitText.isBlank()) 0L else runCatching {
                                Money.parseMinor(limitText, currency)
                            }.getOrElse {
                                errorMsg = if (isZh) "额度格式不正确" else "Invalid credit limit"
                                return@Button
                            }
                            val feeMinor = if (feeAmountText.isBlank()) 0L else runCatching {
                                Money.parseMinor(feeAmountText, currency)
                            }.getOrElse {
                                errorMsg = if (isZh) "年费金额格式不正确" else "Invalid annual fee amount"
                                return@Button
                            }
                            val feeTargetMinor = if (feeTargetAmountText.isBlank()) 0L else runCatching {
                                Money.parseMinor(feeTargetAmountText, currency)
                            }.getOrElse {
                                errorMsg = if (isZh) "目标金额格式不正确" else "Invalid target spend amount"
                                return@Button
                            }
                            val remindList = remindDaysText.split(',', '，', ' ')
                                .mapNotNull { it.trim().toIntOrNull() }
                                .filter { it in 0..31 }
                            val now = CardTime.nowIso()
                            val card = CreditCard(
                                id = initial?.id ?: CardTime.newId(),
                                name = trimmedName,
                                issuer = issuer.trim(),
                                last4 = last4.trim(),
                                currency = currency,
                                creditLimitMinor = limitMinor,
                                billingDay = bDay,
                                dueDay = dDay,
                                repayMode = repayMode,
                                remindDaysJson = CreditCard.encodeRemindDays(remindList.ifEmpty { listOf(3, 1, 0) }),
                                reminderEnabled = if (reminderEnabled) 1 else 0,
                                annualFeeMode = feeMode,
                                annualFeeMinor = feeMinor,
                                annualFeeTargetCount = feeTargetCountText.toLongOrNull() ?: 0L,
                                annualFeeTargetMinor = feeTargetMinor,
                                annualFeeCycleStart = feeCycleStart.trim(),
                                annualFeeManualSwipes = feeManualSwipesText.toLongOrNull() ?: 0L,
                                annualFeeWaived = if (feeWaived) 1 else 0,
                                accentColor = accentColor,
                                memo = memo.trim(),
                                sortOrder = initial?.sortOrder ?: 0L,
                                archivedAt = initial?.archivedAt,
                                createdAt = initial?.createdAt ?: now,
                                updatedAt = now,
                            )
                            errorMsg = null
                            onSave(card)
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                        modifier = Modifier.testTag("btn_save_card"),
                    ) {
                        Text(if (isZh) "保存" else "Save")
                    }
                }
            }
        }
    }
}
