package io.github.suirinx.cardstep.domain

import io.github.suirinx.cardstep.data.model.CreditCard
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

/** Upcoming repayment window for one card relative to `today`. */
data class CardCycleSnapshot(
    val cardId: String,
    /** Most recent statement date strictly before or on the closed side of `today`. */
    val lastStatementDate: LocalDate,
    /** Next statement date (purchases made today land on this statement). */
    val nextStatementDate: LocalDate,
    /** Nearest repayment due date that is `>= today`. */
    val upcomingDueDate: LocalDate,
    /** Statement date that `upcomingDueDate` belongs to. */
    val upcomingDueStatementDate: LocalDate,
    val daysUntilDue: Long,
    val daysUntilStatement: Long,
)

/** One ranked entry of the "today's best card" grace-period advisor. */
data class GraceAdvice(
    val cardId: String,
    val graceDays: Long,
    val statementDate: LocalDate,
    val dueDate: LocalDate,
    val availableLimitMinor: Long,
)

enum class DueUrgency { OVERDUE, DUE_TODAY, SOON, LATER, SETTLED }

/**
 * Pure billing-cycle engine (contract §3): month-end clamping, leap years, cross-month repayment
 * windows (`dueDay < billingDay`), countdowns, overdue windows and the grace-period advisor.
 */
object CardCycleEngine {

    fun clampDay(month: YearMonth, day: Int): LocalDate =
        month.atDay(day.coerceIn(1, 31).coerceAtMost(month.lengthOfMonth()))

    fun statementDate(month: YearMonth, billingDay: Int): LocalDate = clampDay(month, billingDay)

    /** Due date for the statement issued in [statementMonth] (contract §3). */
    fun dueDateFor(statementMonth: YearMonth, billingDay: Int, dueDay: Int): LocalDate =
        if (dueDay < billingDay) clampDay(statementMonth.plusMonths(1), dueDay) else clampDay(statementMonth, dueDay)

    /** Statement month that a purchase made on [date] lands on. */
    fun purchaseStatementMonth(date: LocalDate, billingDay: Int): YearMonth {
        val ym = YearMonth.from(date)
        return if (date.dayOfMonth <= statementDate(ym, billingDay).dayOfMonth) ym else ym.plusMonths(1)
    }

    fun nextStatementDate(today: LocalDate, billingDay: Int): LocalDate =
        statementDate(purchaseStatementMonth(today, billingDay), billingDay)

    fun snapshot(card: CreditCard, today: LocalDate): CardCycleSnapshot {
        val nextYm = purchaseStatementMonth(today, card.billingDay)
        val lastYm = nextYm.minusMonths(1)
        val lastDue = dueDateFor(lastYm, card.billingDay, card.dueDay)
        val (dueYm, due) = if (!lastDue.isBefore(today)) {
            lastYm to lastDue
        } else {
            nextYm to dueDateFor(nextYm, card.billingDay, card.dueDay)
        }
        val nextStmt = statementDate(nextYm, card.billingDay)
        return CardCycleSnapshot(
            cardId = card.id,
            lastStatementDate = statementDate(lastYm, card.billingDay),
            nextStatementDate = nextStmt,
            upcomingDueDate = due,
            upcomingDueStatementDate = statementDate(dueYm, card.billingDay),
            daysUntilDue = ChronoUnit.DAYS.between(today, due),
            daysUntilStatement = ChronoUnit.DAYS.between(today, nextStmt),
        )
    }

    /** Grace days for a purchase made on [today] with this card. */
    fun graceFor(card: CreditCard, today: LocalDate, availableLimitMinor: Long): GraceAdvice {
        val stmtYm = purchaseStatementMonth(today, card.billingDay)
        val due = dueDateFor(stmtYm, card.billingDay, card.dueDay)
        return GraceAdvice(
            cardId = card.id,
            graceDays = ChronoUnit.DAYS.between(today, due),
            statementDate = statementDate(stmtYm, card.billingDay),
            dueDate = due,
            availableLimitMinor = availableLimitMinor,
        )
    }

    /**
     * Ranks active, non-archived cards by `graceDays DESC`, then `availableLimitMinor DESC`,
     * then card id ascending for a fully deterministic order.
     */
    fun rankGraceAdvice(
        cards: List<CreditCard>,
        today: LocalDate,
        availableLimitMinor: (CreditCard) -> Long,
    ): List<GraceAdvice> = cards
        .filter { !it.isArchived }
        .map { graceFor(it, today, availableLimitMinor(it)) }
        .sortedWith(
            compareByDescending<GraceAdvice> { it.graceDays }
                .thenByDescending { it.availableLimitMinor }
                .thenBy { it.cardId },
        )

    fun urgency(daysUntilDue: Long, remainingMinor: Long, soonThresholdDays: Int = 3): DueUrgency = when {
        remainingMinor <= 0 -> DueUrgency.SETTLED
        daysUntilDue < 0 -> DueUrgency.OVERDUE
        daysUntilDue == 0L -> DueUrgency.DUE_TODAY
        daysUntilDue <= soonThresholdDays -> DueUrgency.SOON
        else -> DueUrgency.LATER
    }

    fun overdueDays(dueDate: LocalDate, today: LocalDate): Long =
        ChronoUnit.DAYS.between(dueDate, today).coerceAtLeast(0)
}
