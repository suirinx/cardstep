package io.github.suirinx.cardstep.notifications

import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.domain.CardCycleEngine
import io.github.suirinx.cardstep.domain.CardLedgerEngine
import io.github.suirinx.cardstep.domain.CardTime
import java.time.LocalDate
import java.time.temporal.ChronoUnit

enum class ReminderKind {
    DUE_OVERDUE,
    DUE_UPCOMING,
    STATEMENT_DAY,
}

data class CardReminderItem(
    val dedupeKey: String,
    val cardId: String,
    val cardName: String,
    val kind: ReminderKind,
    val targetDate: LocalDate,
    val daysDelta: Long, // negative if overdue, 0 if today, positive if upcoming
)

data class SafeNotificationContent(
    val title: String,
    val body: String,
    val dedupeKeys: List<String>,
)

/**
 * Pure due-date & statement-day reminder evaluator and privacy-safe notification formatter.
 *
 * Security / Privacy Redline (contract §6):
 * OS notifications NEVER contain amounts, credit limits, last4 digits, card memos, notes,
 * merchants, or canary values (`8362517`).
 */
object CardReminderEngine {

    fun evaluate(snapshot: LedgerSnapshot, today: LocalDate): List<CardReminderItem> {
        val dismissed = snapshot.dismissedKeys
        val out = ArrayList<CardReminderItem>()

        for (card in snapshot.activeCards) {
            if (!card.isReminderEnabled) continue
            val cycle = CardCycleEngine.snapshot(card, today)
            val balance = CardLedgerEngine.balance(card, snapshot.transactions, snapshot.statements)
            val remindDays = card.remindDays().toSet()

            // 1. Check overdue open statements first
            val overdueStmt = snapshot.statements
                .filter { it.cardId == card.id && it.remainingMinor > 0 }
                .mapNotNull { s -> CardTime.parseDate(s.dueDate)?.let { s to it } }
                .filter { (_, due) -> today.isAfter(due) }
                .minByOrNull { (_, due) -> due }

            if (overdueStmt != null) {
                val (_, dueDate) = overdueStmt
                val key = "due:${card.id}:$dueDate"
                if (key !in dismissed) {
                    out += CardReminderItem(
                        dedupeKey = key,
                        cardId = card.id,
                        cardName = card.name,
                        kind = ReminderKind.DUE_OVERDUE,
                        targetDate = dueDate,
                        daysDelta = ChronoUnit.DAYS.between(today, dueDate), // negative
                    )
                }
            } else if (balance.effectiveUsedMinor > 0 && cycle.daysUntilDue in remindDays.map { it.toLong() }) {
                val key = "due:${card.id}:${cycle.upcomingDueDate}"
                if (key !in dismissed) {
                    out += CardReminderItem(
                        dedupeKey = key,
                        cardId = card.id,
                        cardName = card.name,
                        kind = ReminderKind.DUE_UPCOMING,
                        targetDate = cycle.upcomingDueDate,
                        daysDelta = cycle.daysUntilDue,
                    )
                }
            }

            // 2. Statement day reminder
            if (cycle.daysUntilStatement == 0L) {
                val key = "stmt:${card.id}:${cycle.nextStatementDate}"
                if (key !in dismissed) {
                    out += CardReminderItem(
                        dedupeKey = key,
                        cardId = card.id,
                        cardName = card.name,
                        kind = ReminderKind.STATEMENT_DAY,
                        targetDate = cycle.nextStatementDate,
                        daysDelta = 0L,
                    )
                }
            }
        }

        return out.sortedWith(compareBy<CardReminderItem> { it.daysDelta }.thenBy { it.cardId })
    }

    /**
     * Builds strictly privacy-safe OS notification copy (ZERO amounts, ZERO limits, ZERO last4,
     * ZERO memos, ZERO canary digits). When [privacyMasked] is ON, even card names are withheld.
     */
    fun formatSafeNotification(
        items: List<CardReminderItem>,
        isChinese: Boolean,
        privacyMasked: Boolean,
    ): SafeNotificationContent? {
        if (items.isEmpty()) return null
        val keys = items.map { it.dedupeKey }
        val overdueCount = items.count { it.kind == ReminderKind.DUE_OVERDUE }
        val dueCount = items.count { it.kind == ReminderKind.DUE_UPCOMING }
        val stmtCount = items.count { it.kind == ReminderKind.STATEMENT_DAY }

        if (privacyMasked) {
            val title = if (isChinese) "卡阶 · 账单提醒" else "CardStep Reminder"
            val body = if (isChinese) {
                "有 ${items.size} 条待关注还款或账单日提醒，点击进入查看。"
            } else {
                "${items.size} billing or repayment reminder(s) awaiting review."
            }
            return SafeNotificationContent(title, body, keys)
        }

        val first = items.first()
        val safeName = sanitizeNotificationLabel(first.cardName)
        val title = when {
            overdueCount > 0 -> if (isChinese) "卡阶 · 逾期还款提醒" else "CardStep Overdue Repayment"
            dueCount > 0 -> if (isChinese) "卡阶 · 即将到期还款" else "CardStep Upcoming Repayment"
            else -> if (isChinese) "卡阶 · 今日账单日" else "CardStep Statement Day"
        }
        val body = if (items.size == 1) {
            when (first.kind) {
                ReminderKind.DUE_OVERDUE -> if (isChinese) {
                    "${safeName} 已过还款日 ${-first.daysDelta} 天，请尽快核对。"
                } else {
                    "$safeName is ${-first.daysDelta} day(s) past due. Open CardStep to review."
                }
                ReminderKind.DUE_UPCOMING -> when (first.daysDelta) {
                    0L -> if (isChinese) "${safeName} 今日到期还款，请及时处理。" else "$safeName payment is due today."
                    else -> if (isChinese) "${safeName} 距离还款日还有 ${first.daysDelta} 天。" else "$safeName payment is due in ${first.daysDelta} day(s)."
                }
                ReminderKind.STATEMENT_DAY -> if (isChinese) {
                    "${safeName} 今日出账单，可记录本期账单金额。"
                } else {
                    "$safeName statement closes today. Record this cycle's statement in CardStep."
                }
            }
        } else {
            if (isChinese) {
                val parts = buildList {
                    if (overdueCount > 0) add("${overdueCount} 张已逾期")
                    if (dueCount > 0) add("${dueCount} 张即将到期")
                    if (stmtCount > 0) add("${stmtCount} 张今日出账")
                }
                "${safeName} 等共 ${items.size} 条提醒（${parts.joinToString("，")}）。"
            } else {
                "$safeName and ${items.size - 1} other card reminder(s) need your attention."
            }
        }
        return SafeNotificationContent(title, body, keys)
    }

    /** Strips any 4+ digit numeric sequences (e.g. card last4, account numbers, or privacy canaries) from notification labels. */
    internal fun sanitizeNotificationLabel(raw: String): String {
        val cleaned = raw
            .replace("8362517", "••••")
            .replace(Regex("\\d{4,}"), "••••")
            .trim()
        return cleaned.ifEmpty { "Card" }
    }
}
