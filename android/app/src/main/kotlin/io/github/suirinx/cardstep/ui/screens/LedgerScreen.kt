package io.github.suirinx.cardstep.ui.screens

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Payments
import androidx.compose.material.icons.automirrored.rounded.ReceiptLong
import androidx.compose.material.icons.automirrored.rounded.Undo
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
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.StatementStatus
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.domain.CardCycleEngine
import io.github.suirinx.cardstep.domain.CardLedgerEngine
import io.github.suirinx.cardstep.domain.CardTime
import io.github.suirinx.cardstep.domain.Money
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import io.github.suirinx.cardstep.ui.components.EmptyPlaceholder
import io.github.suirinx.cardstep.ui.components.GuardedDialog
import io.github.suirinx.cardstep.ui.components.PrivacyAwareTextField
import io.github.suirinx.cardstep.ui.components.SectionCard
import io.github.suirinx.cardstep.ui.components.StatusPill
import io.github.suirinx.cardstep.ui.components.cardStepFieldColors
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.viewmodel.CardStepUiState
import java.time.LocalDate
import java.time.YearMonth

@Composable
fun LedgerScreen(
    state: CardStepUiState,
    quickTxTypeTrigger: String?,
    onConsumeQuickTrigger: () -> Unit,
    onRecordTransaction: (CardTransaction) -> Unit,
    onReverseTransaction: (String) -> Unit,
    onSaveStatement: (CardStatement) -> Unit,
    onDeleteStatement: (String) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN
    val masked = state.prefs.privacyMasked

    var subTab by rememberSaveable { mutableIntStateOf(0) } // 0=Tx, 1=Statements, 2=Monthly
    var selectedCardId by rememberSaveable { mutableStateOf<String?>(null) }
    var searchQuery by rememberSaveable { mutableStateOf("") }

    var showTxDialog by rememberSaveable { mutableStateOf(false) }
    var presetTxType by rememberSaveable { mutableStateOf(TxType.SPEND) }
    var presetStatementId by rememberSaveable { mutableStateOf<String?>(null) }
    var presetCardId by rememberSaveable { mutableStateOf<String?>(null) }
    var showStmtDialog by rememberSaveable { mutableStateOf(false) }

    if (quickTxTypeTrigger != null) {
        presetTxType = quickTxTypeTrigger
        presetStatementId = null
        presetCardId = state.snapshot.activeCards.firstOrNull()?.id
        showTxDialog = true
        onConsumeQuickTrigger()
    }

    val cardsById = state.snapshot.cards.associateBy { it.id }
    val reversedOriginalIds = state.snapshot.transactions.mapNotNull { it.reversesTxId }.toSet()

    val filteredTx = state.snapshot.transactions.filter { tx ->
        (selectedCardId == null || tx.cardId == selectedCardId) &&
            (searchQuery.isBlank() ||
                tx.merchant.contains(searchQuery, ignoreCase = true) ||
                tx.note.contains(searchQuery, ignoreCase = true) ||
                tx.category.contains(searchQuery, ignoreCase = true))
    }
    val filteredStatements = state.snapshot.statements.filter { st ->
        selectedCardId == null || st.cardId == selectedCardId
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_ledger"),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 88.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "subtabs") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = subTab == 0,
                        onClick = { subTab = 0 },
                        label = { Text(if (isZh) "流水" else "Transactions") },
                    )
                    FilterChip(
                        selected = subTab == 1,
                        onClick = { subTab = 1 },
                        label = { Text(if (isZh) "账单" else "Statements") },
                    )
                    FilterChip(
                        selected = subTab == 2,
                        onClick = { subTab = 2 },
                        label = { Text(if (isZh) "月度" else "Monthly") },
                    )
                }
            }

            if (state.snapshot.cards.isNotEmpty()) {
                item(key = "card_filter") {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                    ) {
                        FilterChip(
                            selected = selectedCardId == null,
                            onClick = { selectedCardId = null },
                            label = { Text(if (isZh) "全部卡片" else "All Cards") },
                        )
                        state.snapshot.cards.forEach { card ->
                            FilterChip(
                                selected = selectedCardId == card.id,
                                onClick = { selectedCardId = card.id },
                                label = { Text(card.name) },
                            )
                        }
                    }
                }
            }

            when (subTab) {
                0 -> {
                    item(key = "search_bar") {
                        PrivacyAwareTextField(
                            value = searchQuery,
                            onValueChange = { searchQuery = it },
                            label = if (isZh) "搜索商户 / 分类 / 备注" else "Search merchant / category / note",
                            privacyMasked = masked,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (filteredTx.isEmpty()) {
                        item(key = "empty_tx") {
                            EmptyPlaceholder(
                                icon = Icons.AutoMirrored.Rounded.ReceiptLong,
                                title = if (isZh) "暂无流水记录" else "No transactions yet",
                                subtitle = if (isZh) "记录刷卡消费、退款或还款后，将自动计算已用额度与年费达标进度。" else "Record spends, refunds, or repayments to track balances and fee waiver progress.",
                                actionLabel = if (state.snapshot.activeCards.isNotEmpty()) {
                                    if (isZh) "记一笔" else "Record Transaction"
                                } else null,
                                onAction = if (state.snapshot.activeCards.isNotEmpty()) {
                                    {
                                        presetTxType = TxType.SPEND
                                        presetStatementId = null
                                        presetCardId = selectedCardId ?: state.snapshot.activeCards.firstOrNull()?.id
                                        showTxDialog = true
                                    }
                                } else null,
                            )
                        }
                    } else {
                        items(filteredTx, key = { it.id }) { tx ->
                            val card = cardsById[tx.cardId]
                            val isReversal = tx.reversesTxId != null
                            val isReversed = tx.id in reversedOriginalIds
                            val isCredit = tx.txType in TxType.CREDITS
                            SectionCard(contentPadding = 14.dp) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            StatusPill(
                                                text = txTypeLabel(tx.txType, isZh),
                                                color = if (isCredit) colors.success else colors.accentText,
                                                background = if (isCredit) colors.successSoft else colors.accentSoft,
                                            )
                                            if (isReversal || isReversed) {
                                                StatusPill(
                                                    text = if (isReversal) {
                                                        if (isZh) "冲正记录" else "Reversal"
                                                    } else {
                                                        if (isZh) "已冲正" else "Reversed"
                                                    },
                                                    color = colors.inkMuted,
                                                    background = colors.surfaceElevated,
                                                )
                                            }
                                        }
                                        Spacer(Modifier.height(6.dp))
                                        Text(
                                            text = buildString {
                                                append(card?.name ?: "")
                                                val m = PrivacyFormatters.text(tx.merchant, masked)
                                                if (m.isNotEmpty()) append(" · ").append(m)
                                            },
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                        )
                                        Text(
                                            text = buildString {
                                                append(tx.txDate)
                                                val n = PrivacyFormatters.text(tx.note, masked)
                                                if (n.isNotEmpty()) append(" · ").append(n)
                                            },
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkSecondary,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            text = PrivacyFormatters.signedAmount(tx.amountMinor, tx.currency, isCredit, masked),
                                            style = MaterialTheme.typography.titleSmall,
                                            color = when {
                                                isReversal || isReversed -> colors.inkMuted
                                                isCredit -> colors.success
                                                else -> colors.inkPrimary
                                            },
                                        )
                                        if (!isReversal && !isReversed) {
                                            TextButton(
                                                onClick = { onReverseTransaction(tx.id) },
                                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                                            ) {
                                                Icon(Icons.AutoMirrored.Rounded.Undo, contentDescription = null, modifier = Modifier.size(15.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text(if (isZh) "冲正" else "Reverse", style = MaterialTheme.typography.labelSmall)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                1 -> {
                    item(key = "add_stmt_btn") {
                        OutlinedButton(
                            onClick = { showStmtDialog = true },
                            enabled = state.snapshot.activeCards.isNotEmpty(),
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(14.dp),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (isZh) "录入本期账单" else "Record Statement")
                        }
                    }
                    if (filteredStatements.isEmpty()) {
                        item(key = "empty_stmt") {
                            EmptyPlaceholder(
                                icon = Icons.Rounded.Payments,
                                title = if (isZh) "暂无账单快照" else "No statements recorded",
                                subtitle = if (isZh) "录入出账金额后，可一键记录还款并启用超额还款防呆保护。" else "Record closed statements to track repayments with overpayment protection.",
                            )
                        }
                    } else {
                        items(filteredStatements, key = { it.id }) { stmt ->
                            val card = cardsById[stmt.cardId]
                            val currency = card?.currency ?: "CNY"
                            SectionCard(contentPadding = 14.dp) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "${card?.name.orEmpty()} · ${stmt.cycleMonth}",
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                        )
                                        Text(
                                            text = if (isZh) {
                                                "账单日 ${stmt.statementDate} · 还款日 ${stmt.dueDate}"
                                            } else {
                                                "Bill ${stmt.statementDate} · Due ${stmt.dueDate}"
                                            },
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkSecondary,
                                        )
                                    }
                                    val (stColor, stSoft) = when (stmt.status) {
                                        StatementStatus.PAID -> colors.success to colors.successSoft
                                        StatementStatus.OVERDUE -> colors.danger to colors.dangerSoft
                                        StatementStatus.PARTIAL -> colors.warning to colors.warningSoft
                                        else -> colors.accentText to colors.accentSoft
                                    }
                                    StatusPill(statementStatusLabel(stmt.status, isZh), stColor, stSoft)
                                }
                                Spacer(Modifier.height(10.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column {
                                        Text(if (isZh) "账单总额" else "Total", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                        Text(PrivacyFormatters.amount(stmt.statementTotalMinor, currency, masked), style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                    }
                                    Column {
                                        Text(if (isZh) "已还" else "Paid", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                        Text(PrivacyFormatters.amount(stmt.paidMinor, currency, masked), style = MaterialTheme.typography.titleSmall, color = colors.success)
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(if (isZh) "待还" else "Remaining", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                        Text(PrivacyFormatters.amount(stmt.remainingMinor, currency, masked), style = MaterialTheme.typography.titleSmall, color = colors.accentText)
                                    }
                                }
                                Spacer(Modifier.height(8.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    IconButton(onClick = { onDeleteStatement(stmt.id) }) {
                                        Icon(
                                            Icons.Rounded.DeleteOutline,
                                            contentDescription = if (isZh) "删除账单" else "Delete statement",
                                            tint = colors.danger,
                                        )
                                    }
                                    if (stmt.remainingMinor > 0) {
                                        Spacer(Modifier.width(8.dp))
                                        Button(
                                            onClick = {
                                                presetTxType = TxType.REPAYMENT
                                                presetStatementId = stmt.id
                                                presetCardId = stmt.cardId
                                                showTxDialog = true
                                            },
                                            shape = RoundedCornerShape(10.dp),
                                            colors = ButtonDefaults.buttonColors(
                                                containerColor = colors.accent,
                                                contentColor = colors.onAccent,
                                            ),
                                        ) {
                                            Text(if (isZh) "还此账单" else "Repay")
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                else -> {
                    val monthly = CardLedgerEngine.monthlySpend(state.snapshot.transactions, selectedCardId)
                    if (monthly.isEmpty()) {
                        item(key = "empty_monthly") {
                            EmptyPlaceholder(
                                icon = Icons.AutoMirrored.Rounded.ReceiptLong,
                                title = if (isZh) "暂无月度统计" else "No monthly data yet",
                                subtitle = if (isZh) "记录消费或退款流水后，这里将按月汇总消费笔数与金额。" else "Monthly spend and refund summaries appear once you record transactions.",
                            )
                        }
                    } else {
                        items(monthly, key = { "${it.month}_${it.currency}" }) { row ->
                            SectionCard(contentPadding = 14.dp) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Text(row.month, style = MaterialTheme.typography.titleMedium, color = colors.inkPrimary)
                                            StatusPill(row.currency, colors.accentText, colors.accentSoft)
                                        }
                                        Text(
                                            if (isZh) "消费 ${PrivacyFormatters.count(row.count.toLong(), masked)} 笔" else "${PrivacyFormatters.count(row.count.toLong(), masked)} spends",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkSecondary,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            PrivacyFormatters.amount(row.spendMinor, row.currency, masked),
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                        )
                                        if (row.refundMinor > 0) {
                                            Text(
                                                (if (isZh) "退款 " else "Refund ") + PrivacyFormatters.amount(row.refundMinor, row.currency, masked),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.success,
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

        if (state.snapshot.activeCards.isNotEmpty()) {
            FloatingActionButton(
                onClick = {
                    if (subTab == 1) {
                        showStmtDialog = true
                    } else {
                        presetTxType = TxType.SPEND
                        presetStatementId = null
                        presetCardId = selectedCardId ?: state.snapshot.activeCards.firstOrNull()?.id
                        showTxDialog = true
                    }
                },
                containerColor = colors.accent,
                contentColor = colors.onAccent,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(16.dp)
                    .testTag("fab_record_ledger"),
            ) {
                Icon(Icons.Rounded.Add, contentDescription = if (isZh) "记账" else "Record")
            }
        }
    }

    RecordTransactionDialog(
        visible = showTxDialog,
        cards = state.snapshot.activeCards,
        statements = state.snapshot.statements,
        initialCardId = presetCardId,
        initialType = presetTxType,
        initialStatementId = presetStatementId,
        isZh = isZh,
        privacyMasked = masked,
        onDismiss = { showTxDialog = false },
        onSubmit = {
            onRecordTransaction(it)
            showTxDialog = false
        },
    )

    RecordStatementDialog(
        visible = showStmtDialog,
        cards = state.snapshot.activeCards,
        initialCardId = selectedCardId ?: state.snapshot.activeCards.firstOrNull()?.id,
        isZh = isZh,
        privacyMasked = masked,
        onDismiss = { showStmtDialog = false },
        onSubmit = {
            onSaveStatement(it)
            showStmtDialog = false
        },
    )
}

@Composable
private fun RecordTransactionDialog(
    visible: Boolean,
    cards: List<CreditCard>,
    statements: List<CardStatement>,
    initialCardId: String?,
    initialType: String,
    initialStatementId: String?,
    isZh: Boolean,
    privacyMasked: Boolean,
    onDismiss: () -> Unit,
    onSubmit: (CardTransaction) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    var cardId by rememberSaveable(visible, initialCardId) { mutableStateOf(initialCardId ?: cards.firstOrNull()?.id.orEmpty()) }
    var txType by rememberSaveable(visible, initialType) { mutableStateOf(initialType) }
    var statementId by rememberSaveable(visible, initialStatementId) { mutableStateOf(initialStatementId) }
    var amountText by rememberSaveable(visible, initialStatementId) {
        val linked = statements.firstOrNull { it.id == initialStatementId }
        val card = cards.firstOrNull { it.id == (linked?.cardId ?: initialCardId) }
        mutableStateOf(
            if (linked != null && card != null && linked.remainingMinor > 0) Money.toPlain(linked.remainingMinor, card.currency)
            else "",
        )
    }
    var txDate by rememberSaveable(visible) { mutableStateOf(LocalDate.now().toString()) }
    var merchant by rememberSaveable(visible) { mutableStateOf("") }
    var note by rememberSaveable(visible) { mutableStateOf("") }
    var errorMsg by rememberSaveable(visible) { mutableStateOf<String?>(null) }

    val selectedCard = cards.firstOrNull { it.id == cardId } ?: cards.firstOrNull()
    val openStatements = statements.filter { it.cardId == selectedCard?.id && it.remainingMinor > 0 }

    GuardedDialog(visible = visible, onDismissRequest = onDismiss) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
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
                    if (isZh) "记录流水" else "Record Transaction",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.inkPrimary,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    cards.forEach { card ->
                        FilterChip(
                            selected = card.id == selectedCard?.id,
                            onClick = { cardId = card.id; statementId = null },
                            label = { Text(card.name) },
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    TxType.ALL.forEach { t ->
                        FilterChip(
                            selected = txType == t,
                            onClick = { txType = t; if (t != TxType.REPAYMENT) statementId = null },
                            label = { Text(txTypeLabel(t, isZh)) },
                        )
                    }
                }
                if (txType == TxType.REPAYMENT && openStatements.isNotEmpty()) {
                    Text(
                        if (isZh) "关联待还账单（可选，自动校验防超还）" else "Link open statement (optional, overpayment guarded)",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkSecondary,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                    ) {
                        FilterChip(
                            selected = statementId == null,
                            onClick = { statementId = null },
                            label = { Text(if (isZh) "不关联" else "Unlinked") },
                        )
                        openStatements.forEach { st ->
                            FilterChip(
                                selected = statementId == st.id,
                                onClick = {
                                    statementId = st.id
                                    if (selectedCard != null) {
                                        amountText = Money.toPlain(st.remainingMinor, selectedCard.currency)
                                    }
                                },
                                label = { Text(st.cycleMonth) },
                            )
                        }
                    }
                }
                PrivacyAwareTextField(
                    value = amountText,
                    onValueChange = { amountText = it },
                    label = if (isZh) "金额 (${selectedCard?.currency ?: "CNY"}) *" else "Amount (${selectedCard?.currency ?: "CNY"}) *",
                    privacyMasked = privacyMasked,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth().testTag("input_tx_amount"),
                )
                OutlinedTextField(
                    value = txDate,
                    onValueChange = { txDate = it },
                    label = { Text(if (isZh) "日期 (YYYY-MM-DD)" else "Date (YYYY-MM-DD)") },
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                PrivacyAwareTextField(
                    value = merchant,
                    onValueChange = { merchant = it },
                    label = if (isZh) "商户" else "Merchant",
                    privacyMasked = privacyMasked,
                    modifier = Modifier.fillMaxWidth(),
                )
                PrivacyAwareTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = if (isZh) "备注" else "Note",
                    privacyMasked = privacyMasked,
                    modifier = Modifier.fillMaxWidth(),
                )
                errorMsg?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger) }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = onDismiss) { Text(if (isZh) "取消" else "Cancel") }
                    Spacer(Modifier.width(10.dp))
                    Button(
                        onClick = {
                            val card = selectedCard ?: return@Button
                            val parsedDate = CardTime.parseDate(txDate)
                            if (parsedDate == null) {
                                errorMsg = if (isZh) "日期格式需为 YYYY-MM-DD" else "Date must be YYYY-MM-DD"
                                return@Button
                            }
                            val minor = runCatching { Money.parseMinor(amountText, card.currency) }.getOrNull()
                            if (minor == null || minor <= 0L) {
                                errorMsg = if (isZh) "请输入大于 0 的有效金额" else "Enter a valid positive amount"
                                return@Button
                            }
                            val linkedStmt = statementId?.let { id -> statements.firstOrNull { it.id == id } }
                            if (txType == TxType.REPAYMENT && linkedStmt != null && minor > linkedStmt.remainingMinor) {
                                errorMsg = if (isZh) "还款金额不能大于该账单待还余额" else "Amount exceeds remaining statement balance"
                                return@Button
                            }
                            val now = CardTime.nowIso()
                            onSubmit(
                                CardTransaction(
                                    id = CardTime.newId(),
                                    cardId = card.id,
                                    txType = txType,
                                    txDate = parsedDate.toString(),
                                    amountMinor = minor,
                                    currency = card.currency,
                                    merchant = merchant.trim(),
                                    note = note.trim(),
                                    statementId = linkedStmt?.id,
                                    createdAt = now,
                                    updatedAt = now,
                                ),
                            )
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "确认记账" else "Save")
                    }
                }
            }
        }
    }
}

@Composable
private fun RecordStatementDialog(
    visible: Boolean,
    cards: List<CreditCard>,
    initialCardId: String?,
    isZh: Boolean,
    privacyMasked: Boolean,
    onDismiss: () -> Unit,
    onSubmit: (CardStatement) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    var cardId by rememberSaveable(visible, initialCardId) { mutableStateOf(initialCardId ?: cards.firstOrNull()?.id.orEmpty()) }
    var cycleMonth by rememberSaveable(visible) { mutableStateOf(CardTime.ym(YearMonth.now())) }
    var totalText by rememberSaveable(visible) { mutableStateOf("") }
    var minPayText by rememberSaveable(visible) { mutableStateOf("") }
    var note by rememberSaveable(visible) { mutableStateOf("") }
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
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(if (isZh) "录入账单" else "Record Statement", style = MaterialTheme.typography.titleLarge, color = colors.inkPrimary)
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    cards.forEach { card ->
                        FilterChip(
                            selected = card.id == selectedCard?.id,
                            onClick = { cardId = card.id },
                            label = { Text(card.name) },
                        )
                    }
                }
                OutlinedTextField(
                    value = cycleMonth,
                    onValueChange = { cycleMonth = it },
                    label = { Text(if (isZh) "账单月份 (YYYY-MM)" else "Cycle Month (YYYY-MM)") },
                    singleLine = true,
                    colors = cardStepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                PrivacyAwareTextField(
                    value = totalText,
                    onValueChange = { totalText = it },
                    label = if (isZh) "本期账单总额 *" else "Statement Total *",
                    privacyMasked = privacyMasked,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth(),
                )
                PrivacyAwareTextField(
                    value = minPayText,
                    onValueChange = { minPayText = it },
                    label = if (isZh) "最低还款额（可选）" else "Minimum Payment (optional)",
                    privacyMasked = privacyMasked,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth(),
                )
                PrivacyAwareTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = if (isZh) "备注" else "Note",
                    privacyMasked = privacyMasked,
                    modifier = Modifier.fillMaxWidth(),
                )
                errorMsg?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger) }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    OutlinedButton(onClick = onDismiss) { Text(if (isZh) "取消" else "Cancel") }
                    Spacer(Modifier.width(10.dp))
                    Button(
                        onClick = {
                            val card = selectedCard ?: return@Button
                            val ym = CardTime.parseYm(cycleMonth)
                            if (ym == null) {
                                errorMsg = if (isZh) "月份格式需为 YYYY-MM" else "Month must be YYYY-MM"
                                return@Button
                            }
                            val totalMinor = runCatching { Money.parseMinor(totalText, card.currency) }.getOrNull()
                            if (totalMinor == null) {
                                errorMsg = if (isZh) "请输入有效账单金额" else "Invalid statement total"
                                return@Button
                            }
                            val minMinor = if (minPayText.isBlank()) 0L else runCatching {
                                Money.parseMinor(minPayText, card.currency)
                            }.getOrElse {
                                errorMsg = if (isZh) "最低还款额格式不正确" else "Invalid minimum payment"
                                return@Button
                            }
                            val stmtDate = CardCycleEngine.statementDate(ym, card.billingDay)
                            val dueDate = CardCycleEngine.dueDateFor(ym, card.billingDay, card.dueDay)
                            val now = CardTime.nowIso()
                            onSubmit(
                                CardStatement(
                                    id = CardTime.newId(),
                                    cardId = card.id,
                                    cycleMonth = CardTime.ym(ym),
                                    statementDate = stmtDate.toString(),
                                    dueDate = dueDate.toString(),
                                    statementTotalMinor = totalMinor,
                                    minPaymentMinor = minMinor,
                                    paidMinor = 0L,
                                    status = StatementStatus.OPEN,
                                    note = note.trim(),
                                    createdAt = now,
                                    updatedAt = now,
                                ),
                            )
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "保存账单" else "Save")
                    }
                }
            }
        }
    }
}

internal fun txTypeLabel(txType: String, isZh: Boolean): String = when (txType) {
    TxType.SPEND -> if (isZh) "消费" else "Spend"
    TxType.REFUND -> if (isZh) "退款" else "Refund"
    TxType.FEE -> if (isZh) "费用" else "Fee"
    TxType.INTEREST -> if (isZh) "利息" else "Interest"
    TxType.REPAYMENT -> if (isZh) "还款" else "Repayment"
    TxType.STATEMENT_ADJUSTMENT -> if (isZh) "调账" else "Adjustment"
    else -> txType
}

internal fun statementStatusLabel(status: String, isZh: Boolean): String = when (status) {
    StatementStatus.PAID -> if (isZh) "已还清" else "Paid"
    StatementStatus.PARTIAL -> if (isZh) "部分已还" else "Partial"
    StatementStatus.OVERDUE -> if (isZh) "已逾期" else "Overdue"
    else -> if (isZh) "待还款" else "Open"
}
