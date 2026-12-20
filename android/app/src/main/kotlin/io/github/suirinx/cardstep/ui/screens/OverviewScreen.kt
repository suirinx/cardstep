package io.github.suirinx.cardstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AddCard
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Payments
import androidx.compose.material.icons.automirrored.rounded.ReceiptLong
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import io.github.suirinx.cardstep.notifications.ReminderKind
import io.github.suirinx.cardstep.ui.components.EmptyPlaceholder
import io.github.suirinx.cardstep.ui.components.SectionCard
import io.github.suirinx.cardstep.ui.components.StatusPill
import io.github.suirinx.cardstep.ui.components.UtilizationBar
import io.github.suirinx.cardstep.ui.components.parseAccentColor
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.viewmodel.CardStepUiState

@Composable
fun OverviewScreen(
    state: CardStepUiState,
    onAddCard: () -> Unit,
    onQuickSpend: () -> Unit,
    onQuickRepay: () -> Unit,
    onOpenCards: () -> Unit,
    onDismissReminders: (List<String>) -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val isZh = state.prefs.locale == AppLocale.ZH_CN
    val masked = state.prefs.privacyMasked
    val currencies = state.totalsByCurrency.keys.sorted()
    var selectedCurrency by rememberSaveable(currencies) {
        mutableStateOf(currencies.firstOrNull() ?: "CNY")
    }
    if (currencies.isNotEmpty() && selectedCurrency !in currencies) {
        selectedCurrency = currencies.first()
    }
    var expandGrace by rememberSaveable { mutableStateOf(false) }

    val cardsById = state.snapshot.cards.associateBy { it.id }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_overview"),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // 1. Dismissible Upcoming / Overdue Reminder Banner
        if (state.reminders.isNotEmpty()) {
            item(key = "due_banner") {
                val hasOverdue = state.reminders.any { it.kind == ReminderKind.DUE_OVERDUE }
                val tint = if (hasOverdue) colors.danger else colors.warning
                val soft = if (hasOverdue) colors.dangerSoft else colors.warningSoft
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = soft,
                    border = BorderStroke(1.dp, tint.copy(alpha = 0.45f)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("banner_due_reminders"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.NotificationsActive,
                            contentDescription = null,
                            tint = tint,
                            modifier = Modifier.size(22.dp),
                        )
                        Spacer(Modifier.width(10.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            val first = state.reminders.first()
                            val heading = when {
                                hasOverdue -> if (isZh) "有账单已逾期，请及时核对" else "Overdue repayment alert"
                                first.kind == ReminderKind.STATEMENT_DAY -> if (isZh) "今日账单日提醒" else "Statement closes today"
                                else -> if (isZh) "即将到期还款提醒" else "Upcoming repayment reminder"
                            }
                            Text(
                                text = heading,
                                style = MaterialTheme.typography.titleSmall,
                                color = tint,
                            )
                            val detail = if (masked) {
                                if (isZh) "共 ${state.reminders.size} 条待处理卡片提醒" else "${state.reminders.size} reminder(s) awaiting review"
                            } else {
                                state.reminders.take(2).joinToString(" · ") { item ->
                                    when (item.kind) {
                                        ReminderKind.DUE_OVERDUE ->
                                            if (isZh) "${item.cardName} 逾期 ${-item.daysDelta} 天" else "${item.cardName} overdue ${-item.daysDelta}d"
                                        ReminderKind.DUE_UPCOMING ->
                                            if (item.daysDelta == 0L) {
                                                if (isZh) "${item.cardName} 今日到期" else "${item.cardName} due today"
                                            } else {
                                                if (isZh) "${item.cardName} 还有 ${item.daysDelta} 天到期" else "${item.cardName} due in ${item.daysDelta}d"
                                            }
                                        ReminderKind.STATEMENT_DAY ->
                                            if (isZh) "${item.cardName} 今日出账单" else "${item.cardName} statement today"
                                    }
                                }
                            }
                            Text(
                                text = detail,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                            )
                        }
                        IconButton(
                            onClick = { onDismissReminders(state.reminders.map { it.dedupeKey }) },
                            modifier = Modifier.testTag("btn_dismiss_due_banner"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = if (isZh) "关闭提醒" else "Dismiss reminder",
                                tint = tint,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
            }
        }

        // 2. Portfolio Summary Card
        item(key = "portfolio_summary") {
            val totals = state.totalsByCurrency[selectedCurrency]
            SectionCard(accentBorder = true) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isZh) "信用额度总览" else "Credit Overview",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.inkPrimary,
                    )
                    if (currencies.size > 1) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                        ) {
                            currencies.forEach { cur ->
                                FilterChip(
                                    selected = cur == selectedCurrency,
                                    onClick = { selectedCurrency = cur },
                                    label = { Text(cur, style = MaterialTheme.typography.labelSmall) },
                                )
                            }
                        }
                    } else if (currencies.size == 1) {
                        StatusPill(
                            text = selectedCurrency,
                            color = colors.accentText,
                            background = colors.accentSoft,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                val totalUsed = totals?.totalUsedMinor ?: 0L
                val totalLimit = totals?.totalLimitMinor ?: 0L
                val totalAvail = totals?.totalAvailableMinor ?: 0L
                val utilBps = totals?.utilizationBps ?: 0L

                Text(
                    text = if (isZh) "当前已用额度" else "Total Used",
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.inkSecondary,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = PrivacyFormatters.amount(totalUsed, selectedCurrency, masked),
                    style = MaterialTheme.typography.headlineMedium,
                    color = colors.inkPrimary,
                    modifier = Modifier.testTag("overview_total_used"),
                )
                Spacer(Modifier.height(10.dp))
                UtilizationBar(bps = utilBps, masked = masked)
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column {
                        Text(
                            if (isZh) "总额度" else "Total Limit",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkSecondary,
                        )
                        Text(
                            PrivacyFormatters.amount(totalLimit, selectedCurrency, masked),
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.inkPrimary,
                        )
                    }
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            if (isZh) "可用额度" else "Available",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkSecondary,
                        )
                        Text(
                            PrivacyFormatters.amount(totalAvail, selectedCurrency, masked),
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.success,
                        )
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(
                            if (isZh) "使用率" else "Utilization",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkSecondary,
                        )
                        Text(
                            PrivacyFormatters.utilizationPercent(utilBps, masked),
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.accentText,
                        )
                    }
                }
            }
        }

        // 3. Quick Actions
        item(key = "quick_actions") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Button(
                    onClick = onQuickSpend,
                    enabled = state.snapshot.activeCards.isNotEmpty(),
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Icon(Icons.AutoMirrored.Rounded.ReceiptLong, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(if (isZh) "记一笔" else "Record")
                }
                OutlinedButton(
                    onClick = onQuickRepay,
                    enabled = state.snapshot.activeCards.isNotEmpty(),
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accentText),
                ) {
                    Icon(Icons.Rounded.Payments, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(if (isZh) "还账单" else "Repay")
                }
                OutlinedButton(
                    onClick = onAddCard,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.border),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                ) {
                    Icon(
                        Icons.Rounded.AddCard,
                        contentDescription = if (isZh) "添加卡片" else "Add card",
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
        }

        // 4. Grace-Period Advisor ("今天刷哪张最划算")
        item(key = "grace_advisor") {
            if (state.graceRanked.isEmpty()) {
                EmptyPlaceholder(
                    icon = Icons.Rounded.CreditCard,
                    title = if (isZh) "尚未添加信用卡" else "No credit cards yet",
                    subtitle = if (isZh) {
                        "添加您的第一张卡片后，即可查看免息期推荐、还款日倒计时与年费进度。"
                    } else {
                        "Add your first credit card to unlock grace-period advice, due countdowns, and fee tracking."
                    },
                    actionLabel = if (isZh) "添加第一张卡" else "Add First Card",
                    onAction = onAddCard,
                )
            } else {
                val top = state.graceRanked.first()
                val topCard = cardsById[top.cardId]
                SectionCard(modifier = Modifier.testTag("card_grace_advisor")) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Rounded.AutoAwesome,
                                contentDescription = null,
                                tint = colors.accentText,
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = if (isZh) "今天刷哪张最划算" else "Best Card Today",
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.inkPrimary,
                            )
                        }
                        StatusPill(
                            text = if (isZh) "免息 ${top.graceDays} 天" else "${top.graceDays}d grace",
                            color = colors.onAccent,
                            background = colors.accent,
                        )
                    }
                    if (topCard != null) {
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = buildCardDisplayTitle(topCard, masked),
                                    style = MaterialTheme.typography.titleLarge,
                                    color = colors.inkPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(2.dp))
                                Text(
                                    text = if (isZh) {
                                        "入账日 ${top.statementDate} · 还款日 ${top.dueDate}"
                                    } else {
                                        "Statement ${top.statementDate} · Due ${top.dueDate}"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    text = if (isZh) "可用额度" else "Available",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkSecondary,
                                )
                                Text(
                                    text = PrivacyFormatters.amount(top.availableLimitMinor, topCard.currency, masked),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.success,
                                )
                            }
                        }
                    }

                    if (state.graceRanked.size > 1) {
                        Spacer(Modifier.height(8.dp))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { expandGrace = !expandGrace }
                                .padding(vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isZh) {
                                    if (expandGrace) "收起全部免息期排序" else "查看全部 ${state.graceRanked.size} 张卡免息期排序"
                                } else {
                                    if (expandGrace) "Hide full ranking" else "View all ${state.graceRanked.size} cards ranked"
                                },
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.accentText,
                            )
                            Icon(
                                imageVector = if (expandGrace) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                contentDescription = null,
                                tint = colors.accentText,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        if (expandGrace) {
                            Spacer(Modifier.height(6.dp))
                            state.graceRanked.forEachIndexed { idx, advice ->
                                val card = cardsById[advice.cardId] ?: return@forEachIndexed
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 5.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.weight(1f),
                                    ) {
                                        Text(
                                            text = "${idx + 1}.",
                                            style = MaterialTheme.typography.labelLarge,
                                            color = colors.accentText,
                                            modifier = Modifier.width(22.dp),
                                        )
                                        Column {
                                            Text(
                                                text = buildCardDisplayTitle(card, masked),
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = if (isZh) "还款日 ${advice.dueDate}" else "Due ${advice.dueDate}",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkSecondary,
                                            )
                                        }
                                    }
                                    Text(
                                        text = if (isZh) "${advice.graceDays} 天" else "${advice.graceDays}d",
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                                        color = colors.accentText,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // 5. Active Cards Quick List
        if (state.snapshot.activeCards.isNotEmpty()) {
            item(key = "cards_header") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isZh) "在用卡片 (${state.snapshot.activeCards.size})" else "Active Cards (${state.snapshot.activeCards.size})",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = if (isZh) "管理全部" else "Manage all",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.accentText,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(onClick = onOpenCards)
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
            items(state.snapshot.activeCards, key = { it.id }) { card ->
                val bal = state.balancesByCard[card.id]
                val cyc = state.cyclesByCard[card.id]
                SectionCard(
                    modifier = Modifier.clickable(onClick = onOpenCards),
                    contentPadding = 14.dp,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(10.dp)
                                .clip(CircleShape)
                                .background(parseAccentColor(card.accentColor)),
                        )
                        Spacer(Modifier.width(10.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = buildCardDisplayTitle(card, masked),
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (cyc != null) {
                                Text(
                                    text = if (isZh) {
                                        "账单日 ${card.billingDay}日 · 距还款 ${cyc.daysUntilDue} 天 (${cyc.upcomingDueDate})"
                                    } else {
                                        "Bill day ${card.billingDay} · Due in ${cyc.daysUntilDue}d (${cyc.upcomingDueDate})"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(
                                text = PrivacyFormatters.amount(bal?.effectiveUsedMinor ?: 0L, card.currency, masked),
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (isZh) {
                                    "剩 ${PrivacyFormatters.amount(bal?.availableLimitMinor ?: card.creditLimitMinor, card.currency, masked)}"
                                } else {
                                    "Avail ${PrivacyFormatters.amount(bal?.availableLimitMinor ?: card.creditLimitMinor, card.currency, masked)}"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }
        }
    }
}

internal fun buildCardDisplayTitle(card: CreditCard, masked: Boolean): String {
    val tail = PrivacyFormatters.last4(card.last4, masked)
    return if (tail.isEmpty()) card.name else "${card.name} ($tail)"
}
